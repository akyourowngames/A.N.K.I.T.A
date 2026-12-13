import test from 'node:test';
import assert from 'node:assert/strict';
import { PhoneCalls } from '../../desktop/electron/phone-calls.mjs';
import { parseDevices } from '../../src/channels/voice.mjs';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const B64 = JPEG.toString('base64');

function fixture(t, overrides = {}) {
  const events = [], pushes = [], started = [];
  let now = 1_000;
  const call = new PhoneCalls({
    engine: { listTeammates: () => [{ id: 'chief', name: 'Chief' }] },
    capture: {
      start: async args => { started.push(args); },
      stop: async () => {},
      latest: async () => JPEG,
      close: async () => {},
    },
    push: { notifyCall: payload => { pushes.push(payload); return true; } },
    hasPhone: () => true,
    emit: event => events.push(event),
    now: () => now,
    ids: () => 'call-1',
    ringTtlMs: 50,
    activeMaxMs: 60_000,
    ...overrides,
  });
  t.after(() => call.close());
  return { call, events, pushes, started, advance: ms => { now += ms; } };
}

test('a call rings, pushes, answers, streams a frame and ends cleanly', async t => {
  const { call, events, pushes, started } = fixture(t);
  const ringing = call.start({ threadId: 'chief', message: 'Dinner is ready' });
  assert.equal(ringing.phase, 'ringing');
  assert.equal(ringing.message, 'Dinner is ready');
  assert.deepEqual(pushes[0], { callId: 'call-1', threadId: 'chief', caller: 'Chief', message: 'Dinner is ready', reason: null });
  await assert.rejects(call.frame(null), error => error.status === 409, 'no frames before the call is answered');

  const active = await call.accept(null);
  assert.equal(active.phase, 'active');
  assert.deepEqual(started, [{ source: 'camera' }]);
  const frame = await call.frame(null);
  assert.match(frame.jpeg, /^data:image\/jpeg;base64,/);
  assert.equal(Buffer.from(frame.jpeg.split(',')[1], 'base64').length, JPEG.length);

  const seen = call.receivePhoneFrame({ id: 'phone-1' }, B64);
  assert.ok(seen.at > 0);
  assert.equal(events.at(-1).phoneFrame.startsWith('data:image/jpeg;base64,'), true, 'the desktop overlay receives the phone snapshot');
  assert.throws(() => call.receivePhoneFrame({ id: 'phone-1' }, B64), /too quickly/, 'uploads are bounded');
  await call.end('done');
  assert.equal(call.viewerState().phase, 'idle');
  assert.equal(events.at(-1).endedReason, 'done');
});

test('one call at a time, unpaired phones refused, source switches and expiry work', async t => {
  const { call, started } = fixture(t);
  assert.throws(() => call.start({ threadId: 'missing' }), /existing conversation/);
  call.start({ threadId: 'chief' });
  assert.throws(() => call.start({ threadId: 'chief' }), /already in progress/);
  await call.accept(null);
  await call.setSource(null, 'screen');
  assert.deepEqual(started.at(-1), { source: 'screen' });
  assert.throws(() => call.receivePhoneFrame({ id: 'phone-1' }, 'not a frame'), /valid camera frame/);
  await call.decline(null);
  assert.equal(call.viewerState().phase, 'idle');

  const unpaired = fixture(t, { hasPhone: () => false });
  assert.throws(() => unpaired.call.start({ threadId: 'chief' }), /Pair a phone/);
});

test('a ringing call expires on its own and a foreign phone cannot read its frames', async t => {
  const { call, events } = fixture(t);
  call.start({ threadId: 'chief' });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(call.viewerState().phase, 'idle');
  assert.equal(events.at(-1).endedReason, 'no-answer');

  const second = fixture(t);
  await second.call.accept(null).catch(() => {});
  second.call.start({ threadId: 'chief' });
  await second.call.accept({ id: 'phone-1' });
  assert.throws(() => second.call.receivePhoneFrame({ id: 'phone-2' }, B64), /another phone/, 'only the answering phone drives the call');
});

test('a reason call carries its card, its window target and a per-call ring window', async t => {
  const { call } = fixture(t);
  const ringing = call.start({ threadId: 'chief', reason: { id: 'reason-1', reason: 'Build failed on main', urgency: 'urgent' }, ringTtlMs: 400 });
  assert.equal(ringing.reason.reason, 'Build failed on main');
  assert.equal(ringing.reason.urgency, 'urgent');
  await call.accept({ id: 'phone-1' });
  await call.setSource(null, 'screen');
  assert.equal(call.viewerState().target, '');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(call.viewerState().phase, 'active', 'the per-call ring window outlives the fixture default');
  await call.end('done');
});

