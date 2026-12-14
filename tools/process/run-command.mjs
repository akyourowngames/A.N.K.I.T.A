import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobOutput, clamp, jobsOf, jobSnapshot, notifyJob, waitForExit } from '../shared/_jobs.mjs';
import { audit } from '../shared/_audit.mjs';
import { killTree } from '../shared/_job-tree.mjs';
import { spawnWindowsJob } from '../shared/_job-launcher.mjs';
import { linuxScopeSupport, scopeLaunch, scopeUnitName, stopScope } from '../shared/_linux-scope.mjs';
export { waitForExit } from '../shared/_jobs.mjs';
export { killTree } from '../shared/_job-tree.mjs';

const SPILL_RETENTION_MS = 60 * 60 * 1000; // Milliseconds: how long a finished job's full-output file stays readable.

export const name = 'run_command';
export const description = 'Run a shell command. Returns after yield_ms (default 1000) with a job ID if still running, so the conversation can continue. Use background:true for servers; job_status lists/reads jobs, job_input sends stdin, job_wait waits briefly, job_stop ends them. ' +
  (process.platform === 'win32' ? 'Uses PowerShell: use PowerShell syntax.' : 'Uses /bin/sh.');
export const parameters = { type: 'object', properties: {
  command: { type: 'string' }, background: { type: 'boolean', description: 'Return immediately with a job ID.' },
  yield_ms: { type: 'integer', description: 'Initial wait before returning a live job; default 1000, max 10000.' },
  timeout_ms: { type: 'integer', description: 'Optional execution deadline; 0/default means no automatic kill, max 600000.' },
  stdin: { type: 'string' },
  keep_stdin_open: { type: 'boolean', description: 'Keep input open after initial stdin; default true for background, false for supplied foreground stdin.' },
  env: { type: 'object', additionalProperties: { type: 'string' } },
  max_output_bytes: { type: 'integer', description: 'Retained output, default 65536, max 4 MiB.' },
}, required: ['command'] };

const POSIX_SHELL = '/bin/sh'; // Existing POSIX command language, independent of the login shell.
const TERMINATION_ERROR_PREFIX = 'Command termination failed: '; // Shared job diagnostic for deadline and cancellation failures.
export function strictEnabled() { return String(process.env.PS_STRICT ?? '1') !== '0'; }
function argvFor(command) {
  return process.platform === 'win32' ? ['-NoProfile', '-Command', (strictEnabled() ? "$ErrorActionPreference='Stop'; " : '') + command] : ['-c', command];
}
export function jobSummary(job) {
  return `job ${job.id}: ${job.done ? `done (exit ${job.code ?? '?'})` : job.stopped ? 'stopping' : 'running'} after ${(((job.endedAt || Date.now()) - job.startedAt) / 1000).toFixed(1)}s\n$ ${job.command}`;
}
export function approval(args) { return `$ ${args.command}${args.background ? '  (background job)' : '  (returns a job ID if still running)'}`; }

