import test from 'node:test';
import assert from 'node:assert/strict';
import { callPolicy, policyState } from '../../src/automation/call-policy.mjs';
import { CALL_REASON_LIMITS } from '../../desktop/shared/call-reason.mjs';

const NOW = new Date('2026-12-13T12:00:00Z');
const rule = patch => ({ id: 'rule-1', enabled: true, cooldownMinutes: 30, allowedAtNight: false, history: { lastAt: null }, ...patch });
const state = patch => ({ version: 1, day: '2026-12-13', spent: { normal: 0, urgent: 0 }, keys: [], held: [], lastCardAt: 0, ...patch });
const decide = (overrides = {}) => callPolicy({ rule: rule(), urgency: 'normal', key: 'k1', state: state(), now: NOW, timeZone: 'UTC', presence: 'away', ...overrides });
const at = (offsetMs, base = NOW) => new Date(base.getTime() + offsetMs);

test('disabled rules, duplicate fingerprints and per-rule cooldowns are dropped silently', () => {
  assert.equal(decide({ rule: rule({ enabled: false }) }).reason, 'rule-disabled');
  const duplicate = state({ keys: [{ k: 'k1', at: '2026-12-13T11:00:00.000Z' }] });
  assert.equal(decide({ state: duplicate }).reason, 'duplicate');
  assert.equal(decide({ state: state({ keys: [{ k: 'k1', at: '2026-12-12T11:00:00.000Z' }] }) }).action, 'ring', 'older than 12 h is eligible again');
  const cooling = rule({ history: { lastAt: '2026-12-13T11:45:00.000Z' } });
  assert.equal(decide({ rule: cooling, key: 'k2' }).reason, 'cooldown');
  assert.equal(decide({ rule: cooling, key: 'k2', now: at(16 * 60_000) }).action, 'ring', 'cooldown expired');
});

test('quiet hours hold normal cards, never press urgent at night without permission, and never hold urgent stale', () => {
  const night = { now: new Date('2026-12-13T23:00:00Z'), timeZone: 'UTC', quietHours: '22:00-07:00' };
  const held = decide({ ...night });
  assert.equal(held.action, 'hold'); assert.equal(held.reason, 'quiet-hours');
  assert.deepEqual(held.state.held[0], { id: 'k1', ruleId: 'rule-1', reason: '', urgency: 'normal', at: '2026-12-13T23:00:00.000Z' });
  const quietUrgent = decide({ ...night, urgency: 'urgent' });
  assert.equal(quietUrgent.action, 'card'); assert.equal(quietUrgent.reason, 'night-silent');
  const allowed = decide({ ...night, urgency: 'urgent', rule: rule({ allowedAtNight: true }) });
  assert.equal(allowed.action, 'ring'); assert.equal(allowed.state.spent.urgent, 1);
  const capped = decide({ ...night, urgency: 'urgent', rule: rule({ allowedAtNight: true }), state: state({ spent: { normal: 0, urgent: 3 } }) });
  assert.equal(capped.action, 'card'); assert.equal(capped.reason, 'cap-urgent');
});

test('at the laptop the phone never rings for silent or normal reasons, urgent still can', () => {
  assert.equal(decide({ presence: 'present' }).action, 'card');
  assert.equal(decide({ presence: 'present' }).reason, 'desk-card');
  assert.equal(decide({ presence: 'present', urgency: 'silent' }).reason, 'desk-card');
  assert.equal(decide({ presence: 'present', urgency: 'urgent' }).action, 'ring');
  assert.equal(decide({ presence: 'present', urgency: 'urgent', state: state({ spent: { normal: 0, urgent: 3 } }) }).reason, 'cap-urgent');
});

test('away silent reasons become cards, normal reasons ring until the daily cap', () => {
  assert.equal(decide({ urgency: 'silent', presence: 'away' }).reason, 'away-card');
  const first = decide();
  assert.equal(first.action, 'ring'); assert.equal(first.state.spent.normal, 1);
  assert.deepEqual(first.state.keys[0].k, 'k1');
  assert.equal(decide({ state: state({ spent: { normal: 3, urgent: 0 } }) }).reason, 'cap');
  assert.equal(decide({ state: state({ spent: { normal: 3, urgent: 0 } }) }).action, 'card');
});

test('cards do not spend the ringing budget and only ringing records the fingerprint', () => {
  const present = decide({ presence: 'present' });
  assert.equal(present.state.spent.normal, 0);
  assert.equal(present.state.keys[0].k, 'k1', 'a displayed card still dedupes the next trigger');
  const silent = decide({ urgency: 'silent', presence: 'away' });
  assert.equal(silent.state.spent.normal, 0);
  assert.equal(silent.state.lastCardAt, NOW.getTime());
});

test('a new local day restores both budgets', () => {
  const rollover = decide({ now: new Date('2026-12-14T00:30:00Z'), state: state({ day: '2026-12-13', spent: { normal: 3, urgent: 3 } }) });
  assert.equal(rollover.action, 'ring');
  assert.deepEqual(rollover.state.spent, { normal: 1, urgent: 0 });
  assert.equal(rollover.state.day, '2026-12-14');
});

test('policy state is normalized and bounded', () => {
  const normalized = policyState({ day: '2026-12-13', spent: { normal: -2, urgent: 'x' }, keys: [{ k: 'ok', at: '2026-12-13T10:00:00Z' }, { k: 1 }, null], held: new Array(40).fill({ id: 'h', ruleId: null, reason: '', urgency: 'silent', at: '2026-12-13T10:00:00Z' }) });
  assert.deepEqual(normalized.spent, { normal: 0, urgent: 0 });
  assert.deepEqual(normalized.keys.map(entry => entry.k), ['ok']);
  assert.equal(normalized.held.length, CALL_REASON_LIMITS.HELD_MAX);
  assert.deepEqual(policyState(null), { version: 1, day: '', spent: { normal: 0, urgent: 0 }, keys: [], held: [], lastCardAt: 0 });
});
