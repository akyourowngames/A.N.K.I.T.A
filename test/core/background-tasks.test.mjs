import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine, threadMessages } from '../../desktop/electron/engine.mjs';
import { BackgroundTasks } from '../../desktop/electron/background-tasks.mjs';
import { TASK_COMPLETION_LABEL, TASK_CONTINUATION_MAX } from '../../desktop/shared/background-task.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-background-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  const sent = [];
  engine.taskResumeDelayMs = 0;
  engine.send = async (id, text, attachments, options = {}) => {
    sent.push({ id, text, options });
    return { turnId: `turn-${sent.length}` };
  };
  return { dir, engine, sent };
}

const waitTick = () => new Promise(resolve => setImmediate(resolve));

test('an idle completion starts exactly one continuation turn and is idempotent', async t => {
  const { engine, sent } = fixture(t);
  const task = engine.backgroundTasks.finish(engine.backgroundTasks.start({
    taskId: 'job-1', kind: 'command', threadId: 'chief', jobId: '1', label: 'npm test', status: 'running',
  }).taskId, { status: 'completed', exit: 0, tail: '47 passed' });
  assert.equal(await engine.deliverTask(task), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.source, 'task');
  assert.match(sent[0].text, new RegExp(TASK_COMPLETION_LABEL.replace(/[[\]]/g, '\\$&')));
  assert.match(sent[0].text, /47 passed/);
  assert.equal(await engine.deliverTask(task), true, 'a delivered task is never re-sent');
  assert.equal(sent.length, 1);
});

test('a completion waits for a live turn and is released exactly once on flush', async t => {
  const { engine, sent } = fixture(t);
  engine.turns.set('chief', new Promise(() => {}));
  const task = engine.backgroundTasks.finish(engine.backgroundTasks.start({
    taskId: 'job-2', kind: 'command', threadId: 'chief', jobId: '2', label: 'build', status: 'running',
  }).taskId, { status: 'completed', exit: 0, tail: 'done' });
  assert.equal(await engine.deliverTask(task), false);
  assert.equal(sent.length, 0);
  assert.equal(engine.taskDeliveries.size, 1);
  engine.turns.delete('chief');
  await engine.flushTaskDeliveries('chief');
  assert.equal(sent.length, 1);
  assert.equal(engine.taskDeliveries.size, 0);
});

test('a completed subagent becomes a typed task and wakes the thread once', async t => {
  const { engine, sent } = fixture(t);
  engine.onBackgroundSubagentEvent('chief', { type: 'subagent-start', background: true, subagentId: 'child-1', subagentType: 'worker', description: 'Apply fix' });
  assert.equal(engine.backgroundTasks.list('chief').length, 1);
  engine.onBackgroundSubagentEvent('chief', { type: 'subagent-end', background: true, subagentId: 'child-1', status: 'completed', summary: 'All tests pass', transcript: 'sessions/subagent-child-1.json' });
  await waitTick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /All tests pass/);
  assert.equal(engine.backgroundTasks.get('child-1').status, 'completed');
});

test('a result the parent consumed inside its turn does not wake it again', async t => {
  const { engine, sent } = fixture(t);
  engine.agents.set('chief', { _subagents: { wasDelivered: id => id === 'child-2' } });
  const task = engine.backgroundTasks.finish(engine.backgroundTasks.start({
    taskId: 'child-2', kind: 'subagent', threadId: 'chief', label: 'Review', status: 'running',
  }).taskId, { status: 'completed', tail: 'looks good' });
  assert.equal(await engine.deliverTask(task), true);
  assert.equal(sent.length, 0);
});

test('a finished detached command becomes a typed task and wakes the thread once', async t => {
  const { engine, sent } = fixture(t);
  engine.onJobEvent('chief', { event: 'started', background: true, id: '7', command: 'npm run build', state: 'running' });
  assert.equal(engine.backgroundTasks.list('chief').length, 1);
  engine.onJobEvent('chief', { event: 'finished', background: true, id: '7', state: 'done', exit_code: 0, tail: 'built in 3s' });
  await waitTick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /built in 3s/);
  assert.equal(engine.backgroundTasks.get('chief:job:7').status, 'completed');
  engine.onJobEvent('chief', { event: 'started', background: false, id: '8', command: 'pwd', state: 'running' });
  assert.equal(engine.backgroundTasks.list('chief').length, 1, 'foreground jobs are not tasks');
});