test('device enumeration keeps cameras apart from microphones', () => {
  const stderr = '[dshow @ 1] "Microphone (USB)" (audio)\n[dshow @ 1] "HD Webcam" (video)\n  Alternative name "@device_cm_1"\n[dshow @ 1] "Second Display" (video)\n';
  assert.deepEqual(parseDevices(stderr, 'video'), [{ name: 'HD Webcam', alt: '@device_cm_1' }, { name: 'Second Display', alt: '' }]);
  assert.deepEqual(parseDevices(stderr, 'audio'), [{ name: 'Microphone (USB)', alt: '' }]);
});

test('a phone offer starts audio once, answers queue for polling, and bad signals are refused', async t => {
  let created = 0, audio = null, onState = null;
  const { call } = fixture(t, {
    createAudio: ({ sendSignal, onState: pushState }) => {
      created += 1;
      onState = pushState;
      audio = { sendSignal, close: async () => { audio.closed = true; }, signal: async (kind, payload) => ({ answered: kind === 'offer', kind, sdpSeen: payload.sdp }) };
      return audio;
    },
  });
  call.start({ threadId: 'chief' });
  await call.accept({ id: 'phone-1' });
  assert.equal(call.viewerState().audio, 'waiting');
  const result = await call.signal({ id: 'phone-1' }, { kind: 'offer', payload: { sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\n' } });
  assert.equal(created, 1);
  assert.equal(result.answered, true);
  audio.sendSignal('answer', { sdp: 'v=0 answer' });
  audio.sendSignal('ice', { candidate: { candidate: 'abc' } });
  audio.level = 512; audio.gate = 300;
  const polled = call.pollSignals({ id: 'phone-1' }, 0);
  assert.deepEqual(polled.signals.map(item => item.kind), ['answer', 'ice']);
  assert.equal(polled.cursor, 2);
  assert.deepEqual(polled.audio, { state: 'waiting', level: 512, gate: 300 }, 'the poll carries the live mic meter');
  assert.equal(call.pollSignals({ id: 'phone-1' }, 2).signals.length, 0);
  onState('error: Add your Sarvam key in Voice settings for call audio.');
  assert.equal(call.viewerState().audio, 'error: Add your Sarvam key in Voice settings for call audio.', 'whole error lines reach the phone');
  await assert.rejects(call.signal({ id: 'phone-1' }, { kind: 'renegotiate', payload: {} }), /Unsupported call signal/);
  await call.end('done');
  assert.equal(audio.closed, true, 'audio closes with the call');
});

test('live viewers receive pushed frames once capture is watched, and close when the call ends', async t => {
  const listeners = new Set(), watchers = [];
  const push = jpeg => { for (const fn of listeners) fn(jpeg); };
  const { call } = fixture(t, {
    capture: {
      start: async () => {}, stop: async () => {}, latest: async () => JPEG, close: async () => {},
      onFrame: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      watch: async on => { watchers.push(on); },
    },
  });
  await assert.rejects(async () => call.openStream({ id: 'phone-1' }, () => {}), error => error.status === 404, 'no stream before an active call');
  call.start({ threadId: 'chief' });
  await call.accept({ id: 'phone-1' });

  const preview = await call.preview();
  assert.match(preview, /^data:image\/jpeg;base64,/);

  const frames = [], closed = [];
  const first = call.openStream({ id: 'phone-1' }, jpeg => frames.push(jpeg));
  assert.ok(first, 'an active call opens a stream');
  const second = call.openStream({ id: 'phone-1' }, jpeg => frames.push(jpeg), () => closed.push(true));
  assert.deepEqual(watchers, [true], 'capture push turns on once for all viewers');
  push('AAA');
  assert.deepEqual(frames, ['AAA', 'AAA']);

  first.close();
  push('BBB');
  assert.deepEqual(frames, ['AAA', 'AAA', 'BBB'], 'one viewer closing leaves the other live');
  assert.deepEqual(watchers, [true], 'capture stays watched while a viewer remains');

  await call.end('done');
  assert.deepEqual(closed, [true], 'ending the call closes the surviving viewer');
  assert.deepEqual(watchers, [true, false]);
  push('CCC');
  assert.equal(frames.length, 3, 'no frames after the call ends');
  assert.equal(await call.preview(), null);
});
