import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, AUTO_APPROVE_RETIRED_NOTICE } from '../../src/core/config.mjs';
import { ToolHost } from '../../src/core/tool-host.mjs';
import { permissionDecision } from '../../src/core/permission-policy.mjs';
import { effectiveMode } from '../../desktop/shared/permissions.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-auto-retired-'));
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
const missing = path.join(directory, 'missing.env'); // Isolated from the user's real config files.
const text = result => result.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
const call = (name, args = {}) => ({ id: 'auto-retired-proof', name, arguments: args });
const hostContext = (extra = {}) => ({ cwd: directory, workspacePath: directory, state: { activatedTools: new Set() },
  config: { memoryConsolidation: false, permissionMode: 'auto', ...extra.config }, ...extra });

// Runs first on purpose: the retirement notice is emitted once per process.
test('AUTO_APPROVE in the environment is ignored and announced once', () => {
  const warnings = [];
  const originalWarn = console.warn, originalValue = process.env.AUTO_APPROVE;
  console.warn = message => warnings.push(message);
  process.env.AUTO_APPROVE = '1';
  try {
    const options = { globalEnvFile: missing, personalityFile: missing };
    const first = loadConfig(missing, options);
    const second = loadConfig(missing, options);
    for (const config of [first, second]) {
      assert.equal('autoApprove' in config, false, 'the retired key must not exist');
      assert.equal(config.permissionMode, undefined, 'no mode is invented from the env var');
    }
    assert.deepEqual(warnings, [AUTO_APPROVE_RETIRED_NOTICE]);
  } finally {
    console.warn = originalWarn;
    if (originalValue === undefined) delete process.env.AUTO_APPROVE; else process.env.AUTO_APPROVE = originalValue;
  }
});

test('a config-level autoApprove flag cannot grant approval without a session grant', async () => {
  const target = path.join(directory, 'keep-config.txt');
  fs.writeFileSync(target, 'keep');
  let prompts = 0;
  const host = new ToolHost({ context: hostContext({ config: { autoApprove: true } }), authorize: async () => { prompts++; return false; } });
  const result = await host.execute(call('delete_file', { path: 'keep-config.txt' }));
  assert.equal(result.isError, true);
  assert.equal(prompts, 1, 'auto mode still asks for a destructive tool');
  assert.match(text(result), /denied permission/i);
  assert.ok(fs.existsSync(target), 'the file survives');
});

test('the session grant feeds the matrix and allows a destructive tool', async () => {
  const target = path.join(directory, 'granted.txt');
  fs.writeFileSync(target, 'granted');
  const ctx = hostContext({ autoApprove: true });
  assert.equal(effectiveMode(ctx), 'full');
  assert.equal(permissionDecision(ctx, 'delete_file', { path: target }), 'allow');
  let prompts = 0;
  const host = new ToolHost({ context: ctx, authorize: async () => { prompts++; return false; } });
  const result = await host.execute(call('delete_file', { path: 'granted.txt' }));
  assert.equal(result.isError, false, text(result));
  assert.equal(prompts, 0);
  assert.equal(fs.existsSync(target), false);
});

test('the neverAuto guard keeps its friendly error in auto mode and lifts with the session grant', async () => {
  const args = { action: 'allow', tool: 'GMAIL_SEND_EMAIL' }; // A tier change must never run unprompted.
  let prompts = 0;
  const strict = new ToolHost({ context: hostContext(), authorize: async () => { prompts++; return false; } });
  const blocked = await strict.execute(call('composio', args));
  assert.equal(blocked.isError, true);
  assert.match(text(blocked), /can change approval settings/);
  assert.match(text(blocked), /run it interactively/);
  assert.equal(prompts, 0, 'the guard answers before any dialog');

  const granted = new ToolHost({ context: hostContext({ autoApprove: true }), authorize: async () => { prompts++; return false; } });
  const asked = await granted.execute(call('composio', args));
  assert.doesNotMatch(text(asked), /can change approval settings/);
  assert.equal(prompts, 1, 'the granted session still confirms a tier change instead of running it');
  assert.match(text(asked), /denied permission/i);
});
