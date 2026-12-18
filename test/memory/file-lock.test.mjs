import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  LOCK_GUARD_STALE_MS, LOCK_GUARD_SUFFIX, LOCK_GUARD_WAIT_MS, LOCK_HELD_RETRY_MS, LOCK_STALE_MS,
  lockBusyCodes, lockGuardClaimPath, withFileLock,
} from '../../src/memory/file-lock.mjs';

/** How many processes contend in the multi-process tests. */
const CONTENDERS = 4;
/** Extra unlink delay (ms) per contender after the barrier, so a later unlink lands after an earlier create. */
const UNLINK_STAGGER_MS = 150;
/** The winner holds the lock (ms) longer than the slowest contender's delay, so a second entry would overlap. */
const HOLD_MS = 800;
/** How often (ms) the parent and the children look at the barrier files. */
const BARRIER_POLL_MS = 10;
/** A child stops waiting at the barrier after this (ms), so a broken test fails instead of hanging. */
const BARRIER_LIMIT_MS = 15000;

const lockIn = (t, prefix) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, 'usage.json.lock');
};
const age = (file, ms) => { const past = new Date(Date.now() - ms); fs.utimesSync(file, past, past); };
const moduleUrl = new URL('../../src/memory/file-lock.mjs', import.meta.url).href;

/** The id of a process that has already exited. */
async function deadPid() {
  const probe = spawn(process.execPath, ['-e', '']);
  await new Promise(resolve => probe.once('exit', resolve));
  return probe.pid;
}

/**
 * Starts CONTENDERS processes that all call withFileLock on `lock`. Each child
 * stops at a barrier the first time it calls `barrierCall` on `barrierPath`
 * (the moment it looks at the file it may take over), and continues only when
 * the parent has seen every child either at the barrier or finished. After the
 * barrier each child delays its unlink of the lock by a different amount. That
 * forces the interleaving where a later process removes an earlier one's fresh
 * file, without depending on how fast the machine is.
 */
