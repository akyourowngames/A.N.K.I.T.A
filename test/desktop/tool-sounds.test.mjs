import test from 'node:test';
import assert from 'node:assert/strict';
import { cueForTool, handleEngineSound } from '../../desktop/renderer/src/lib/tool-sounds.ts';

test('reading turns a page, writing saves a file, everything else ticks softly', () => {
  for (const read of ['read_file', 'list_dir', 'glob', 'search_files', 'web_search', 'web_fetch', 'github_notifications']) {
    assert.equal(cueForTool(read), 'page', read);
  }
  for (const write of ['write_file', 'edit_file', 'edit_lines', 'apply_patch', 'create_dir', 'move_file', 'delete_file']) {
    assert.equal(cueForTool(write), 'save', write);
  }
  for (const other of ['run_command', 'browser', 'phone', 'skill', 'mcp__composio__GMAIL_SEND_EMAIL']) {
    assert.equal(cueForTool(other), 'work', other);
  }
});

test('the event bridge never throws, including outside a browser window', () => {
  const tools = ['read_file', 'write_file', 'browser'];
  for (const name of tools) {
    assert.doesNotThrow(() => handleEngineSound({ type: 'tool-call', threadId: 't', callId: `c-${name}`, name, args: {} }, 1_000));
    assert.doesNotThrow(() => handleEngineSound({ type: 'tool-result', threadId: 't', callId: `c-${name}`, text: 'ok', isError: name === 'write_file' }, 1_050));
  }
  assert.doesNotThrow(() => handleEngineSound({ type: 'assistant-delta', threadId: 't', messageId: 'm', text: 'hi' }, 2_000));
  assert.doesNotThrow(() => handleEngineSound({ type: 'status', phase: 'ready' }, 3_000));
});
