import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../../src/core/agent.mjs';
import { permissionDecision, commandEscapesWorkspace } from '../../src/core/permission-policy.mjs';

function agent(workspacePath, permissionMode, confirm) {
  const calls = [];
  const instance = new Agent({
    client: {}, skillsEnabled: false, workspacePath, memoryEnabled: false,
    config: { tools: true, permissionMode, autoApprove: false, memoryConsolidation: false },
    confirm: async (name, detail) => { calls.push({ name, detail }); return confirm?.(name, detail) ?? true; },
    print: () => {}, write: () => {},
  });
  return { instance, calls };
}
const call = (name, args) => ({ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('the auto mode matrix allows workspace edits and asks for destructive actions', () => {
  const ctx = { permissionMode: 'auto', workspacePath: path.join(os.tmpdir(), 'workspace') };
  assert.equal(permissionDecision(ctx, 'write_file', { path: 'a.txt' }), 'allow');
  assert.equal(permissionDecision(ctx, 'apply_patch', {}), 'allow');
  assert.equal(permissionDecision(ctx, 'delete_file', { path: 'a.txt' }), 'ask');
  assert.equal(permissionDecision(ctx, 'move_file', {}), 'ask');
  assert.equal(permissionDecision(ctx, 'run_command', { command: 'npm test' }), 'allow');
  assert.equal(permissionDecision(ctx, 'git', {}), 'allow');
  assert.equal(permissionDecision(ctx, 'browser', {}), 'ask');
  assert.equal(permissionDecision({ ...ctx, permissionMode: 'ask' }, 'write_file', {}), 'ask');
  assert.equal(permissionDecision({ ...ctx, permissionMode: 'full' }, 'delete_file', {}), 'allow');
});

test('outside absolute paths in a command still ask in auto mode', () => {
  const workspace = path.join(os.tmpdir(), 'ankita-perm-ws');
  const outside = path.join(os.tmpdir(), 'ankita-perm-outside', 'file.txt');
  assert.equal(commandEscapesWorkspace('npm test', workspace), false);
  assert.equal(commandEscapesWorkspace(`cat "${outside}"`, workspace), true);
  assert.equal(permissionDecision({ permissionMode: 'auto', workspacePath: workspace }, 'run_command', { command: `cat "${outside}"` }), 'ask');
});

test('auto mode writes inside the workspace without an approval prompt', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-perm-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { instance, calls } = agent(dir, 'auto');
  const output = await instance.runToolCall(call('write_file', { path: 'note.txt', content: 'hello' }));
  assert.doesNotMatch(String(output), /denied|needs approval/i);
  assert.equal(fs.readFileSync(path.join(dir, 'note.txt'), 'utf8'), 'hello');
  assert.equal(calls.length, 0);
});

test('ask mode still asks for a workspace edit', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-perm-ask-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { instance, calls } = agent(dir, 'ask');
  await instance.runToolCall(call('write_file', { path: 'note.txt', content: 'hello' }));
  assert.equal(calls.length, 1);
  assert.match(calls[0].name, /write_file/);
});

test('delete asks in auto mode and a denial keeps the file', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-perm-delete-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
  const { instance, calls } = agent(dir, 'auto', () => false);
  const output = await instance.runToolCall(call('delete_file', { path: 'keep.txt' }));
  assert.equal(calls.length, 1);
  assert.match(String(output), /denied/i);
  assert.ok(fs.existsSync(path.join(dir, 'keep.txt')));
});

test('full access can write outside the workspace without asking', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-perm-full-ws-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-perm-full-out-'));
  t.after(() => { fs.rmSync(workspace, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
  const { instance, calls } = agent(workspace, 'full');
  const target = path.join(outside, 'outside.txt');
  const output = await instance.runToolCall(call('write_file', { path: target, content: 'outside' }));
  assert.doesNotMatch(String(output), /outside the workspace boundary/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'outside');
  assert.equal(calls.length, 0);
});
