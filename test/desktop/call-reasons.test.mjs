import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CallReasons } from '../../desktop/electron/call-reasons.mjs';

const T0 = Date.parse('2026-12-13T12:00:00Z');

function fixture(t, { presence = 'away', mode = 'auto', quietHours = '', watchCheck = undefined } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-reasons-'));
  let now = T0, seq = 0;
  const events = [], pushes = [], starts = [], approvals = [];
  const calls = {
    state: { id: null, phase: 'idle' },
    viewerState() { return this.state; },
    start(args) { starts.push(args); this.state = { id: `call-${starts.length}`, phase: 'ringing', audio: 'waiting' }; return this.state; },
    async end() { this.state = { id: null, phase: 'idle' }; },
  };
  const engine = {
    config: { quietHours, timeZone: 'UTC', permissionMode: mode },
    onEvent: () => () => {},
    respondApproval: (id, allow) => { approvals.push([id, allow]); return true; },
  };
  const push = { notifyCards: cards => pushes.push(cards) };
  const reasonPresence = { state: presence };
  const service = new CallReasons({
    engine, calls: () => calls, push: () => push, presence: reasonPresence, configDir: dir,
    emit: event => events.push(event), now: () => now, ids: () => `reason-${++seq}`, tickMs: 1_000_000, watchCheck,
  });
  t.after(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { service, engine, calls, events, pushes, starts, approvals, reasonPresence, advance: ms => { now += ms; } };
}

const jobRule = patch => ({
  id: 'rule-1', name: 'Job watch', trigger: { kind: 'job-failed', routineId: 'job-a' },
  urgency: 'normal', cooldownMinutes: 30, reasonTemplate: '', ...patch,
});

test('a job failure rings once, dedupes the run, and stays inside the rule cooldown', async t => {
  const { service, events, starts, calls, advance } = fixture(t);
  service.saveRule(jobRule());
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', text: 'boom', threadId: 'chief' });
  assert.equal(starts.length, 1);
  assert.equal(starts[0].message, 'Job failed: job-a');
  assert.equal(starts[0].reason.urgency, 'normal');
  assert.equal(starts[0].ringTtlMs, 45_000);
  assert.ok(events.some(event => event.type === 'call-reason' && event.reason.delivery === 'ring'));

  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', text: 'boom', threadId: 'chief' });
  assert.equal(starts.length, 1, 'the same run never rings twice');
  await calls.end();
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-2', status: 'timeout', threadId: 'chief' });
  assert.equal(starts.length, 1, 'the per-rule cooldown holds a second failure');
  advance(31 * 60_000);
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-3', status: 'timeout', threadId: 'chief' });
  assert.equal(starts.length, 2, 'after the cooldown a new failure may ring again');
});

test('at the laptop a normal reason is a card; a silent reason away becomes a quiet push', async t => {
  const present = fixture(t, { presence: 'present' });
  present.service.saveRule(jobRule({ urgency: 'normal' }));
  present.service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  assert.equal(present.starts.length, 0, 'the phone never rings at the laptop');
  assert.equal(present.pushes.length, 0);
  assert.ok(present.events.some(event => event.reason?.delivery === 'card'));

  const away = fixture(t, { presence: 'away' });
  away.service.saveRule(jobRule({ urgency: 'silent' }));
  away.service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  assert.equal(away.starts.length, 0);
  assert.equal(away.pushes.length, 1);
  assert.equal(away.pushes[0][0].urgency, 'silent');
});

test('quiet hours hold a normal reason, record its key, and release it at morning', async t => {
  const { service, starts, advance, calls } = fixture(t, { quietHours: '22:00-07:00' });
  advance(11 * 60 * 60_000); // 23:00
  service.saveRule(jobRule());
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  assert.equal(starts.length, 0);
  assert.equal(service.stateView().held, 1);
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  assert.equal(service.stateView().held, 1, 'the held trigger is not appended twice');
  await calls.end();
  advance(8.5 * 60 * 60_000); // 07:30 next day
  await service.tick();
  assert.equal(starts.length, 1, 'the held reason rings once quiet hours end');
});

test('three normal rings cap the day; the fourth becomes a card', async t => {
  const { service, starts, calls, events } = fixture(t);
  for (const [index, routine] of ['job-a', 'job-b', 'job-c', 'job-d'].entries()) {
    service.saveRule(jobRule({ id: `rule-${index}`, trigger: { kind: 'job-failed', routineId: routine } }));
    service.handle({ type: 'routine-failed', routineId: routine, runId: `run-${index}`, status: 'timeout', threadId: 'chief' });
    if (index < 3) await calls.end();
  }
  assert.equal(starts.length, 3, 'the daily cap allows three normal rings');
  assert.equal(service.stateView().spent.normal, 3);
  assert.ok(events.some(event => event.reason?.delivery === 'card'), 'the capped reason is still a card');
});

test('approving from the phone answers the engine approval and ends the ring', async t => {
  const { service, approvals, calls, starts } = fixture(t);
  service.saveRule(jobRule({ id: 'rule-approval', trigger: { kind: 'approval' }, urgency: 'urgent', userConfirmedUrgent: true, allowedAtNight: true }));
  service.handle({ type: 'approval-request', requestId: 'req-1', threadId: 'chief', toolName: 'send_email', detail: 'Send it?' });
  assert.equal(starts.length, 1);
  const reason = service.list()[0];
  assert.deepEqual(reason.actions, ['approve', 'decline', 'snooze', 'text']);
  const result = await service.act(reason.id, 'approve');
  assert.equal(result.status, 'resolved');
  assert.deepEqual(approvals, [['req-1', true]]);
  assert.equal(calls.state.phase, 'idle', 'acting without answering ends the ring');
  assert.equal(service.list().length, 0);
  assert.equal((await service.act(reason.id, 'approve')).status, 'conflict', 'a resolved reason cannot be answered twice');
});

test('never call for this again disables the rule and clears its reasons', async t => {
  const { service, starts } = fixture(t, { presence: 'present' });
  service.saveRule(jobRule());
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  const reason = service.list()[0];
  await service.act(reason.id, 'mute-rule');
  assert.equal(service.listRules()[0].enabled, false);
  service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-9', status: 'timeout', threadId: 'chief' });
  assert.equal(starts.length, 0, 'a muted rule never rings again');
});

test('ask mode turns a model rule into a proposal that must be accepted', async t => {
  const { service } = fixture(t, { mode: 'ask' });
  service.saveRule(jobRule({ id: 'rule-model', trigger: { kind: 'job-failed', routineId: 'job-a' } }), { by: 'model' });
  assert.equal(service.listRules().length, 0);
  assert.equal(service.listProposals().length, 1);
  const proposal = service.listProposals()[0];
  assert.equal((await service.act(proposal.id, 'accept-rule')).status, 'resolved');
  assert.equal(service.listRules().length, 1);
  assert.equal(service.listRules()[0].enabled, true);
});

test('a model urgent rule is downgraded until the user confirms urgency', async t => {
  const { service } = fixture(t, { mode: 'auto' });
  service.saveRule(jobRule({ id: 'rule-urgent', urgency: 'urgent', userConfirmedUrgent: false }), { by: 'model' });
  assert.equal(service.listProposals().length, 1, 'urgent still waits for a user gesture');
  assert.equal(service.listProposals()[0].urgency, 'normal');
});

test('a schedule rule fires on its cron once per local day', async t => {
  const { service, starts, advance } = fixture(t);
  service.saveRule({ id: 'rule-maths', name: 'Maths revision', trigger: { kind: 'schedule', cron: '0 19 * * *' }, urgency: 'normal', reasonTemplate: 'Maths revision — Day 4' });
  advance(6 * 60 * 60_000); // 18:00
  await service.tick();
  assert.equal(starts.length, 0);
  advance(60 * 60_000 + 60_000); // 19:01
  await service.tick();
  assert.equal(starts.length, 1, 'the accountability call rang');
  assert.equal(starts[0].message, 'Maths revision — Day 4');
});

test('a watch rule alerts once per real change and never on the first read', async t => {
  let digest = 'a', reads = 0;
  const { service, starts, advance } = fixture(t, { watchCheck: async () => { reads += 1; return { value: `v-${digest}`, digest }; } });
  service.saveRule({ id: 'rule-watch', name: 'CI status', trigger: { kind: 'watch-change', url: 'https://ci.example/status', everyMinutes: 5 }, urgency: 'normal', reasonTemplate: '{name} changed' });
  await service.tick();
  assert.equal(reads, 1); assert.equal(starts.length, 0, 'the first read is a baseline, not an alert');
  digest = 'b';
  advance(6 * 60_000);
  await service.tick();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].message, 'CI status changed');
  digest = 'c';
  advance(6 * 60_000);
  await service.tick();
  assert.equal(starts.length, 1, 'the per-rule cooldown still holds');
});

test('a connected reason call leaves one honest summary line in memory', async t => {
  let saved = null;
  const f = fixture(t);
  f.engine.assistant = () => ({ memorySave: payload => { saved = payload; } });
  f.service.saveRule(jobRule());
  f.service.handle({ type: 'routine-failed', routineId: 'job-a', runId: 'run-1', status: 'timeout', threadId: 'chief' });
  const reason = f.service.list()[0];
  f.service.onCallEvent({ type: 'call-state', call: { id: 'call-1', phase: 'ringing', reason: { id: reason.id } } });
  f.advance(60_000);
  f.service.onCallEvent({ type: 'call-state', call: { id: 'call-1', phase: 'active' } });
  await f.service.act(reason.id, 'approve');
  f.advance(90_000);
  f.service.onCallEvent({ type: 'call-state', call: { id: null, phase: 'idle' }, endedReason: 'ended' });
  assert.ok(saved);
  assert.equal(saved.kind, 'fact');
  assert.match(saved.text, /Reason call about "Job failed: job-a"/);
  assert.match(saved.text, /spoke 1m 30s/);
  assert.match(saved.text, /Outcome: approved/);
});
