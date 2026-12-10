import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const PRIVATE_MODE = 0o600; // POSIX owner-only files; platform ACLs remain authoritative.
const CLAIM_PATTERN = /^(\.writer-(\d+)-([a-f0-9-]+))\.json$/; // One claim per contender, named for its process.
const LEGACY_LOCK = '.write.lock'; // Never reclaim the unsafe compare/unlink protocol while an old writer might exist.
const BUSY = 'Assistant task checkpoint is busy; retry shortly.';
const START_TIME_TOLERANCE_MS = 2000; // Milliseconds: the same process start reported by two probes may differ slightly.
const KILL_WINDOW_MS = 2000; // Milliseconds: bound an OS probe so a lock never hangs the caller.

let ticksPerSecond;
function clockTicks() {
  if (ticksPerSecond) return ticksPerSecond;
  try { ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: KILL_WINDOW_MS }).trim()) || 100; }
  catch { ticksPerSecond = 100; } // Linux USER_HZ default; only ever compared against itself on the same machine.
  return ticksPerSecond;
}

/** OS process start time in epoch milliseconds, or null where no cheap probe exists. */
export function processStartedAt(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const startTicks = Number(fields[19]); // Overall field 22: starttime since boot.
      const boot = Number(/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))?.[1]);
      if (!Number.isSafeInteger(startTicks) || !Number.isSafeInteger(boot)) return null;
      return boot * 1000 + (startTicks * 1000) / clockTicks();
    }
    if (process.platform === 'darwin') {
      return Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: KILL_WINDOW_MS }).trim()) || null;
    }
  } catch { /* A missing process or probe is liveness-unknown, never proof of death. */ }
  return null; // Windows: liveness only, documented in the report.
}

/** A fail-fast exclusive lock: one claim file per contender, no ticket queue, and
 * recycled PIDs are told apart from the writer by the recorded process start time.
 */
export function acquireTaskLock(folder, isProcessAlive, { osStartedAt = processStartedAt, startedAt = Date.now() } = {}) {
  if (fs.existsSync(path.join(folder, LEGACY_LOCK))) throw new Error('A legacy assistant checkpoint lock needs review before continuing.');
  const nonce = randomUUID(), base = `.writer-${process.pid}-${nonce}`;
  const claim = path.join(folder, base + '.json');
  const selfStartedAt = osStartedAt(process.pid) ?? null;
  const release = () => { try { fs.unlinkSync(claim); } catch (error) { if (error.code !== 'ENOENT') throw error; } };
  // Publish before scanning, so two starters collide instead of both passing.
  fs.writeFileSync(claim, JSON.stringify({ startedAt, processStartedAt: selfStartedAt }), { flag: 'wx', mode: PRIVATE_MODE });
  try {
    for (const name of fs.readdirSync(folder)) {
      const match = CLAIM_PATTERN.exec(name);
      if (!match || match[1] === base) continue;
      const pid = Number(match[2]);
      if (!isProcessAlive(pid)) continue; // A dead contender is ignored, never unlinked.
      const file = path.join(folder, match[1] + '.json');
      let value;
      try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') continue; throw new Error(BUSY); }
      const claimedStart = Number.isFinite(value?.processStartedAt) ? value.processStartedAt : null;
      const actualStart = claimedStart === null ? null : osStartedAt(pid);
      // A live PID whose start time differs is a recycled number, not the writer.
      if (claimedStart !== null && actualStart !== null && Math.abs(actualStart - claimedStart) > START_TIME_TOLERANCE_MS) continue;
      throw new Error(BUSY);
    }
    return release;
  } catch (error) { release(); throw error; }
}
