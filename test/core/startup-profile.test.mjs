import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const url = new URL('../../src/core/startup-profile.mjs', import.meta.url);
async function api() { assert.ok(fs.existsSync(url), 'startup profiler exists'); return import(url.href); }

test('profile sorts measured milliseconds and bounds retained entries without error payloads', async () => {
  const { StartupProfile } = await api();
  let now = 0;
  const profile = new StartupProfile({ now: () => now, limit: 2 });
  now = 7; profile.finish('skill', 'fast', 0, 'ready');
  now = 20; profile.finish('plugin', 'slow', 0, 'error');
  assert.equal(profile.snapshot()[0].durationMs, 20);
  profile.finish('skill', 'new', 19, 'ready');
  assert.equal(profile.snapshot().length, 2);
  assert.match(profile.format(), /slow.*20.*ms.*error/);
  assert.match(profile.format(), /mcp disable slow/);
});

test('real skill loading records successful and malformed entries and cache hits do not replace timings', async t => {
  const { startupProfile } = await api();
  const { loadSkills, reloadSkills } = await import('../../src/core/skills.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-skills-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['good', 'bad']) fs.mkdirSync(path.join(root, name));
  fs.writeFileSync(path.join(root, 'good', 'SKILL.md'), '---\nname: good\ndescription: Explain the current example clearly.\n---\nFollow the user.');
  fs.writeFileSync(path.join(root, 'bad', 'SKILL.md'), 'invalid');
  startupProfile.clear(); reloadSkills(); loadSkills(root);
  const records = startupProfile.snapshot();
  assert.equal(records.find(r => r.name === 'good')?.status, 'ready');
  assert.equal(records.find(r => r.name === 'bad')?.status, 'error');
  loadSkills(root); assert.deepEqual(startupProfile.snapshot(), records);
});

test('a real MCP HTTP handshake and a failed connection both produce plugin startup timings', async t => {
  const { startupProfile } = await api();
  const { McpManager } = await import('../../src/integrations/mcp-manager.mjs');
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const call = JSON.parse(body);
    if (!call.id) { res.writeHead(202); res.end(); return; }
    const result = call.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'timing-fixture', version: '1' } } : { tools: [] };
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const manager = new McpManager();
  t.after(async () => { await manager.closeAll(); await new Promise(resolve => server.close(resolve)); });
  startupProfile.clear();
  let setupRan = false;
  manager.setConnectionSetup('timing-fixture', () => {
    assert.equal(manager.has('timing-fixture'), false, 'host setup completes before exposing the connection');
    setupRan = true;
  });
  await manager.connect({ id: 'timing-fixture', transport: 'http', url: `http://127.0.0.1:${server.address().port}` });
  assert.equal(setupRan, true);
  assert.equal(startupProfile.snapshot().find(r => r.name === 'timing-fixture')?.status, 'ready');
  await assert.rejects(manager.connect({ id: 'failed-fixture', command: 'missing-ankita-timing-fixture' }));
  assert.equal(startupProfile.snapshot().find(r => r.name === 'failed-fixture')?.status, 'error');
  manager.setConnectionSetup('failed-setup', () => { throw new Error('Test host setup failure'); });
  await assert.rejects(manager.connect({ id: 'failed-setup', transport: 'http', url: `http://127.0.0.1:${server.address().port}` }), /Test host setup failure/);
  assert.equal(startupProfile.snapshot().find(r => r.name === 'failed-setup')?.status, 'error');
  assert.equal(manager.has('failed-setup'), false);
  assert.equal(manager.isConnecting('failed-setup'), false);
});

test('desktop startup report uses the same live measurements', async () => {
  await api();
  const { DesktopEngine } = await import('../../desktop/electron/engine.mjs');
  assert.equal(typeof DesktopEngine.prototype.getStartupProfile, 'function');
  const report = DesktopEngine.prototype.getStartupProfile.call({});
  assert.match(report.map(segment => segment.text).join(''), /Startup timings.*\n.*[Ff]irst/s);
});

test('per-kind caps keep the slowest entry, reject typo kinds, and mark stale rows', async () => {
  const { StartupProfile, PROFILE_KINDS } = await api();
  let now = 0, wall = 1000;
  const profile = new StartupProfile({ now: () => now, wallNow: () => wall, limit: 8, perKindLimit: 2 });
  now = 30; profile.finish('plugin', 'slow-plugin', 0, 'ready');
  now = 5; profile.finish('plugin', 'fast-a', 0, 'ready');
  now = 6; profile.finish('plugin', 'fast-b', 0, 'ready');
  const plugins = profile.snapshot().filter(record => record.kind === 'plugin');
  assert.equal(plugins.length, 2);
  assert.ok(plugins.some(record => record.name === 'slow-plugin'), 'a slow plugin is never pushed out by fast entries');
  assert.deepEqual(PROFILE_KINDS, ['plugin', 'skill']);
  assert.throws(() => profile.finish('skil', 'typo', 0, 'ready'), /Unknown startup profile kind/);
  wall += 11 * 60 * 1000;
  assert.equal(profile.snapshot().find(record => record.name === 'slow-plugin')?.stale, true, 'age is visible, not silently dropped');
  assert.match(profile.format(), /slow-plugin.*stale/);
});

test('every row shows its age next to the duration and only stale rows are marked for dimming', async () => {
  const { StartupProfile } = await api();
  let now = 0, wall = 1000;
  const profile = new StartupProfile({ now: () => now, wallNow: () => wall });
  assert.deepEqual(profile.segments().map(segment => segment.stale), [false], 'an empty report has only its heading');
  now = 30; profile.finish('plugin', 'old', 0, 'ready');
  wall += 11 * 60 * 1000;
  now = 5; profile.finish('skill', 'fresh', 0, 'ready');
  assert.match(profile.format(), /plugin old 30\.0 ms, 11m ago \(ready; stale/);
  assert.match(profile.format(), /skill fresh 5\.0 ms, just now \(ready;/);
  const stale = profile.segments().filter(segment => segment.stale);
  assert.equal(stale.length, 1);
  assert.match(stale[0].text, /^plugin old /);
  assert.equal(profile.segments().map(segment => segment.text).join(''), profile.format());
});

test('cold baselines sit next to warm timings and first tool calls get their own table', async () => {
  const { StartupProfile } = await api();
  let now = 0, wall = 5000;
  const profile = new StartupProfile({ now: () => now, wallNow: () => wall });
  now = 40; profile.finish('skill', 'warmable', 0, 'ready');
  now = 10; profile.finish('skill', 'warmable', 0, 'ready');
  assert.match(profile.format(), /cold 40\.0 ms/, 'the first (cold) number is not lost to a warm reload');
  now = 25; profile.firstUse('read_file', 0, 'ok');
  now = 99; profile.firstUse('read_file', 0, 'ok');
  assert.match(profile.firstUseReport(), /read_file 25\.0 ms \(ok\)/);
  assert.doesNotMatch(profile.firstUseReport(), /99\.0/);
  assert.doesNotMatch(profile.format(), /read_file/, 'first-use rows stay out of the boot report');
});
