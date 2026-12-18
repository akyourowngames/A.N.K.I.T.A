import fs from "node:fs";
import path from "node:path";

/** A lock older than this (ms) is assumed to belong to a crashed writer. */
export const LOCK_STALE_MS = 600000;

/** Suffix of the short-lived guard file that serialises every change to a lock path. */
export const LOCK_GUARD_SUFFIX = ".guard";

/**
 * A guard older than this (ms) was left by a process that died inside the guard.
 * The guarded section is a handful of synchronous syscalls, so seconds is generous.
 */
export const LOCK_GUARD_STALE_MS = 5000;

/** `openSync(file, "wx")` answers this when the file already exists, on every platform. */
const EXISTS_CODE = "EEXIST";

/**
 * Windows answers these instead of EEXIST when the file is delete-pending (unlinked
 * while another process still has it open) or briefly held by a scanner or indexer.
 */
const WINDOWS_HELD_CODES = Object.freeze(["EPERM", "EBUSY", "EACCES"]);

/** The error codes that mean "someone else has this file" on `platform`. */
export function lockBusyCodes(platform = process.platform) {
  return platform === "win32" ? [EXISTS_CODE, ...WINDOWS_HELD_CODES] : [EXISTS_CODE];
}

/** Creates `file` exclusively. Returns the fd, or undefined when someone else has it. */
function openExclusive(file) {
  try {
    return fs.openSync(file, "wx");
  } catch (error) {
    if (lockBusyCodes().includes(error.code)) return undefined;
    throw error;
  }
}

function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
  } catch {}
}

function unlinkQuietly(file) {
  try {
    fs.unlinkSync(file);
  } catch {}
}

function isOlderThan(file, ageMs) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs > ageMs;
  } catch {
    return false;
  }
}

/**
 * Runs `step` while holding `<lockPath>.guard`. Every change to the lock path
 * (create, steal, release) goes through here, so a stale check and its unlink
 * can never interleave with another process creating a fresh lock, and a release
 * can never interleave with a steal. Returns undefined when the guard is busy.
 */
function guarded(lockPath, step) {
  const guard = `${lockPath}${LOCK_GUARD_SUFFIX}`;
  const guardFd = openExclusive(guard);
  if (guardFd === undefined) {
    // A process that died inside the guard leaves it behind. Clear it and skip
    // this round; the next caller proceeds.
    if (isOlderThan(guard, LOCK_GUARD_STALE_MS)) unlinkQuietly(guard);
    return undefined;
  }
  try {
    return step();
  } finally {
    closeQuietly(guardFd);
    unlinkQuietly(guard);
  }
}

/**
 * Runs `work` while holding the lock file at `lockPath`. Pass the lock path
 * itself (for example `${file}.lock`), never the data file. Returns undefined
 * when another process owns a live lock, so callers can skip quietly instead of
 * queueing. `work` must be synchronous: the lock is not refreshed while held.
 */
export function withFileLock(lockPath, work) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const fd = guarded(lockPath, () => {
    if (isOlderThan(lockPath, LOCK_STALE_MS)) unlinkQuietly(lockPath);
    return openExclusive(lockPath);
  });
  if (fd === undefined) return undefined;

  try {
    return work();
  } finally {
    // Remove the lock only if the path still points at the file we created. If
    // the guard is busy the lock is left to go stale, which only costs skips.
    const released = guarded(lockPath, () => {
      let mine = false;
      try {
        mine = fs.fstatSync(fd, { bigint: true }).ino === fs.statSync(lockPath, { bigint: true }).ino;
      } catch {}
      closeQuietly(fd);
      if (mine) unlinkQuietly(lockPath);
      return true;
    });
    if (!released) closeQuietly(fd);
  }
}