test('a completion resumes through the real send path with the task source', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-task-send-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  engine.client = {};
  engine.taskResumeDelayMs = 0;
  const prompts = [];
  const agent = {
    model: 'm', messages: [], config: {}, state: { todos: [] }, contextWindow: 32768,
    async send(text, callbacks) { prompts.push(text); callbacks.onMessageStart?.(); callbacks.onDelta?.('continued'); callbacks.onMessageEnd?.(); return 'continued'; },
    refreshPrompt() {}, trimHistory() {},
  };
  engine.agents.set('chief', agent);
  const events = [];
  engine.eventListeners.add(event => events.push(event));
  const task = engine.backgroundTasks.finish(engine.backgroundTasks.start({
    taskId: 'job-real', kind: 'command', threadId: 'chief', jobId: '1', label: 'npm test', status: 'running',
  }).taskId, { status: 'completed', exit: 0, tail: 'ok' });
  assert.equal(await engine.deliverTask(task), true);
  await waitTick();
  const starts = events.filter(event => event.type === 'turn-start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].source, 'task');
  assert.match(prompts[0], /Automatic task completion/);
  assert.match(prompts[0], /npm test/);
});

test('the continuation cap stops runaway wakes until the user speaks again', async t => {
  const { engine, sent } = fixture(t);
  const task = () => engine.backgroundTasks.finish(engine.backgroundTasks.start({
    taskId: `job-${Math.random()}`, kind: 'command', threadId: 'chief', jobId: 'x', label: 'loop', status: 'running',
  }).taskId, { status: 'completed', tail: 'ok' });
  for (let index = 0; index < TASK_CONTINUATION_MAX; index++) assert.equal(await engine.deliverTask(task()), true);
  assert.equal(await engine.deliverTask(task()), false);
  assert.equal(sent.length, TASK_CONTINUATION_MAX);
  engine.taskContinuations.delete('chief');
  assert.equal(await engine.deliverTask(task()), true);
});

test('background approvals survive the parent turn while foreground ones are denied', async t => {
  const { engine } = fixture(t);
  engine.backgroundTasks.start({ taskId: 'child-3', kind: 'subagent', threadId: 'chief', label: 'Worker', status: 'running' });
  let backgroundStillPending = false, foregroundResolved = null;
  const background = engine.approvals.request('chief', 'write_file', 'Edit a file', { subagentId: 'child-3', background: true });
  background.then(answer => { backgroundStillPending = answer; });
  const foreground = engine.approvals.request('chief', 'write_file', 'Edit a file', { subagentId: 'child-foreground' });
  foreground.then(answer => { foregroundResolved = answer; });
  engine.approvals.cancelThread('chief', entry => engine.backgroundTasks.ownsApproval(entry));
  await waitTick();
  assert.equal(engine.approvals.pending.size, 1, 'only the detached child approval remains');
  assert.equal(foregroundResolved, false);
  assert.equal(backgroundStillPending, false);
  engine.approvals.respond([...engine.approvals.pending.keys()][0], 'yes');
  await waitTick();
  assert.equal(backgroundStillPending, true);
});

test('deleting a teammate stops its detached owners and tasks', async t => {
  const { engine } = fixture(t);
  let cancelled = false;
  engine.agents.set('chief', { cancelAllSubagents: async () => { cancelled = true; }, state: { jobs: new Map() } });
  engine.backgroundTasks.start({ taskId: 'child-9', kind: 'subagent', threadId: 'chief', label: 'Worker', status: 'running' });
  await engine.deleteTeammate('chief');
  assert.equal(cancelled, true);
  assert.equal(engine.backgroundTasks.get('child-9').status, 'cancelled');
});

test('persisted running tasks are marked interrupted on the next start', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-task-boot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'background-tasks.json');
  new BackgroundTasks({ file }).start({ taskId: 'stale', kind: 'command', threadId: 'chief', label: 'old', status: 'running' });
  const reloaded = new BackgroundTasks({ file });
  assert.equal(reloaded.get('stale').status, 'interrupted');
  assert.equal(reloaded.runningFor('chief').length, 0);
});

test('task records migrate from the legacy array and keep new fields', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-task-v1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'background-tasks.json');
  fs.writeFileSync(file, JSON.stringify([{ taskId: 'legacy', kind: 'command', threadId: 'chief', label: 'old', status: 'running', startedAt: 1 }]));
  const service = new BackgroundTasks({ file });
  const record = service.get('legacy');
  assert.equal(record.status, 'interrupted');
  assert.equal(record.prompt, '');
  assert.equal(record.error, null);
  service.start({ taskId: 'fresh', kind: 'command', threadId: 'chief', label: 'new' });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2);
});

test('automatic notices are stripped from the reloaded transcript', () => {
  const rows = threadMessages([
    { role: 'user', content: '[Automatic task completion - not a user message]\n{"kind":"command"}\npolicy', automatic: true, taskId: 'task-1' },
    { role: 'assistant', content: 'Done.' },
  ]);
  assert.equal(rows[0].content, '');
  assert.equal(rows[0].automatic, true);
  assert.equal(rows[0].taskId, 'task-1');
  assert.equal(rows[1].content, 'Done.');
});
