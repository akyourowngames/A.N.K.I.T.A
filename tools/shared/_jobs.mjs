import fs from 'node:fs';
import path from 'node:path';
import { BoundedOutput } from './_shared.mjs';
export const clamp = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.floor(Number(value)))) : fallback;

export const JOB_SPILL_LIMIT_BYTES = 64 * 1024 * 1024; // Bytes per job: bound disk use from a runaway command.
const SPILL_MODE = 0o600; // POSIX owner-only; the temp directory is also created owner-only.
const SPILL_DIR_MODE = 0o700;

/** Byte cursors include bytes no longer retained by the bounded stream.
 * With a spill path, the complete output (up to the spill limit) is also kept
 * on disk so a rolled-over buffer never loses the middle of a long job. */
export class JobOutput extends BoundedOutput {
  constructor(maxBytes = 65536, { spillPath = null, spillLimit = JOB_SPILL_LIMIT_BYTES } = {}) {
    super(maxBytes);
    this.recent = Buffer.alloc(0);
    this.spillPath = spillPath || null;
    this.spillLimit = spillLimit;
    this.spillBytes = 0;
    this.spillTruncated = false;
    this.spillFd = null;
    if (this.spillPath) {
      fs.mkdirSync(path.dirname(this.spillPath), { recursive: true, mode: SPILL_DIR_MODE });
      this.spillFd = fs.openSync(this.spillPath, 'wx', SPILL_MODE);
    }
  }
  append(chunk) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    super.append(bytes);
    this.recent = Buffer.concat([this.recent, bytes]).subarray(-this.maxBytes);
    if (this.spillFd === null) return;
    if (this.spillBytes + bytes.length > this.spillLimit) {
      try { fs.writeSync(this.spillFd, `
[output spill truncated at ${this.spillLimit} bytes]
`); } catch {}
      this.closeSpill();
      this.spillTruncated = true;
      return;
    }
    try { fs.writeSync(this.spillFd, bytes); this.spillBytes += bytes.length; }
    catch { this.closeSpill(); this.spillTruncated = true; }
  }
  closeSpill() { if (this.spillFd !== null) { try { fs.closeSync(this.spillFd); } catch {} this.spillFd = null; } }
  read(since = 0, maxBytes = 16384) {
    const wanted = clamp(since, 0, 0, this.total);
    const start = this.total - this.recent.length;
    let offset = Math.max(start, wanted);
    while (offset < this.total && (this.recent[offset - start] & 0xc0) === 0x80) offset++;
    let end = Math.min(this.total, offset + maxBytes);
    while (end < this.total && end > offset && (this.recent[end - start] & 0xc0) === 0x80) end--;
    if (end === this.total && end > offset) {
      let lead = end - 1;
      while (lead > offset && (this.recent[lead - start] & 0xc0) === 0x80) lead--;
      const byte = this.recent[lead - start];
      const width = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      if (lead + width > end) end = lead;
    }
    return { output: this.recent.subarray(offset - start, end - start).toString('utf8'),
      offset, next_offset: end, dropped: Math.max(0, start - wanted), more: end < this.total };
  }
}
export function jobsOf(ctx) {
  const state = ctx.state || (ctx.state = {});
  return state.jobs || (state.jobs = new Map());
}
export function jobInfo(job) {
  return { id: job.id, state: job.done ? (job.error ? 'failed' : 'done') : job.stopped ? 'stopping' : 'running',
    pid: job.child?.pid ?? null, command: job.command, cwd: job.cwd, exit_code: job.code,
    signal: job.signal || null, started_at: new Date(job.startedAt).toISOString(),
    ended_at: job.endedAt ? new Date(job.endedAt).toISOString() : null, call_id: job.callId ?? null,
    stdin_open: !job.done && !!job.child?.stdin?.writable && !job.child.stdin.writableEnded,
    ...(job.error ? { error: job.error } : {}), ...(job.timedOut ? { timed_out: true } : {}),
    ...(job.out?.spillPath ? { output_file: job.out.spillPath, output_file_bytes: job.out.spillBytes,
      ...(job.out.spillTruncated ? { output_file_truncated: true } : {}) } : {}) };
}
export function jobSnapshot(job, args = {}) {
  let since = args.since_offset ?? job.readOffset ?? 0;
  if (args.tail !== undefined) {
    const lines = clamp(args.tail, 20, 1, 1000);
    const text = job.out.recent.toString('utf8');
    const tail = text.replace(/\n$/, '').split('\n').slice(-lines).join('\n') + (text.endsWith('\n') ? '\n' : '');
    // Once the stream rolled over, the first lines are the diagnosis. Serve a
    // head-plus-tail excerpt instead of a tail that hides how the job started.
    const headBytes = job.out.head?.length || 0;
    if (job.out.total > job.out.recent.length && headBytes > 0 &&
      job.out.total > headBytes + job.out.recent.length) {
      const headText = job.out.head.toString('utf8');
      const head = headText.replace(/\n$/, '').split('\n').slice(0, lines).join('\n') + (headText.endsWith('\n') ? '\n' : '');
      const omitted = job.out.total - headBytes - job.out.recent.length;
      return { ...jobInfo(job), output: `${head}\n[${omitted} bytes omitted between the start and end of this output]\n${tail}`,
        offset: 0, next_offset: job.out.total, dropped: omitted, more: false, head_included: true };
    }
    since = job.out.total - Buffer.byteLength(tail);
  }
  const read = job.out.read(since, clamp(args.max_bytes, 16384, 256, 65536));
  job.readOffset = Math.max(job.readOffset || 0, read.next_offset);
  return { ...jobInfo(job), ...read };
}
export const JOB_TAIL_CHARS = 2000; // Recent output carried in completion notices; full output stays on the job.
const JOB_NOTICE_HEAD_CHARS = 400; // Completion notices: enough of the first lines to diagnose, bounded like the tail.
export function jobHeadTail(job, chars = JOB_TAIL_CHARS) {
  try {
    const out = job?.out;
    if (!out?.recent) return '';
    const tail = out.recent.toString('utf8').slice(-chars);
    const headBytes = out.head?.length || 0;
    if (!headBytes || out.total <= headBytes + out.recent.length) return tail;
    const head = out.head.toString('utf8').slice(0, Math.min(JOB_NOTICE_HEAD_CHARS, Math.max(120, Math.floor(chars / 4))));
    return `${head}\n[…]\n${tail.slice(-(chars - head.length))}`;
  } catch { return ''; }
}
export function jobTail(job, chars = JOB_TAIL_CHARS) { return jobHeadTail(job, chars); }
export function notifyJob(ctx, event, job) {
  try { ctx.state?.onJobEvent?.({ event, background: !!job.background, tail: jobHeadTail(job), ...jobInfo(job) }); } catch {}
}
export function waitForExit(job, timeoutMs = 5000, signal) {
  if (!job || job.done) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      job.child?.off('close', finish);
      job.child?.off('error', finish);
      signal?.removeEventListener('abort', finish);
      resolve(job.done);
    };
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    job.child?.once('close', finish);
    job.child?.once('error', finish);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