export async function run(args, ctx = {}) {
  if (typeof args.command !== 'string' || !args.command.trim()) return 'Error: command must be a non-empty string.';
  if (ctx.signal?.aborted) return 'Command cancelled by user.';
  const jobs = jobsOf(ctx);
  for (const [id, job] of jobs) if (jobs.size >= 100 && job.done) jobs.delete(id);
  if ([...jobs.values()].filter(j => !j.done).length >= 32) return 'Error: 32 jobs are already running. Stop one first.';
  const id = String(ctx.state._jobSeq = (ctx.state._jobSeq || 0) + 1);
  const cwd = ctx.cwd || process.cwd();
  let folder;
  try { folder = fs.statSync(cwd, { throwIfNoEntry: false }); } catch { folder = null; }
  if (!folder?.isDirectory()) return `Error: working folder "${cwd}" does not exist or is not a folder. Choose an existing project folder in the chat header, or run the command from a folder that exists.`;
  const env = { ...process.env, ...Object.fromEntries(Object.entries(args.env || {}).map(([k, v]) => [k, String(v)])) };
  let child;
  const windows = process.platform === 'win32';
  try {
    const commandArgs = argvFor(args.command);
    // On Linux with a user systemd manager, each job owns a cgroup so Stop can
    // also kill setsid grandchildren that left the process tree.
    const scopeUnit = windows ? null : (linuxScopeSupport() ? scopeUnitName(process.pid, id) : null);
    const launch = scopeUnit ? scopeLaunch(POSIX_SHELL, commandArgs, scopeUnit) : { command: POSIX_SHELL, args: commandArgs };
    child = windows
      ? spawnWindowsJob(commandArgs, { cwd, env })
      : spawn(launch.command, launch.args, { cwd, env, windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    if (scopeUnit) {
      const processGroupKill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} try { child.kill('SIGKILL'); } catch {} };
      child.terminateTree = async () => { stopScope(scopeUnit); processGroupKill(); };
    }
  }
  catch (err) { return `Error: failed to spawn: ${err.message}`; }
  // Job ids restart with every context, so the random part keeps the spill name
  // unique per job and immune to leftovers from a crashed earlier run.
  const spillPath = path.join(os.tmpdir(), 'ankita-jobs', `${process.pid}-${id}-${randomUUID().slice(0, 8)}.log`);
  const job = { id, command: args.command, cwd, child, out: new JobOutput(clamp(args.max_output_bytes, 65536, 1024, 4 * 1024 * 1024), { spillPath }),
    startedAt: Date.now(), done: false, stopped: false, code: null, readOffset: 0, background: !!args.background, callId: ctx.callId ?? null };
  jobs.set(id, job);
  // Retention is bounded: the spill file is removed an hour after the job starts
  // unless the session ends first. Mode 0600 keeps other local users out on POSIX.
  const spillTimer = setTimeout(() => { try { fs.unlinkSync(spillPath); } catch {} }, SPILL_RETENTION_MS);
  spillTimer.unref?.();
  child.stdout.on('data', d => job.out.append(d)); child.stderr.on('data', d => job.out.append(d));
  child.stdin.on('error', () => {});
  let deadline;
  const finish = (code, signal, error) => {
    if (job.done) return;
    job.done = true; job.code = code; job.signal = signal; job.error = error ?? job.error; job.endedAt = Date.now();
    job.out.closeSpill();
    clearTimeout(deadline);
    audit(ctx, { tool: name, command: args.command, cwd, exit: code, signal, error: job.error, durationMs: job.endedAt - job.startedAt, background: job.background });
    if (job.background) notifyJob(ctx, 'finished', job);
  };
  child.once('error', err => finish(null, null, err.message));
  child.once('close', (code, signal) => finish(code, signal));
  const requestStop = () => {
    job.stopped = true;
    // Keep a rejected identity lookup/kill on the live job, never as an unhandled rejection.
    void killTree(child).catch(error => {
      job.error = TERMINATION_ERROR_PREFIX + error.message;
      if (!job.done) job.stopped = false;
      notifyJob(ctx, 'termination_failed', job);
    });
  };
  const timeout = clamp(args.timeout_ms, 0, 0, 600000);
  if (timeout) deadline = setTimeout(() => { job.timedOut = true; requestStop(); }, timeout);
  if (args.stdin !== undefined) {
    child.stdin.write(String(args.stdin));
    if (!(args.keep_stdin_open ?? !!args.background)) child.stdin.end();
  }
  const onAbort = requestStop;
  const detached = ctx.config?.backgroundTasksDetached === true;
  // Desktop-detached turns hand live processes to the engine; blocking
  // surfaces still cancel the command with the turn.
  if (!detached) ctx.signal?.addEventListener('abort', onAbort, { once: true });
  if (args.background) notifyJob(ctx, 'started', job);
  else await waitForExit(job, clamp(args.yield_ms, 1000, 0, 10000), ctx.signal);
  if (!detached) ctx.signal?.removeEventListener('abort', onAbort);
  if (ctx.signal?.aborted) {
    if (job.done) return `Command cancelled by user.\n${jobSummary(job)}`;
    if (!job.background) { job.background = true; notifyJob(ctx, 'started', job); }
    return `${jobSummary(job)}\n${JSON.stringify(jobSnapshot(job))}\nThe turn was stopped; the command keeps running in the background. End your turn and you will be notified when it finishes.`;
  }
  if (job.done) {
    job.readOffset = job.out.total;
    return `exit code: ${job.code ?? -1}\n${jobSummary(job)}\n${job.error || job.out.toString() || '(no output)'}`;
  }
  if (!job.background) { job.background = true; notifyJob(ctx, 'started', job); }
  return `${jobSummary(job)}\n${JSON.stringify(jobSnapshot(job))}\nYou will be notified when this finishes; do not wait. Use job_status only if you need intermediate output.`;
}
