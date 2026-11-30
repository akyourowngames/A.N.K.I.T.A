import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from '../../desktop/renderer/src/state/store.ts';

const base = () => ({ ...initialState, selectedId: 'chief', threads: { chief: [] }, running: {} });
const event = value => ({ type: 'event', event: value });

test('a completed task adds one quiet card and its turn adds no user bubble', () => {
  let next = reducer(base(), event({ type: 'task-end', taskId: 'task-1', kind: 'command', threadId: 'chief', label: 'build', status: 'completed', startedAt: 1, endedAt: 2, exit: 0 }));
  assert.equal(next.threads.chief.length, 1);
  assert.equal(next.threads.chief[0].content, '');
  assert.equal(next.threads.chief[0].automatic, true);
  assert.equal(next.threads.chief[0].taskId, 'task-1');
  next = reducer(next, event({ type: 'turn-start', threadId: 'chief', turnId: 't1', model: 'm', text: '[Automatic task completion - not a user message]', source: 'task', taskId: 'task-1' }));
  assert.equal(next.threads.chief.length, 1, 'the automatic turn reuses the card, never a bubble');
  assert.equal(next.runningSource.chief, 'task');
  assert.equal(next.running.chief, true);
});

test('a stopped task does not add a completion card', () => {
  const next = reducer(base(), event({ type: 'task-end', taskId: 'task-2', kind: 'command', threadId: 'chief', label: 'build', status: 'cancelled', startedAt: 1, endedAt: 2 }));
  assert.equal(next.threads.chief.length, 0);
});

test('loading stored tasks hydrates the task map', () => {
  const next = reducer(base(), { type: 'tasks-loaded', tasks: [{ taskId: 'a', kind: 'command', threadId: 'chief', label: 'build', status: 'completed', startedAt: 1, endedAt: 2 }] });
  assert.equal(next.tasks.a.status, 'completed');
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
