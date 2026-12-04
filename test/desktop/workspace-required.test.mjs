import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';
import { ProjectStore } from '../../src/memory/projects.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-workspace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  return { dir, engine };
}

test('interactive chats no longer fall back to the scratch folder', t => {
  const { engine } = fixture(t);
  assert.equal(engine.workspaceFor(null), null);
  assert.ok(engine.workspaceFor(null, { fallback: true }), 'explicit browser/job surfaces keep a scratch home');
});

test('choosing a folder creates and assigns a workspace project', t => {
  const { dir, engine } = fixture(t);
  const project = engine.createProjectFromFolder('chief', dir);
  assert.equal(engine.teammates.find('chief').projectId, project.id);
  const stored = new ProjectStore(engine.projectsFile).load().find(project.id);
  assert.equal(fs.realpathSync(stored.path), fs.realpathSync(dir));
  assert.equal(engine.workspaceFor(stored), fs.realpathSync(dir));
});
