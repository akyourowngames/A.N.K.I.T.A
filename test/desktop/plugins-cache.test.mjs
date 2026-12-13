import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ComposioStore } from '../../src/integrations/composio-store.mjs';
import { DesktopPlugins } from '../../desktop/electron/plugins.mjs';

const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const OVERVIEW_TTL_MS = 15_000; // Mirrors the production window at this boundary assertion.
const CATALOG_TTL_MS = 300_000; // Mirrors the production catalogue window.

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-plugins-cache-'));
  t.after(() => { assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(os.tmpdir())); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'composio.json');
  new ComposioStore(file).update({ userId: 'ankita_cache_test', sessionId: 's1' });
  const calls = { overview: 0, catalog: 0 };
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    if (address.includes('/connected_accounts?')) { calls.overview++; return json({ items: [] }); }
    if (address.includes('/toolkits?') && !address.includes('/tool_router/')) {
      calls.catalog++;
      return json({ items: [{ slug: 'gmail', name: 'Gmail', description: 'Read your inbox' }, { slug: 'slack', name: 'Slack', description: 'Team chat' }] });
    }
    if (address.includes('/auth_configs?')) return json({ items: [] });
    if (address.includes('/tool_router/session/s1/link')) return json({ redirect_url: 'https://app.composio.dev/connect/gmail' });
    if (address.includes('/tool_router/session/s1/toolkits?')) return json({ items: [] });
    if (address.includes('/tool_router/session/s1')) return json({ session_id: 's1', mcp: { url: 'https://app.composio.dev/tool_router/v3/s1/mcp' }, config: { user_id: 'ankita_cache_test', multi_account: { enable: true }, auth_configs: {} } });
    if (init.method === 'DELETE') return json({});
    throw new Error(`Unexpected request: ${address}`);
  };
  let now = 0;
  const plugins = new DesktopPlugins({ getConfig: () => ({ composioApiKey: 'ak_test' }), storeFile: file, fetchImpl, now: () => now,
    overviewTtlMs: OVERVIEW_TTL_MS, catalogTtlMs: CATALOG_TTL_MS });
  return { plugins, calls, advance: ms => { now += ms; } };
}

test('overview is served from cache until its TTL and connect forces the next read', async t => {
  const { plugins, calls, advance } = fixture(t);
  const first = await plugins.overview();
  assert.equal(calls.overview, 1);
  assert.equal(typeof first.cachedAt, 'string', 'the wire type carries the cache stamp additively');
  await plugins.overview();
  assert.equal(calls.overview, 1, 'a second call inside the TTL is free');
  advance(OVERVIEW_TTL_MS);
  await plugins.overview();
  assert.equal(calls.overview, 2, 'the TTL boundary fetches again');
  await plugins.connect({ slug: 'gmail' });
  await plugins.overview();
  assert.equal(calls.overview, 3, 'a connect invalidates the cache for the next read');
});

test('concurrent overview callers share one network round trip', async t => {
  const { plugins, calls } = fixture(t);
  const [a, b, c] = await Promise.all([plugins.overview(), plugins.overview(), plugins.overview()]);
  assert.equal(calls.overview, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
});

test('an identical catalogue query is cached and a new query or TTL expiry fetches', async t => {
  const { plugins, calls, advance } = fixture(t);
  const first = await plugins.catalog({ query: 'gmail' });
  assert.deepEqual(first.cards.map(card => card.slug), ['gmail']);
  const again = await plugins.catalog({ query: 'gmail' });
  assert.deepEqual(again, first, 'the same {query, cursor} returns the cached page');
  assert.equal(calls.catalog, 1);
  await plugins.catalog({ query: '' });
  assert.equal(calls.catalog, 2, 'a different query is a different key');
  advance(CATALOG_TTL_MS);
  await plugins.catalog({ query: 'gmail' });
  assert.equal(calls.catalog, 3, 'an expired catalogue page is fetched again');
});

test('a catalogue refresh after connect is not served by a pre-connect response', async t => {
  const { plugins, calls } = fixture(t);
  const pending = plugins.catalog({ query: 'gmail' });
  await plugins.connect({ slug: 'gmail' }); // Invalidate while the catalogue is in flight.
  await pending;
  await plugins.catalog({ query: 'gmail' });
  assert.equal(calls.catalog, 2, 'the response that started before the connect did not populate the cache');
});
