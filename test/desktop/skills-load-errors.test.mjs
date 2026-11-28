import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-skill-errors-'));
process.env.CONFIG_DIR = path.join(root, 'config');
fs.mkdirSync(process.env.CONFIG_DIR, { recursive: true });
const { DesktopEngine } = await import('../../desktop/electron/engine.mjs');
const { run: readSkill } = await import('../../tools/skills/skill.mjs');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a broken installed skill reports its exact load failure to settings and the skill reader', () => {
  const skillsRoot = path.join(root, 'skills');
  fs.mkdirSync(path.join(skillsRoot, 'bad'), { recursive: true });
  fs.writeFileSync(path.join(skillsRoot, 'bad', 'SKILL.md'),
    '---\nname: other\ndescription: A valid-looking entry whose folder name does not match.\n---\nBody.\n');
  fs.writeFileSync(path.join(process.env.CONFIG_DIR, 'skill-roots.json'), JSON.stringify({ version: 1, roots: [skillsRoot] }));

  const directory = path.join(root, 'profile');
  const engine = new DesktopEngine({
    teammateFile: path.join(directory, 'teammates.json'), settingsFile: path.join(directory, 'settings.json'),
    sessionsDir: directory, channelsFile: path.join(directory, 'channels.json'), projectsFile: path.join(directory, 'projects.json'),
    browserFile: path.join(directory, 'browser.json'), credentialFile: path.join(directory, 'credentials.json'),
    envPath: path.join(directory, 'config.env'), config: { provider: 'test', tools: true, model: '' },
    bootstrap: async () => ({ client: {}, tool: null, models: [{ id: 'fast', tools: true }], model: 'fast', provider: { name: 'test' } }),
    mcp: { reconcile: async () => {}, ensureComposio: async () => {}, summaries: () => [], alwaysOnIds: () => [], specs: () => [], has: () => false, closeAll: async () => {} },
  });

  assert.deepEqual(engine.listSkillErrors(), [{ name: 'bad', error: 'invalid or mismatched name' }]);
  assert.match(readSkill({ name: 'bad' }), /could not be loaded: invalid or mismatched name/);
  assert.match(readSkill({ name: 'missing' }), /Unknown skill "missing"/);
});
