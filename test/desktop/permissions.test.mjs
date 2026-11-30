import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';
import { DesktopSettingsStore } from '../../desktop/electron/settings.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-permissions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir };
}

test('permission mode defaults to Auto and persists in settings', t => {
  const { dir } = fixture(t);
  const file = path.join(dir, 'settings.json');
  const store = new DesktopSettingsStore(file);
  assert.equal(store.publicView({}).permissionMode, 'auto');
  store.update({ permissionMode: 'ask' });
  assert.equal(store.data.permissionMode, 'ask');
  const reloaded = new DesktopSettingsStore(file);
  reloaded.load();
  assert.equal(reloaded.data.permissionMode, 'ask');
});

test('full access requires an explicit confirmation', async t => {
  const { dir } = fixture(t);
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  await assert.rejects(engine.saveDesktopSettings({ permissionMode: 'full' }), /Confirm full access/);
  assert.throws(() => engine.updateTeammate('chief', { permissionMode: 'full' }), /Confirm full access/);
  engine.desktopSettings.data.permissionModeConfirmedAt = Date.now();
  engine.updateTeammate('chief', { permissionMode: 'full' });
  assert.equal(engine.teammates.find('chief').permissionMode, 'full');
});

test('a teammate can override the global mode without changing other chats', async t => {
  const { dir } = fixture(t);
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  engine.updateTeammate('chief', { permissionMode: 'ask' });
  assert.equal(engine.teammates.find('chief').permissionMode, 'ask');
  assert.equal(engine.teammates.find('new-agent').permissionMode, null);
  assert.equal(engine.desktopSettings.data.permissionMode, undefined, 'the global default is untouched');
});
