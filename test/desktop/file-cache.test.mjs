import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_NEGATIVE_TTL_MS, FileCache, readJsonCached, resetFileCache, statSignature } from '../../desktop/electron/file-cache.mjs';

function temporaryDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-file-cache-'));
  t.after(() => { assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(os.tmpdir())); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('a stat signature is mtimeMs:size and missing files read as null', t => {
  const dir = temporaryDir(t), file = path.join(dir, 'store.json');
  fs.writeFileSync(file, JSON.stringify({ value: 'one' }));
  const stat = fs.statSync(file);
  assert.equal(statSignature(file), `${stat.mtimeMs}:${stat.size}`);
  assert.equal(statSignature(path.join(dir, 'missing.json')), null);
});

test('an unchanged signature serves the parsed value and a changed one re-reads it', t => {
  const dir = temporaryDir(t), file = path.join(dir, 'store.json');
  fs.writeFileSync(file, JSON.stringify({ value: 'one' }));
  let transforms = 0;
  const cache = new FileCache();
  const options = { transform: raw => { transforms++; return { ...raw, seen: true }; } };
  const first = cache.read(file, options);
  assert.deepEqual(first, { value: 'one', seen: true });
  assert.deepEqual(cache.stats(), { hits: 0, misses: 1, parses: 1, missing: 0, entries: 1 });
  assert.deepEqual(cache.read(file, options), first, 'a hit returns the cached value');
  assert.equal(transforms, 1, 'transform runs once per parse, never on a hit');
  assert.deepEqual(cache.stats(), { hits: 1, misses: 1, parses: 1, missing: 0, entries: 1 });

  fs.writeFileSync(file, JSON.stringify({ value: 'one and a longer value' })); // Size differs, so the signature does.
  assert.equal(cache.read(file, options).value, 'one and a longer value');
  assert.equal(cache.stats().parses, 2);

  // A same-size rewrite is still noticed when the mtime moves.
  const before = fs.statSync(file).mtimeMs;
  fs.utimesSync(file, new Date(before + 5_000), new Date(before + 5_000));
  const reads = cache.stats().parses;
  cache.read(file, options);
  assert.ok(cache.stats().parses > reads, 'a new mtime re-reads even with the same size');
});

test('a missing file stays negative-cached only for the TTL and only for ENOENT', t => {
  const dir = temporaryDir(t), file = path.join(dir, 'later.json');
  let now = 0;
  const cache = new FileCache({ now: () => now });
  assert.deepEqual(cache.read(file, { fallback: [] }), []);
  assert.equal(cache.stats().missing, 1);
  fs.writeFileSync(file, JSON.stringify({ ready: true }));
  assert.deepEqual(cache.read(file, { fallback: [] }), [], 'the negative window hides a file created inside it');
  assert.equal(cache.stats().parses, 0);
  now += DEFAULT_NEGATIVE_TTL_MS;
  assert.deepEqual(cache.read(file, { fallback: [] }), { ready: true }, 'the TTL closing re-probes the path');

  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ not json');
  assert.throws(() => cache.read(broken, { fallback: [] }), SyntaxError, 'a malformed file is an error, not a permanent miss');
  fs.writeFileSync(broken, JSON.stringify({ fixed: true }));
  assert.deepEqual(cache.read(broken, { fallback: [] }), { fixed: true });
});

test('the module-level reader shares one cache and can be reset for tests', t => {
  const dir = temporaryDir(t), file = path.join(dir, 'store.json');
  fs.writeFileSync(file, JSON.stringify({ shared: true }));
  resetFileCache();
  assert.deepEqual(readJsonCached(file), { shared: true });
  assert.deepEqual(readJsonCached(file), { shared: true });
  assert.equal(resetFileCache(), undefined);
  assert.deepEqual(readJsonCached(file), { shared: true });
});
