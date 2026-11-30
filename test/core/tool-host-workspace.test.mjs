import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../../src/core/agent.mjs';

function agent(workspaceMissing, workspacePath = null) {
  return new Agent({
    client: {}, skillsEnabled: false, workspacePath,
    config: { tools: true, autoApprove: true, memoryConsolidation: false, workspaceMissing },
    print: () => {}, write: () => {},
  });
}

test('a folderless chat does not advertise workspace-bound tools', () => {
  const names = agent(true).currentSpecs().map(spec => spec.function.name);
  for (const name of ['read_file', 'list_dir', 'write_file', 'run_command', 'git', 'delegate_task']) {
    assert.ok(!names.includes(name), `${name} must not be advertised without a workspace`);
  }
  assert.ok(names.includes('recall'), 'memory tools stay available');
});

test('a folderless chat refuses workspace tools even if called directly', async () => {
  const output = await agent(true).runToolCall({
    id: 'call-1', type: 'function',
    function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo hi' }) },
  });
  assert.match(String(output), /No folder is selected/);
});

test('a workspace agent still advertises and runs its file tools', () => {
  const names = agent(false, process.cwd()).currentSpecs().map(spec => spec.function.name);
  assert.ok(names.includes('read_file'));
  assert.ok(names.includes('run_command'));
});