async function contend(t, lock, barrierCall, barrierPath) {
  const log = `${lock}.log`, go = `${lock}.go`;
  const code = `import fs from 'node:fs'; import { withFileLock } from ${JSON.stringify(moduleUrl)};
    const [lock, log, go, barrierPath, index, hold] = [process.argv[1], process.argv[2], process.argv[3], process.argv[4], Number(process.argv[5]), Number(process.argv[6])];
    const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const exists = fs.existsSync, real = fs[${JSON.stringify(barrierCall)}], unlink = fs.unlinkSync;
    let waited = false;
    fs[${JSON.stringify(barrierCall)}] = (target, ...rest) => {
      if (target === barrierPath && !waited) {
        waited = true; fs.writeFileSync(lock + '.checked.' + index, '');
        for (let spent = 0; !exists(go) && spent < ${BARRIER_LIMIT_MS}; spent += ${BARRIER_POLL_MS}) sleep(${BARRIER_POLL_MS});
      }
      return real(target, ...rest);
    };
    fs.unlinkSync = target => { if (target === lock) sleep(index * ${UNLINK_STAGGER_MS}); return unlink(target); };
    process.on('message', message => {
      if (message !== 'start') return;
      let outcome;
      try {
        outcome = withFileLock(lock, () => { fs.appendFileSync(log, 'in\\n'); sleep(hold); fs.appendFileSync(log, 'out\\n'); return 'held'; }) ?? 'skipped';
      } catch (error) { outcome = 'error:' + error.code; }
      process.send(outcome, () => process.exit());
    }); process.send('ready');`;
  const children = Array.from({ length: CONTENDERS }, (_, index) => spawn(process.execPath,
    ['--input-type=module', '-e', code, lock, log, go, barrierPath, String(index), String(HOLD_MS)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  t.after(() => { for (const child of children) child.kill(); });
  const next = child => new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); });
  await Promise.all(children.map(next));
  let finished = 0;
  const outcomes = children.map(child => next(child).then(value => { finished += 1; return value; }));
  for (const child of children) child.send('start');
  const atBarrier = () => children.filter((_, index) => fs.existsSync(`${lock}.checked.${index}`)).length;
  while (atBarrier() + finished < CONTENDERS) await new Promise(resolve => setTimeout(resolve, BARRIER_POLL_MS));
  fs.writeFileSync(go, '');
  const results = await Promise.all(outcomes);
  return { results, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('separate processes take over a stale lock without two of them holding it', async t => {
  const lock = lockIn(t, 'file-lock-steal-');
  fs.writeFileSync(lock, ''); age(lock, LOCK_STALE_MS * 2);
  const { results, log } = await contend(t, lock, 'statSync', lock);
  assert.deepEqual(results.filter(value => value !== 'skipped'), ['held'], `Exclusive holder: ${results.join(', ')}`);
  assert.equal(log, 'in\nout\n', 'no second process entered while the first was inside');
});

test('separate processes clear a dead guard without two of them getting inside', async t => {
  const lock = lockIn(t, 'file-lock-dead-guard-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  fs.writeFileSync(lock, ''); age(lock, LOCK_STALE_MS * 2);
  fs.writeFileSync(guard, `${await deadPid()}:left-by-a-crash`);
  const { results, log } = await contend(t, lock, 'readFileSync', guard);
  assert.deepEqual(results.filter(value => value !== 'skipped'), ['held'], `Exclusive holder: ${results.join(', ')}`);
  assert.equal(log, 'in\nout\n', 'no second process entered while the first was inside');
  assert.equal(fs.existsSync(guard), false, 'the guard is gone afterwards');
});

test('a process that dies inside the guard does not block the next caller', async t => {
  const lock = lockIn(t, 'file-lock-died-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  // The child exits from inside the guarded section: statSync on the lock path is
  // only called there, so the guard is left behind exactly as a crash would leave it.
  const code = `import fs from 'node:fs'; import { withFileLock } from ${JSON.stringify(moduleUrl)};
    const lock = process.argv[1], stat = fs.statSync;
    fs.statSync = (target, options) => { if (target === lock) process.exit(); return stat(target, options); };
    withFileLock(lock, () => 'never runs');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, lock], { stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  assert.equal(fs.existsSync(guard), true, 'the dead process left its guard behind');
  assert.equal(fs.existsSync(lock), false, 'it never created the lock');
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'the owner is gone, so the guard is cleared at once');
  assert.equal(fs.existsSync(guard), false);
});

test('runs the work, returns its result and leaves no lock or guard behind', t => {
  const lock = lockIn(t, 'file-lock-basic-');
  assert.equal(withFileLock(lock, () => 42), 42);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.existsSync(`${lock}${LOCK_GUARD_SUFFIX}`), false);
  assert.throws(() => withFileLock(lock, () => { throw new Error('work failed'); }), /work failed/);
  assert.equal(fs.existsSync(lock), false, 'the lock is released when the work throws');
});

test('skips while another holder is inside', t => {
  const lock = lockIn(t, 'file-lock-held-');
  const outer = withFileLock(lock, () => withFileLock(lock, () => 'inner') ?? 'inner skipped');
  assert.equal(outer, 'inner skipped');
});

test('leaves a fresh lock alone and takes over a stale one', t => {
  const lock = lockIn(t, 'file-lock-stale-');
  fs.writeFileSync(lock, '');
  assert.equal(withFileLock(lock, () => 'ran'), undefined);
  assert.equal(fs.existsSync(lock), true, 'a live lock is not removed');
  age(lock, LOCK_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran');
  assert.equal(fs.existsSync(lock), false);
});

test('release leaves a lock that now belongs to someone else', t => {
  const lock = lockIn(t, 'file-lock-owner-');
  const outcome = withFileLock(lock, () => {
    // Another owner's id at the same path, as after a takeover.
    fs.writeFileSync(lock, 'another-owner');
    return 'ran';
  });
  assert.equal(outcome, 'ran');
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another-owner', "another owner's lock is neither deleted nor expired");
  assert.ok(Date.now() - fs.statSync(lock).mtimeMs < LOCK_STALE_MS);
});

test('a guard that stays busy during release expires the lock instead of stranding it', t => {
  const lock = lockIn(t, 'file-lock-release-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  // A live owner (this process) keeps the guard for the whole release.
  assert.equal(withFileLock(lock, () => { fs.writeFileSync(guard, `${process.pid}:busy`); return 'ran'; }), 'ran');
  assert.equal(fs.existsSync(lock), true, 'the lock could not be removed without the guard');
  assert.ok(Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS, 'so it was marked stale');
  fs.unlinkSync(guard);
  assert.equal(withFileLock(lock, () => 'next'), 'next', 'the next caller takes it over at once');
  assert.equal(fs.existsSync(lock), false);
});

test('a guard is taken only from an owner that is gone', async t => {
  const lock = lockIn(t, 'file-lock-guard-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  const blockedFor = () => { const started = Date.now(); const outcome = withFileLock(lock, () => 'ran'); return { outcome, ms: Date.now() - started }; };

  fs.writeFileSync(guard, `${process.pid}:paused`); age(guard, LOCK_GUARD_STALE_MS * 2);
  let attempt = blockedFor();
  assert.equal(attempt.outcome, undefined, 'a live owner keeps its guard however long it was paused');
  assert.ok(attempt.ms >= LOCK_GUARD_WAIT_MS, 'the caller waited for the guard before skipping');
  assert.equal(fs.readFileSync(guard, 'utf8'), `${process.pid}:paused`);

  age(guard, LOCK_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'a guard older than a lock may live belongs to a reused pid');

  fs.writeFileSync(guard, `${await deadPid()}:crashed`);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'a guard whose owner no longer exists is cleared at once');

  fs.writeFileSync(guard, '');
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'a guard with no owner yet is being created, so it is respected');
  age(guard, LOCK_GUARD_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'once it is old, its owner died before writing its id');
  assert.equal(fs.existsSync(guard), false);
});

test('a clearer acting on an old decision leaves the live guard that replaced the dead one', async t => {
  const lock = lockIn(t, 'file-lock-late-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  const dead = `${await deadPid()}:crashed`, live = `${process.pid}:took-over`;
  fs.writeFileSync(guard, dead);
  // Right after this caller has read the dead guard, another process clears it and a
  // live owner creates a new one: the caller's decision is now about a guard that is gone.
  const read = fs.readFileSync; t.after(() => { fs.readFileSync = read; });
  let replaced = false;
  fs.readFileSync = (target, ...rest) => {
    const value = read(target, ...rest);
    if (target === guard && !replaced) { replaced = true; fs.writeFileSync(guard, live); }
    return value;
  };
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'the caller skips');
  fs.readFileSync = read;
  assert.equal(fs.readFileSync(guard, 'utf8'), live, 'the live guard is neither moved nor removed');
  assert.equal(fs.existsSync(lockGuardClaimPath(guard, dead)), false, 'the claim on the dead guard is given back');
});

test('only the holder of the claim clears a dead guard, and a dead claim is expired', async t => {
  const lock = lockIn(t, 'file-lock-claim-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  const dead = `${await deadPid()}:crashed`, claim = lockGuardClaimPath(guard, dead);
  fs.writeFileSync(guard, dead); fs.writeFileSync(claim, `${process.pid}:clearing`);
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'another process is clearing this guard right now');
  assert.equal(fs.readFileSync(guard, 'utf8'), dead, 'so this caller does not touch it');
  age(claim, LOCK_GUARD_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'a claim left by a process that died while clearing is expired');
  assert.equal(fs.existsSync(guard), false);
  assert.equal(fs.existsSync(claim), false);
});

test('a failed owner write leaves no lock and no guard behind', t => {
  const lock = lockIn(t, 'file-lock-write-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  const open = fs.openSync, write = fs.writeSync; t.after(() => { fs.openSync = open; fs.writeSync = write; });
  for (const failing of [lock, guard]) {
    let fdOfFailing;
    fs.openSync = (target, flags) => { const fd = open(target, flags); if (target === failing) fdOfFailing = fd; return fd; };
    fs.writeSync = (fd, ...rest) => { if (fd === fdOfFailing) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); return write(fd, ...rest); };
    assert.throws(() => withFileLock(lock, () => 'ran'), { code: 'ENOSPC' });
    fs.openSync = open; fs.writeSync = write;
    assert.equal(fs.existsSync(lock), false, 'no ownerless lock is left for others to wait out');
    assert.equal(fs.existsSync(guard), false, 'and no guard');
  }
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'the next caller is not blocked');
});

test('a file Windows reports as held is retried, and a refusal that persists is an error', t => {
  const lock = lockIn(t, 'file-lock-codes-');
  const open = fs.openSync; t.after(() => { fs.openSync = open; });
  const refuse = (code, times) => { let left = times; fs.openSync = (target, flags) => { if (target === lock && left-- > 0) throw Object.assign(new Error(code), { code }); return open(target, flags); }; };
  // Empty on platforms where only EEXIST can mean "held".
  for (const code of lockBusyCodes().filter(code => code !== 'EEXIST')) {
    refuse(code, 2);
    assert.equal(withFileLock(lock, () => 'ran'), 'ran', `${code} that clears is retried and the lock is taken`);
    fs.openSync = open; fs.writeFileSync(lock, 'another-owner'); refuse(code, 2);
    assert.equal(withFileLock(lock, () => 'ran'), undefined, `${code} that clears into EEXIST is a held lock`);
    for (const exists of [true, false]) {
      fs.openSync = open; if (!exists) fs.unlinkSync(lock);
      refuse(code, Infinity);
      const started = Date.now();
      assert.throws(() => withFileLock(lock, () => 'ran'), { code }, `${code} that persists is a real error, file ${exists ? 'present' : 'absent'}`);
      assert.ok(Date.now() - started >= LOCK_HELD_RETRY_MS, 'after it was retried');
    }
  }
  refuse('EMFILE', Infinity);
  assert.throws(() => withFileLock(lock, () => 'ran'), { code: 'EMFILE' }, 'any other open error is thrown at once');
  fs.openSync = open;
  assert.equal(fs.existsSync(`${lock}${LOCK_GUARD_SUFFIX}`), false, 'the guard is released on every path');
  assert.deepEqual(lockBusyCodes('linux'), ['EEXIST']);
  for (const code of ['EEXIST', 'EPERM', 'EBUSY']) assert.ok(lockBusyCodes('win32').includes(code), `${code} can come from a held file on Windows`);
});
