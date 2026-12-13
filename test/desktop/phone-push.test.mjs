import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PhonePush } from '../../desktop/electron/phone-push.mjs';

const TOKEN = 'ExponentPushToken[fixture-token]';
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-push-'));
  const file = path.join(directory, 'push.json');
  const listeners = new Set();
  const teammates = [{ id: 'chief', name: 'Chief' }, { id: 'research', name: 'Research desk' }];
  const devices = { d1: { id: 'd1', teammateId: 'chief' }, d2: { id: 'd2', teammateId: 'research' } };
  let watching = false, now = 1_000_000, reply = { status: 'ok', id: 'ticket-1' }, receipt = { status: 'ok' };
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (String(url).endsWith('/getReceipts')) return { ok: true, text: async () => JSON.stringify({ data: { 'ticket-1': receipt } }) };
    return { ok: true, text: async () => JSON.stringify({ data: [reply] }) };
  };
  const push = new PhonePush({
    file, engine: { onEvent: listener => { listeners.add(listener); return () => listeners.delete(listener); } },
    teammates: () => teammates, deviceFor: id => devices[id], watching: () => watching,
    computer: 'studio', fetcher, now: () => now,
    owned: options.owned || (() => false), cardGroupMs: options.cardGroupMs ?? 45_000,
  });
  push.attach();
  return {
    push, calls,
    emit: event => { for (const listener of listeners) listener(event); },
    advance: ms => { now += ms; },
    watching: value => { watching = value; },
    reply: value => { reply = value; },
    receipt: value => { receipt = value; },
    close: () => { push.close(); fs.rmSync(directory, { recursive: true, force: true }); },
  };
}

test('push registration validates tokens and scopes and never echoes the token', t => {
  const f = fixture();
  t.after(f.close);
  assert.throws(() => f.push.register('d1', { token: 'nope', scope: 'all' }), /valid push token/);
  assert.throws(() => f.push.register('d1', { token: TOKEN, scope: 'everyone' }), /teammate/);
  assert.deepEqual(f.push.register('d1', { token: TOKEN, scope: 'assigned' }), { registered: true, scope: 'assigned' });
  assert.deepEqual(f.push.status('d1'), { registered: true, scope: 'assigned' });
  assert.equal(JSON.stringify(f.push.summary()).includes('[fixture-token]'), false);
  f.push.removeDevice('d1');
  assert.deepEqual(f.push.status('d1'), { registered: false, scope: null });
});

test('alerts carry only labels and a session id, and duplicate turns are not resent', async t => {
  const f = fixture();
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.emit({ type: 'approval-request', threadId: 'chief', requestId: 'req-1', toolName: 'write_file', detail: 'SECRET ARGS' });
  await settle();
  assert.equal(f.calls.length, 1);
  const body = f.calls[0].body;
  assert.equal(body.title, 'Ankita needs approval');
  assert.match(body.body, /Chief · studio/);
  assert.deepEqual(body.data, { v: 1, kind: 'approval', sessionId: 'chief' });
  assert.equal(JSON.stringify(body).includes('SECRET ARGS'), false);
  f.emit({ type: 'approval-request', threadId: 'chief', requestId: 'req-1' });
  await settle();
  assert.equal(f.calls.length, 1, 'the same approval is not alerted twice');
  f.advance(70000);
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-9' });
  await settle();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].body.title, 'Ankita finished a reply');
});

test('assigned scope, active watching and the interval gate deliveries', async t => {
  const f = fixture();
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'assigned' });
  f.emit({ type: 'turn-end', threadId: 'research', turnId: 'turn-1' });
  await settle();
  assert.equal(f.calls.length, 0, 'assigned scope ignores other teammates');
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-2' });
  await settle();
  assert.equal(f.calls.length, 1);
  f.advance(20000);
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-3' });
  await settle();
  assert.equal(f.calls.length, 2);
  f.advance(1000);
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-4' });
  await settle();
  assert.equal(f.calls.length, 2, 'per-device floor suppresses a burst');
  f.watching(true);
  f.advance(60000);
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-5' });
  await settle();
  assert.equal(f.calls.length, 2, 'an open app is not alerted');
});

