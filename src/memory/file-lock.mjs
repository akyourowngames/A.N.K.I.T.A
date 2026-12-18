import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** A lock older than this (ms) is assumed to belong to a crashed writer. */
export const LOCK_STALE_MS = 600000;

/** Suffix of the short-lived guard file that serialises every change to a lock path. */
export const LOCK_GUARD_SUFFIX = ".guard";

/**
 * How long (ms) a caller keeps trying for the guard before it gives up. The
 * guarded section is a handful of synchronous syscalls, so a live holder is
 * gone within a fraction of this.
 */
export const LOCK_GUARD_WAIT_MS = 100;

/** Pause (ms) between two attempts on the guard, and between two tries at a file Windows still holds. */
const RETRY_PAUSE_MS = 2;

/**
 * A guard whose owner cannot be read (empty: the owner died between creating it
 * and writing its id) is cleared once it is older than this (ms).
 */
export const LOCK_GUARD_STALE_MS = 5000;

/** `openSync(file, "wx")` answers this when the file already exists, on every platform. */
const EXISTS_CODE = "EEXIST";

/**
 * Windows answers these instead of EEXIST when the file is delete-pending (unlinked
 * while some process still has it open) or briefly held by a scanner or indexer.
 * It answers the same codes for a real permission problem, which must not be
 * mistaken for contention: see `openExclusive`.
 */
const WINDOWS_HELD_CODES = Object.freeze(["EPERM", "EBUSY", "EACCES"]);

/** How many times a Windows "held" answer is retried before it is read as a real error. */
const WINDOWS_HELD_ATTEMPTS = 5;

/** `process.kill(pid, 0)` answers this when no process has that id. */
const NO_SUCH_PROCESS_CODE = "ESRCH";

/** Returned by `guarded` when the guard could not be taken, so it differs from any step result. */
const GUARD_NOT_TAKEN = Symbol("guard not taken");

/** The error codes that can mean "someone else has this file" on `platform`. */
export function lockBusyCodes(platform = process.platform) {
  return platform === "win32" ? [EXISTS_CODE, ...WINDOWS_HELD_CODES] : [EXISTS_CODE];
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function unlinkQuietly(file) {
  try {
    fs.unlinkSync(file);
  } catch {}
}

function readQuietly(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function ageMs(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== NO_SUCH_PROCESS_CODE;
  }
}

/** A fresh owner id: the process id first, so another process can tell whether the owner is alive. */
function newOwner() {
  return `${process.pid}:${randomUUID()}`;
}

/**
 * Creates `file` exclusively. Returns the fd, or undefined when someone else has it.
 * On Windows a delete-pending or briefly scanned file clears in milliseconds, so
 * those answers are retried. If the file still does not exist after that, the
 * answer was a real permission problem and is thrown, not reported as contention.
 */
function openExclusive(file) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fs.openSync(file, "wx");
    } catch (error) {
      if (error.code === EXISTS_CODE) return undefined;
      if (!lockBusyCodes().includes(error.code)) throw error;
      if (fs.existsSync(file)) return undefined;
      if (attempt >= WINDOWS_HELD_ATTEMPTS) throw error;
      pause(RETRY_PAUSE_MS);
    }
  }
}

/** Creates `file` holding `owner`. Returns false when someone else has it. The fd is not kept. */
function createOwned(file, owner) {
  const fd = openExclusive(file);
  if (fd === undefined) return false;
  try {
    fs.writeSync(fd, owner);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** Removes `file` only if it still holds `owner`. */
function removeIfOwned(file, owner) {
  if (readQuietly(file) === owner) unlinkQuietly(file);
}

/**
 * Clears a guard whose owner is gone. A guard is never taken from a live process,
 * however long that process was paused: it is cleared only when its owner's pid no
 * longer exists, when it is older than LOCK_STALE_MS (a guard is held for
 * microseconds, so that is a reused pid), or when it names no owner and is older
 * than LOCK_GUARD_STALE_MS.
 *
 * The removal is a rename to a unique name, so of several callers that reach the
 * same decision only one moves the file. What was moved is then compared with what
 * was judged: if another process replaced the guard in between, it is put back.
 */
function clearDeadGuard(guard) {
  const seen = readQuietly(guard);
  const age = ageMs(guard);
  if (seen === undefined || age === undefined) return;
  const pid = Number.parseInt(seen, 10);
  const gone = Number.isInteger(pid) && pid > 0
    ? !isAlive(pid) || age > LOCK_STALE_MS
    : age > LOCK_GUARD_STALE_MS;
  if (!gone) return;
  const aside = `${guard}.${randomUUID()}`;
  try {
    fs.renameSync(guard, aside);
  } catch {
    return;
  }
  if (readQuietly(aside) !== seen) {
    try {
      fs.linkSync(aside, guard);
    } catch {}
  }
  unlinkQuietly(aside);
}

/**
 * Runs `step` while holding `<lockPath>.guard`. Every change to the lock path
 * (create, take over, release) goes through here, so a stale check and its unlink
 * can never interleave with another process creating a fresh lock, and a release
 * can never interleave with a takeover. Returns GUARD_NOT_TAKEN when the guard
 * stayed busy for LOCK_GUARD_WAIT_MS.
 */
function guarded(lockPath, step) {
  const guard = `${lockPath}${LOCK_GUARD_SUFFIX}`;
  const owner = newOwner();
  const deadline = Date.now() + LOCK_GUARD_WAIT_MS;
  while (!createOwned(guard, owner)) {
    clearDeadGuard(guard);
    if (Date.now() >= deadline) return GUARD_NOT_TAKEN;
    pause(RETRY_PAUSE_MS);
  }
  try {
    return step();
  } finally {
    removeIfOwned(guard, owner);
  }
}

/**
 * Runs `work` while holding the lock file at `lockPath`. Pass the lock path
 * itself (for example `${file}.lock`), never the data file. Returns undefined
 * when another process owns a live lock, so callers can skip quietly instead of
 * queueing. `work` must be synchronous and short: the lock is not refreshed
 * while held, and one held longer than LOCK_STALE_MS may be taken over.
 */
export function withFileLock(lockPath, work) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const owner = newOwner();

  const taken = guarded(lockPath, () => {
    const age = ageMs(lockPath);
    if (age !== undefined && age > LOCK_STALE_MS) unlinkQuietly(lockPath);
    return createOwned(lockPath, owner);
  });
  if (taken !== true) return undefined;

  try {
    return work();
  } finally {
    const released = guarded(lockPath, () => removeIfOwned(lockPath, owner));
    // The guard stayed busy. Leaving a fresh lock behind would make every caller
    // skip for LOCK_STALE_MS, so mark it stale instead: the next caller takes it
    // over under the guard, which is the safe place to remove it.
    if (released === GUARD_NOT_TAKEN && readQuietly(lockPath) === owner) {
      try {
        fs.utimesSync(lockPath, 0, 0);
      } catch {}
    }
  }
}
