import test from 'node:test';
import assert from 'node:assert/strict';
import { readCache, writeCache, isFresh, invalidateCache, subscribeCache, loadCache, resetResourceCache } from '../../desktop/renderer/src/lib/resource-cache.ts';

test.beforeEach(() => resetResourceCache());

test('writes are readable and expire at the ttl boundary', () => {
  writeCache('k', { value: 1 }, 1_000);
  assert.deepEqual(readCache('k')?.value, { value: 1 });
  assert.equal(isFresh('k', 500, 1_400), true);
  assert.equal(isFresh('k', 500, 1_600), false);
  assert.equal(isFresh('missing', 500), false);
});

test('concurrent loads share one request', async () => {
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const loader = async () => { calls += 1; await gate; return 'value'; };
  const first = loadCache('k', loader, { ttlMs: 60_000 });
  const second = loadCache('k', loader, { ttlMs: 60_000 });
  release();
  assert.equal(await first, 'value');
  assert.equal(await second, 'value');
  assert.equal(calls, 1);
  assert.equal(readCache('k')?.value, 'value');
});

test('a fresh entry skips the loader; force bypasses it', async () => {
  let calls = 0;
  const loader = async () => { calls += 1; return calls; };
  assert.equal(await loadCache('k', loader, { ttlMs: 60_000 }), 1);
  assert.equal(await loadCache('k', loader, { ttlMs: 60_000 }), 1);
  assert.equal(calls, 1);
  assert.equal(await loadCache('k', loader, { ttlMs: 60_000, force: true }), 2);
});

test('a response that started before invalidation never commits', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = loadCache('k', async () => { await gate; return 'old'; }, { ttlMs: 60_000 });
  invalidateCache('k');
  release();
  assert.equal(await pending, 'old');
  assert.equal(readCache('k'), null);
});

test('invalidation keeps the stale value visible and notifies subscribers', () => {
  writeCache('k', 'stale');
  let notified = 0;
  const off = subscribeCache('k', () => { notified += 1; });
  invalidateCache('k');
  assert.equal(notified, 1);
  assert.deepEqual(readCache('k'), { value: 'stale', at: 0 });
  off();
  invalidateCache('k');
  assert.equal(notified, 1);
});
