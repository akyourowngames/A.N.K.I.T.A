import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from '../../desktop/renderer/src/state/store.ts';

const base = () => ({ ...initialState, selectedId: 'chief', threads: { chief: [] }, running: {} });
const event = value => ({ type: 'event', event: value });

test('an automatic task turn enters the transcript so it can render as a card', () => {
  const text = '[Automatic task completion - not a user message]';
  const next = reducer(base(), event({ type: 'turn-start', threadId: 'chief', turnId: 't1', model: 'm', text, source: 'task' }));
  assert.equal(next.threads.chief.length, 1);
  assert.equal(next.threads.chief[0].content, text);
  assert.equal(next.running.chief, true);
});

test('a normal user turn still adds its bubble', () => {
  const next = reducer(base(), event({ type: 'turn-start', threadId: 'chief', turnId: 't2', model: 'm', text: 'hello' }));
  assert.equal(next.threads.chief.length, 1);
  assert.equal(next.threads.chief[0].content, 'hello');
});

test('task events fold by id and completion updates the record', () => {
  let next = reducer(base(), event({ type: 'task-started', taskId: 'a', kind: 'command', threadId: 'chief', label: 'build', status: 'running', startedAt: 1, endedAt: null }));
  assert.equal(next.tasks.a.status, 'running');
  next = reducer(next, event({ type: 'task-end', taskId: 'a', kind: 'command', threadId: 'chief', label: 'build', status: 'completed', startedAt: 1, endedAt: 2, exit: 0 }));
  assert.equal(next.tasks.a.status, 'completed');
  assert.equal(next.tasks.a.exit, 0);
  next = reducer(next, event({ type: 'task-capped', threadId: 'chief', taskId: 'a' }));
  assert.equal(next.tasks.a.capped, true);
  assert.equal(next.tasks.a.status, 'completed', 'the existing record is preserved');
});

test('turn-end keeps a detached sub-agent approval visible', () => {
  const state = { ...base(), approvals: [{ requestId: 'r1', threadId: 'chief', toolName: 'write_file', detail: 'edit', subagentId: 'child-1' }] };
  const next = reducer(state, event({ type: 'turn-end', threadId: 'chief', turnId: 't1' }));
  assert.equal(next.approvals.length, 1);
});
