import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';

const CACHED_MODELS = [{ id: 'cached-model', name: 'Cached', vendor: 'test', context: 0, tools: true }];
const LIVE_MODELS = [{ id: 'live-model', name: 'Live', vendor: 'test', context: 0, tools: true }];

test('local init paints from the provider cache while the handshake continues', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-staging-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'provider-cache.json'), JSON.stringify({ at: Date.now(), provider: 'test', model: 'cached-model', models: CACHED_MODELS }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const events = [];
  const engine = new DesktopEngine({
    teammateFile: path.join(dir, 'teammates.json'), projectsFile: path.join(dir, 'projects.json'),
    settingsFile: path.join(dir, 'settings.json'), channelsFile: path.join(dir, 'channels.json'), sessionsDir: dir,
    config: { provider: 'test', tools: false, agentName: 'Ankita', username: 'User' },
    bootstrap: async () => { await gate; return { client: {}, tool: null, models: LIVE_MODELS, model: 'live-model', provider: { name: 'test' } }; },
    mcp: { reconcile: async () => {}, ensureComposio: async () => {}, closeAll: async () => {}, summaries: () => [], connectedIds: [] },
    emit: event => events.push(event),
  });
  t.after(() => engine.close());

  await engine.initLocal();
  assert.deepEqual(engine.listModels().map(model => model.id), ['cached-model'], 'the picker paints from the last good list');
  assert.equal(engine.providerReady(), false, 'local init does not claim a live provider');

  const pending = engine.init();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(engine.providerReady(), false, 'the handshake is still in flight');

  release();
  await pending;
  assert.equal(engine.providerReady(), true);
  assert.deepEqual(engine.listModels().map(model => model.id), ['live-model']);
  assert.ok(events.some(event => event.type === 'settings-updated' && event.models?.some(model => model.id === 'live-model')), 'the renderer hears about the live model list');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'provider-cache.json'), 'utf8'));
  assert.deepEqual(saved.models.map(model => model.id), ['live-model'], 'the next launch caches the live list');
});