test('a token Expo says is unregistered is removed', async t => {
  const f = fixture();
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.reply({ status: 'error', details: { error: 'DeviceNotRegistered' } });
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-1' });
  await settle();
  await settle();
  assert.deepEqual(f.push.status('d1'), { registered: false, scope: null });
});

test('receipts remove a token rejected after the send was accepted', async t => {
  const f = fixture();
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-1' });
  await settle();
  await settle();
  assert.equal(f.push.status('d1').registered, true);
  f.receipt({ status: 'error', details: { error: 'DeviceNotRegistered' } });
  f.advance(900000);
  await f.push.tick();
  assert.deepEqual(f.push.status('d1'), { registered: false, scope: null });
  assert.ok(f.calls.some(item => String(item.url).endsWith('/getReceipts') && item.body.ids.includes('ticket-1')));
});

test('a call rings with a high-priority call payload even while a session is watched', async t => {
  const f = fixture(t);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.watching(true); // A ringing call is not suppressed by an active session view.
  assert.equal(f.push.notifyCall({ callId: 'call-9', threadId: 'chief', caller: 'Chief', message: 'Lunch is ready' }), true);
  const sent = f.calls.at(-1).body;
  assert.equal(sent.data.kind, 'call');
  assert.equal(sent.data.callId, 'call-9');
  assert.equal(sent.data.sessionId, 'chief');
  assert.equal(sent.priority, 'high');
  assert.match(sent.title, /calling/i);
  assert.equal(sent.to, TOKEN);
  assert.equal(sent.channelId, 'ankita-calls');
  f.push.notifyCall({ callId: 'call-10', threadId: 'chief', reason: { id: 'reason-1', reason: 'Build failed on main', urgency: 'urgent' } });
  const reasoned = f.calls.at(-1).body;
  assert.equal(reasoned.channelId, 'ankita-calls-urgent');
  assert.equal(reasoned.data.reasonId, 'reason-1');
  assert.equal(reasoned.data.urgency, 'urgent');
  assert.equal(reasoned.data.reason, 'Build failed on main');
  f.close();
});

test('a rule that owns approvals suppresses the generic approval push', async t => {
  let owned = false;
  const f = fixture({ owned: kind => owned && kind === 'approval' });
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.emit({ type: 'approval-request', threadId: 'chief', requestId: 'req-1', toolName: 'write_file', detail: 'x' });
  await settle();
  assert.equal(f.calls.length, 1);
  owned = true;
  f.emit({ type: 'approval-request', threadId: 'chief', requestId: 'req-2', toolName: 'write_file', detail: 'x' });
  f.emit({ type: 'turn-end', threadId: 'chief', turnId: 'turn-1' });
  await settle();
  assert.equal(f.calls.length, 1, 'an owning rule takes over approval alerts, not turn-end alerts');
});

test('quiet cards are grouped into one silent notification on their own channel', async t => {
  const f = fixture({ cardGroupMs: 5 });
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.push.notifyCards([{ id: 'r1', reason: 'Build failed on main', urgency: 'silent' }]);
  f.push.notifyCards([{ id: 'r2', reason: 'Toni replied', urgency: 'silent' }]);
  assert.equal(f.calls.length, 0, 'cards wait for the group window');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(f.calls.length, 1);
  const sent = f.calls[0].body;
  assert.equal(sent.channelId, 'ankita-cards');
  assert.equal(sent.sound, null);
  assert.equal(sent.data.kind, 'card');
  assert.equal(sent.data.reasonId, 'r1', 'the first card id is the tap contract');
  assert.equal(sent.data.sessionId, '', 'grouped cards do not guess a thread');
  assert.deepEqual(sent.data.cards.map(card => card.id), ['r1', 'r2']);
  assert.match(sent.body, /Build failed on main \+1 more/);
});

test('a single quiet card carries its thread for a cold-start tap', async t => {
  const f = fixture({ cardGroupMs: 5 });
  t.after(f.close);
  f.push.register('d1', { token: TOKEN, scope: 'all' });
  f.push.notifyCards([{ id: 'r9', reason: 'Toni replied', urgency: 'silent', threadId: 'chief' }]);
  await new Promise(resolve => setTimeout(resolve, 40));
  const sent = f.calls[0].body;
  assert.equal(sent.data.reasonId, 'r9');
  assert.equal(sent.data.sessionId, 'chief');
});
