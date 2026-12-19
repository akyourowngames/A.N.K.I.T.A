import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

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
 * How long (ms) an open that Windows refuses with a "held" code is retried. Nothing
 * here keeps a lock or guard open for longer than a few syscalls, so a file that is
 * delete-pending or being scanned is free again well within this.
 */
export const LOCK_HELD_RETRY_MS = 50;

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

/** Suffix of the file that names the one process allowed to clear a given dead guard. */
const GUARD_CLAIM_SUFFIX = ".claim";

/** How many hex characters of the guard's content hash go into the claim's name. */
const GUARD_CLAIM_HASH_LENGTH = 16;

/** `process.kill(pid, 0)` answers this when no process has that id. */
const NO_SUCH_PROCESS_CODE = "ESRCH";

/** Returned by `guarded` when the guard could not be taken, so it differs from any step result. */
const GUARD_NOT_TAKEN = Symbol("guard not taken");

/**
 * The error codes `openSync(file, "wx")` can answer on `platform` while someone
 * else has the file. Only EEXIST is taken as proof of that; the others are retried.
 */
export function lockBusyCodes(platform = process.platform) {
  return platform === "win32" ? [EXISTS_CODE, ...WINDOWS_HELD_CODES] : [EXISTS_CODE];
}

/** The path of the claim for clearing a guard that holds `content`. */
export function lockGuardClaimPath(guard, content) {
  const name = createHash("sha256").update(content).digest("hex").slice(0, GUARD_CLAIM_HASH_LENGTH);
  return `${guard}.${name}${GUARD_CLAIM_SUFFIX}`;
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function unlinkQuietly(file) {
  try {
    fs.unlinkSync(file);
  } catch {}
}

function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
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
 * Only EEXIST means that. On Windows a delete-pending or briefly scanned file answers
 * a "held" code instead; that clears in milliseconds, so the open is retried for
 * LOCK_HELD_RETRY_MS and then settles as a create, as EEXIST, or as a permission
 * problem that is thrown, whether or not the file exists.
 */
function openExclusive(file) {
  const deadline = Date.now() + LOCK_HELD_RETRY_MS;
  for (;;) {
    try {
      return fs.openSync(file, "wx");
    } catch (error) {
      if (error.code === EXISTS_CODE) return undefined;
      if (!lockBusyCodes().includes(error.code) || Date.now() >= deadline) throw error;
      pause(RETRY_PAUSE_MS);
    }
  }
}

/**
 * Creates `file` holding `owner`. Returns false when someone else has it. The fd is
 * not kept. If the owner cannot be written, the empty file is removed again, so a
 * failed write does not leave an ownerless lock that others would have to wait out.
 */
function createOwned(file, owner) {
  const fd = openExclusive(file);
  if (fd === undefined) return false;
  try {
    fs.writeSync(fd, owner);
  } catch (error) {
    closeQuietly(fd);
    unlinkQuietly(file);
    throw error;
  }
  fs.closeSync(fd);
  return true;
}

/** Removes `file` only if it still holds `owner`. */
function removeIfOwned(file, owner) {
  if (readQuietly(file) === owner) unlinkQuietly(file);
}

/**
 * Whether a guard holding `content`, last written `age` ms ago, belongs to an owner
 * that is gone. A guard is never taken from a live process, however long that
 * process was paused: its owner is gone only when its pid no longer exists, when
 * the guard is older than LOCK_STALE_MS (a guard is held for microseconds, so that
 * is a reused pid), or when it names no owner and is older than LOCK_GUARD_STALE_MS.
 */
function ownerIsGone(content, age) {
  const pid = Number.parseInt(content, 10);
  return Number.isInteger(pid) && pid > 0
    ? !isAlive(pid) || age > LOCK_STALE_MS
    : age > LOCK_GUARD_STALE_MS;
}

/**
 * Clears a guard whose owner is gone, without ever moving or removing a live one.
 *
 * Several callers can reach the same decision about the same dead guard. Only the
 * one that creates the claim named after that guard's content may remove it. While
 * it holds the claim nobody else can remove that guard, and a new guard can appear
 * only once this one is gone, so the guard it re-reads under the claim is the guard
 * it removes. A caller acting on an old decision finds different content, or a
 * guard too young to be ownerless, and leaves it alone.
 *
 * A claim left by a process that died while clearing is removed once it is older
 * than LOCK_GUARD_STALE_MS.
 */
function clearDeadGuard(guard) {
  const seen = readQuietly(guard);
  const age = ageMs(guard);
  if (seen === undefined || age === undefined || !ownerIsGone(seen, age)) return;
  const claim = lockGuardClaimPath(guard, seen);
  if (!createOwned(claim, newOwner())) {
    const claimAge = ageMs(claim);
    if (claimAge !== undefined && claimAge > LOCK_GUARD_STALE_MS) unlinkQuietly(claim);
    return;
  }
  try {
    const now = readQuietly(guard);
    const nowAge = ageMs(guard);
    if (now === seen && nowAge !== undefined && ownerIsGone(now, nowAge)) unlinkQuietly(guard);
  } finally {
    unlinkQuietly(claim);
  }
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
