import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AssistantTaskStore } from '../../src/assistant/tasks.mjs';
import { beginAssistantTask } from '../../src/assistant/task-run.mjs';
import { createSubagentRuntime } from '../../src/core/subagents/runtime.mjs';
import { Agent } from '../../src/core/agent.mjs';
import * as registry from '../../src/core/subagents/registry.mjs';
import * as index from '../../tools/index.mjs';

function parentConfig() {
  const defaults = registry.SUBAGENT_DEFAULTS;
  return {
    tools: true, autoApprove: true, permissionMode: 'full',
    subagentsEnabled: defaults.enabled, maxSubagentDepth: defaults.maxDepth,
    maxConcurrentSubagents: defaults.concurrency, maxSubagentsPerTurn: defaults.perTurn,
    subagentMaxToolSteps: defaults.toolSteps, subagentMaxToolCalls: defaults.toolCalls,
    subagentTimeoutMs: defaults.timeoutMs, subagentMaxTokens: defaults.tokens,
    subagentMaxResultBytes: defaults.resultBytes,
  };
}

test('a detached child uses tools after its parent task has finished', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-detached-tools-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new AssistantTaskStore({ directory: path.join(dir, 'assistant-tasks') });
  store.start(store.create({ ownerId: 'chief', goal: 'detached work', workspacePath: dir }).id, { ownerId: 'chief' });
  const parent = {
    client: {}, config: parentConfig(), depth: 0, cwd: dir, workspacePath: dir,
    project: '', projectId: null, sessionId: 'parent-session',
    toolContext: { assistantTasks: store, assistantOwnerId: 'chief' },
    emitSubagentEvent: () => {}, confirm: async () => true, abort: null,
  };
  parent.assistantTaskRun = beginAssistantTask(parent, 'do detached work', {}).run;

  let child = null, releaseChild = null, childStarted = false;
  const gate = new Promise(resolve => { releaseChild = resolve; });
  const runtime = createSubagentRuntime({
    parent, toolNames: index.names(),
    createAgent: options => {
      child = new Agent(options);
      child.send = async () => { childStarted = true; await gate; return 'child done'; };
      return child;
    },
  });
  const started = JSON.parse(await runtime.run({
    subagent_type: 'worker', description: 'detached', prompt: 'list files', background: true,
  }, { callId: 'call-1' }));
  const deadline = Date.now() + 5000;
  while (!childStarted && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(childStarted, 'the child started before its parent turn ended');
  assert.ok(child, 'the runtime created the child agent');
  assert.ok(!child.toolContext.assistantTaskRun, 'detached children do not inherit the parent checkpoint');
  assert.equal(child.config.permissionMode, 'auto', 'a detached child never silently inherits full access');

  // The parent turn ends while the child is still working.
  parent.assistantTaskRun.finish({ reply: 'parent done' });

  const output = await child.runToolCall({
    id: 'tool-1', type: 'function',
    function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo detached-ok' }) },
  });
  assert.doesNotMatch(String(output), /Assistant task is not running/);
  assert.match(String(output), /detached-ok/);

  releaseChild();
  await runtime.control({ action: 'wait', subagent_id: started.subagentId, wait_ms: registry.SUBAGENT_MAX_WAIT_MS });
});
