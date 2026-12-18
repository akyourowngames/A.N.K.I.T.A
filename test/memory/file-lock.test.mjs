import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  LOCK_GUARD_STALE_MS, LOCK_GUARD_SUFFIX, LOCK_STALE_MS, lockBusyCodes, withFileLock,
} from '../../src/memory/file-lock.mjs';

/** Unlink delays (ms) that make every contender check the stale lock before any of them removes it. */
const UNLINK_DELAYS_MS = [100, 250, 400, 550];
/** The winner holds the lock (ms) longer than the slowest contender's delay, so a second entry would overlap. */
const HOLD_MS = 800;

const lockIn = (t, prefix) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, 'usage.json.lock');
};
const age = (file, ms) => { const past = new Date(Date.now() - ms); fs.utimesSync(file, past, past); };

test('separate processes take over a stale lock without two of them holding it', async t => {
  const lock = lockIn(t, 'file-lock-steal-'), log = `${lock}.log`;
  fs.writeFileSync(lock, ''); age(lock, LOCK_STALE_MS * 2);
  const moduleUrl = new URL('../../src/memory/file-lock.mjs', import.meta.url).href;
  // Each child delays its unlink of the lock, so all of them have seen the stale
  // lock before the first one removes it: the interleaving that lets a second
  // process delete the first one's fresh lock when the steal is not serialised.
  const code = `import fs from 'node:fs'; import { withFileLock } from ${JSON.stringify(moduleUrl)};
    const [lock, log, delay, hold] = [process.argv[1], process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
    const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const unlink = fs.unlinkSync;
    fs.unlinkSync = target => { if (target === lock) sleep(delay); return unlink(target); };
    process.on('message', message => {
      if (message !== 'start') return;
      let outcome;
      try {
        outcome = withFileLock(lock, () => { fs.appendFileSync(log, 'in\\n'); sleep(hold); fs.appendFileSync(log, 'out\\n'); return 'held'; }) ?? 'skipped';
      } catch (error) { outcome = 'error:' + error.code; }
      process.send(outcome, () => process.exit());
    }); process.send('ready');`;
  const children = UNLINK_DELAYS_MS.map(delay => spawn(process.execPath,
    ['--input-type=module', '-e', code, lock, log, String(delay), String(HOLD_MS)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  t.after(() => { for (const child of children) child.kill(); });
  const next = child => new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); });
  await Promise.all(children.map(next));
  const outcomes = children.map(next); for (const child of children) child.send('start');
  const results = await Promise.all(outcomes);
  assert.deepEqual(results.filter(value => value !== 'skipped'), ['held'], `Exclusive holder: ${results.join(', ')}`);
  assert.equal(fs.readFileSync(log, 'utf8'), 'in\nout\n', 'no second process entered while the first was inside');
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

test('release leaves a lock that no longer belongs to the caller', t => {
  const lock = lockIn(t, 'file-lock-owner-');
  const stat = fs.statSync; t.after(() => { fs.statSync = stat; });
  const outcome = withFileLock(lock, () => {
    // From here on the path reports another file, as it would after a takeover.
    fs.statSync = (target, options) => {
      const real = stat(target, options);
      if (target === lock && options?.bigint) real.ino += 1n;
      return real;
    };
    return 'ran';
  });
  fs.statSync = stat;
  assert.equal(outcome, 'ran');
  assert.equal(fs.existsSync(lock), true, "another owner's lock is not deleted");
});

test('a lock the platform reports as held is a skip, and any other open error still throws', t => {
  const lock = lockIn(t, 'file-lock-codes-');
  const open = fs.openSync; t.after(() => { fs.openSync = open; });
  const failWith = code => { fs.openSync = (target, flags) => { if (target === lock) throw Object.assign(new Error(code), { code }); return open(target, flags); }; };
  for (const code of lockBusyCodes()) {
    failWith(code);
    assert.equal(withFileLock(lock, () => 'ran'), undefined, `${code} means someone else has the lock`);
  }
  failWith('EMFILE');
  assert.throws(() => withFileLock(lock, () => 'ran'), { code: 'EMFILE' });
  fs.openSync = open;
  assert.equal(fs.existsSync(`${lock}${LOCK_GUARD_SUFFIX}`), false, 'the guard is released on both paths');
  assert.deepEqual(lockBusyCodes('linux'), ['EEXIST']);
  for (const code of ['EEXIST', 'EPERM', 'EBUSY']) assert.ok(lockBusyCodes('win32').includes(code), `${code} is a held lock on Windows`);
});

test('a busy guard blocks a takeover, and a guard left by a dead process is cleared', t => {
  const lock = lockIn(t, 'file-lock-guard-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  fs.writeFileSync(lock, ''); age(lock, LOCK_STALE_MS * 2);
  fs.writeFileSync(guard, '');
  assert.equal(withFileLock(lock, () => 'ran'), undefined);
  assert.equal(fs.existsSync(lock), true, 'the stale lock is untouched while another process is in the guard');
  assert.equal(fs.existsSync(guard), true, 'a live guard is not removed');
  age(guard, LOCK_GUARD_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'the caller that clears a dead guard skips this round');
  assert.equal(fs.existsSync(guard), false);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'the next caller proceeds');
});

test('a process that dies inside the guard only delays the next takeover', async t => {
  const lock = lockIn(t, 'file-lock-died-'), guard = `${lock}${LOCK_GUARD_SUFFIX}`;
  const moduleUrl = new URL('../../src/memory/file-lock.mjs', import.meta.url).href;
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
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'a fresh guard is respected, so callers skip');
  age(guard, LOCK_GUARD_STALE_MS * 2);
  assert.equal(withFileLock(lock, () => 'ran'), undefined, 'the caller that clears the dead guard skips this round');
  assert.equal(fs.existsSync(guard), false);
  assert.equal(withFileLock(lock, () => 'ran'), 'ran', 'the next caller takes the lock');
});
