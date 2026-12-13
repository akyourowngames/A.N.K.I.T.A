import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RTCPeerConnection, RTCRtpCodecParameters, MediaStreamTrack, RtpPacket } from 'werift';
import { CallAudio, classifyUtterance } from '../../desktop/electron/call-audio.mjs';
import { decodeUlaw, encodeUlaw, pcmToWav, rms, ULAW_FRAME_SAMPLES, ULAW_SAMPLE_RATE } from '../../src/core/ulaw.mjs';

const codec = () => new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: 8000, channels: 1, payloadType: 0 });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connected(phone, label) {
  await new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (phone.connectionState === 'connected') return resolve();
      if (Date.now() - started > 10000) return reject(new Error(`${label} never connected (${phone.connectionState})`));
      setTimeout(check, 50);
    };
    check();
  });
}

function tonePcm(ms = 300, frequency = 440, amplitude = 6000) {
  const samples = Math.floor((ULAW_SAMPLE_RATE * ms) / 1000);
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i++) pcm[i] = Math.round(amplitude * Math.sin((2 * Math.PI * frequency * i) / ULAW_SAMPLE_RATE));
  return pcm;
}
/** Speech-shaped audio: a 440 Hz carrier with a 4.5 Hz wobble, so the level keeps moving. */
function speechPcm(ms = 300, amplitude = 1200) {
  const samples = Math.floor((ULAW_SAMPLE_RATE * ms) / 1000);
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    const envelope = 0.7 + 0.3 * Math.sin((2 * Math.PI * 4.5 * i) / ULAW_SAMPLE_RATE);
    pcm[i] = Math.round(amplitude * envelope * Math.sin((2 * Math.PI * 440 * i) / ULAW_SAMPLE_RATE));
  }
  return pcm;
}

test('µ-law round-trips a tone and writes a real WAV', () => {
  const pcm = tonePcm(50);
  const bytes = encodeUlaw(pcm);
  const decoded = decodeUlaw(bytes);
  assert.equal(bytes.length, pcm.length);
  assert.ok(rms(decoded) > 3000, 'the decoded tone keeps its energy');
  const wav = pcmToWav(Buffer.from(pcm.buffer));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), ULAW_SAMPLE_RATE);
  assert.equal(wav.length, 44 + pcm.length * 2);
});

test('a spoken turn flows phone → STT → engine → TTS → phone over real WebRTC', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-audio-'));
  const phone = new RTCPeerConnection({ codecs: { audio: [codec()] } });
  const incoming = [];
  phone.onTrack.subscribe(track => track.onReceiveRtp.subscribe(rtp => incoming.push(rtp.payload.length)));
  const sender = await phone.addTrack(new MediaStreamTrack({ kind: 'audio', id: 'phone-mic' }));
  const states = [], signals = [], sent = [], synthesized = [];
  const engine = {
    sent,
    send(id, text) { sent.push({ id, text }); },
    async waitForTurn() { await wait(10); },
    loadThread() { return [{ role: 'user', content: 'hello ankita' }, { role: 'assistant', content: 'Hi from Ankita.' }]; },
  };
  const call = new CallAudio({
    engine, getConfig: () => ({ sarvamApiKey: 'fixture' }), threadId: 'chief', wavDirectory: directory,
    sendSignal: (kind, payload) => signals.push({ kind, payload }), onState: state => states.push(state),
    transcribe: async ({ wavPath }) => {
      assert.equal(fs.readFileSync(wavPath).toString('ascii', 0, 4), 'RIFF', 'STT receives a real WAV');
      return { text: 'hello ankita' };
    },
    synthesizePcm: async text => { synthesized.push(text); return Buffer.from(tonePcm(300).buffer); },
  });
  t.after(async () => { await call.close(); await phone.close(); fs.rmSync(directory, { recursive: true, force: true }); });

  const pendingIce = [];
  let remoteReady = false;
  phone.onIceCandidate.subscribe(candidate => {
    if (!candidate) return;
    const payload = typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate;
    if (!remoteReady) pendingIce.push(payload);
    else call.signal('ice', { candidate: payload }).catch(() => {});
  });
  phone.onTrack.subscribe(() => {});

  await phone.setLocalDescription(await phone.createOffer());
  await call.signal('offer', { sdp: phone.localDescription.sdp });
  const answer = signals.find(item => item.kind === 'answer');
  assert.ok(answer, 'CallAudio answered the offer');
  await phone.setRemoteDescription({ type: 'answer', sdp: answer.payload.sdp });
  remoteReady = true;
  for (const candidate of pendingIce) await call.signal('ice', { candidate }).catch(() => {});
  for (const item of signals.filter(signal => signal.kind === 'ice')) await phone.addIceCandidate(item.payload.candidate).catch(() => {});

  await new Promise(resolve => {
    const check = () => phone.connectionState === 'connected' ? resolve() : setTimeout(check, 50);
    check();
  });

  const speech = encodeUlaw(tonePcm(900));
  const quiet = encodeUlaw(new Int16Array(ULAW_FRAME_SAMPLES));
  for (let offset = 0; offset < speech.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: offset / ULAW_FRAME_SAMPLES, timestamp: offset, ssrc: 777 }, speech.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  for (let frame = 0; frame < 50; frame++) { // 1 s of silence closes the utterance
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: 1000 + frame, timestamp: 8000 + frame * ULAW_FRAME_SAMPLES, ssrc: 777 }, quiet));
    await wait(20);
  }

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: sent=${JSON.stringify(sent)} states=${states.join(',')} rtp=${incoming.length}`)), 8000);
    const check = () => {
      if (sent.length && incoming.length > 10) { clearTimeout(timer); resolve(); }
      else setTimeout(check, 50);
    };
    check();
  });
  assert.deepEqual(sent[0], { id: 'chief', text: 'hello ankita' });
  assert.deepEqual(synthesized, ['Hi from Ankita.']);
  assert.ok(states.includes('thinking') && states.includes('speaking'), states.join(','));
  assert.equal(incoming.every(size => size === ULAW_FRAME_SAMPLES), true, 'replies arrive as 20 ms PCMU frames');
});

test('quiet speech on a phone held away still opens a turn', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-soft-'));
  const sent = [], signals = [];
  const engine = { sent, send(id, text) { sent.push(text); }, async waitForTurn() { await wait(10); },
    loadThread() { return [{ role: 'assistant', content: 'The folder is on your desk.' }]; } };
  const call = new CallAudio({ engine, getConfig: () => ({ sarvamApiKey: 'fixture' }), threadId: 'chief', wavDirectory: directory,
    sendSignal: (kind, payload) => signals.push({ kind, payload }), transcribe: async () => ({ text: 'where is the folder' }),
    synthesizePcm: async () => Buffer.alloc(0) });
  t.after(async () => { await call.close(); fs.rmSync(directory, { recursive: true, force: true }); });

  const phone = new RTCPeerConnection({ codecs: { audio: [codec()] } });
  const sender = await phone.addTrack(new MediaStreamTrack({ kind: 'audio', id: 'soft-mic' }));
  t.after(async () => { await phone.close(); });
  phone.onIceCandidate.subscribe(candidate => { if (candidate) call.signal('ice', { candidate: typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate }).catch(() => {}); });
  await phone.setLocalDescription(await phone.createOffer());
  await call.signal('offer', { sdp: phone.localDescription.sdp });
  const answer = signals.find(item => item.kind === 'answer');
  await phone.setRemoteDescription({ type: 'answer', sdp: answer.payload.sdp });
  for (const item of signals.filter(signal => signal.kind === 'ice')) await phone.addIceCandidate(item.payload.candidate).catch(() => {});
  await connected(phone, 'soft-mic phone');

  // A soft, moving voice: peak frames ≈ 850, steady frames well under the old
  // fixed 800 gate — the old code never accumulated a full 240 ms above it.
  const speech = encodeUlaw(speechPcm(900, 1200));
  for (let offset = 0; offset < speech.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: offset / ULAW_FRAME_SAMPLES, timestamp: offset, ssrc: 321 }, speech.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  for (let frame = 0; frame < 45; frame++) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: 2000 + frame, timestamp: 8000 + frame * ULAW_FRAME_SAMPLES, ssrc: 321 }, encodeUlaw(new Int16Array(ULAW_FRAME_SAMPLES))));
    await wait(20);
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: sent=${JSON.stringify(sent)} level=${call.level} gate=${call.gate}`)), 8000);
    const check = () => { if (sent.length) { clearTimeout(timer); resolve(); } else setTimeout(check, 50); };
    check();
  });
  assert.deepEqual(sent, ['where is the folder']);
});

test('steady room noise raises the floor and speech has to clear it', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-hum-'));
  const sent = [], signals = [];
  const engine = { sent, send(id, text) { sent.push(text); }, async waitForTurn() { await wait(10); },
    loadThread() { return [{ role: 'assistant', content: 'Done.' }]; } };
  const call = new CallAudio({ engine, getConfig: () => ({ sarvamApiKey: 'fixture' }), threadId: 'chief', wavDirectory: directory,
    sendSignal: (kind, payload) => signals.push({ kind, payload }), transcribe: async () => ({ text: 'turn on the lamp' }),
    synthesizePcm: async () => Buffer.alloc(0) });
  t.after(async () => { await call.close(); fs.rmSync(directory, { recursive: true, force: true }); });

  const phone = new RTCPeerConnection({ codecs: { audio: [codec()] } });
  const sender = await phone.addTrack(new MediaStreamTrack({ kind: 'audio', id: 'hum-mic' }));
  t.after(async () => { await phone.close(); });
  phone.onIceCandidate.subscribe(candidate => { if (candidate) call.signal('ice', { candidate: typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate }).catch(() => {}); });
  await phone.setLocalDescription(await phone.createOffer());
  await call.signal('offer', { sdp: phone.localDescription.sdp });
  const answer = signals.find(item => item.kind === 'answer');
  await phone.setRemoteDescription({ type: 'answer', sdp: answer.payload.sdp });
  for (const item of signals.filter(signal => signal.kind === 'ice')) await phone.addIceCandidate(item.payload.candidate).catch(() => {});
  await connected(phone, 'hum-mic phone');

  // A steady fan hum (RMS ≈ 304) for 1.5 s: the floor learns it, no turn opens.
  const hum = encodeUlaw(tonePcm(1500, 120, 430));
  for (let offset = 0; offset < hum.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: offset / ULAW_FRAME_SAMPLES, timestamp: offset, ssrc: 654 }, hum.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  await wait(900);
  assert.deepEqual(sent, [], 'room noise alone never becomes a request');
  assert.ok(call.noiseFloor > 200, `the floor followed the hum (${Math.round(call.noiseFloor)})`);

  // A clear, moving voice over the same hum still lands.
  const speech = encodeUlaw(speechPcm(800, 3400));
  for (let offset = 0; offset < speech.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: 3000 + offset / ULAW_FRAME_SAMPLES, timestamp: 9000 + offset, ssrc: 654 }, speech.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  for (let frame = 0; frame < 45; frame++) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: 4000 + frame, timestamp: 30000 + frame * ULAW_FRAME_SAMPLES, ssrc: 654 }, encodeUlaw(new Int16Array(ULAW_FRAME_SAMPLES))));
    await wait(20);
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: sent=${JSON.stringify(sent)} floor=${Math.round(call.noiseFloor)}`)), 8000);
    const check = () => { if (sent.length) { clearTimeout(timer); resolve(); } else setTimeout(check, 50); };
    check();
  });
  assert.deepEqual(sent, ['turn on the lamp']);
});

test('quiet noise and trivial transcripts never become turns', { timeout: 30000 }, async t => {
  assert.equal(classifyUtterance('Ankita.'), 'trivial');
  assert.equal(classifyUtterance('hi'), 'trivial');
  assert.equal(classifyUtterance('Call mom', { lastText: 'call mom.', lastAt: 0, now: 5000 }), 'duplicate');
  assert.equal(classifyUtterance('Call mom', { lastText: 'call mom.', lastAt: 0, now: 60000 }), 'request');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-quiet-'));
  const phone = new RTCPeerConnection({ codecs: { audio: [codec()] } });
  const sender = await phone.addTrack(new MediaStreamTrack({ kind: 'audio', id: 'quiet-mic' }));
  const sent = [], signals = [];
  const engine = { sent, send(id, text) { sent.push(text); }, async waitForTurn() {}, loadThread() { return [{ role: 'assistant', content: 'unused' }]; } };
  const call = new CallAudio({ engine, getConfig: () => ({ sarvamApiKey: 'fixture' }), threadId: 'chief', wavDirectory: directory,
    sendSignal: (kind, payload) => signals.push({ kind, payload }), transcribe: async () => ({ text: 'Ankita.' }), synthesizePcm: async () => Buffer.alloc(0) });
  t.after(async () => { await call.close(); await phone.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  phone.onIceCandidate.subscribe(candidate => { if (candidate) call.signal('ice', { candidate: typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate }).catch(() => {}); });
  await phone.setLocalDescription(await phone.createOffer());
  await call.signal('offer', { sdp: phone.localDescription.sdp });
  const answer = signals.find(item => item.kind === 'answer');
  await phone.setRemoteDescription({ type: 'answer', sdp: answer.payload.sdp });
  for (const item of signals.filter(signal => signal.kind === 'ice')) await phone.addIceCandidate(item.payload.candidate).catch(() => {});
  await new Promise(resolve => { const check = () => phone.connectionState === 'connected' ? resolve() : setTimeout(check, 50); check(); });

  // Room noise: a low hum well under the speech floor, for two seconds.
  const quiet = encodeUlaw(tonePcm(2000, 120, 120));
  for (let offset = 0; offset < quiet.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: offset / ULAW_FRAME_SAMPLES, timestamp: offset, ssrc: 901 }, quiet.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  await wait(1200);
  assert.deepEqual(sent, [], 'nothing was spoken, so no turn was started');
  const stats = call.stats();
  assert.ok(stats.inFrames > 50, 'the audio arrived and was measured');
  assert.equal(stats.utterances, 0);
});

test('echoing the reply back never starts another turn', { timeout: 40000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-call-echo-'));
  const phone = new RTCPeerConnection({ codecs: { audio: [codec()] } });
  const sender = await phone.addTrack(new MediaStreamTrack({ kind: 'audio', id: 'echo-mic' }));
  const sent = [], signals = [], states = [];
  const engine = { sent, send(id, text) { sent.push(text); }, async waitForTurn() { await wait(10); },
    loadThread() { return [{ role: 'assistant', content: 'Okay, calling mom now.' }]; } };
  const call = new CallAudio({ engine, getConfig: () => ({ sarvamApiKey: 'fixture' }), threadId: 'chief', wavDirectory: directory,
    sendSignal: (kind, payload) => signals.push({ kind, payload }), onState: state => states.push(state),
    transcribe: async () => ({ text: 'call mom please' }), synthesizePcm: async () => Buffer.from(tonePcm(400, 520, 7000).buffer) });
  t.after(async () => { await call.close(); await phone.close(); fs.rmSync(directory, { recursive: true, force: true }); });

  let echo = 0, sequence = 5000;
  phone.onTrack.subscribe(track => track.onReceiveRtp.subscribe(rtp => {
    // The phone speaker is loud and close to its mic: send the same audio straight back.
    if (echo++ > 40) return;
    void sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: sequence++, timestamp: sequence * ULAW_FRAME_SAMPLES, ssrc: 999 }, Buffer.from(rtp.payload))).catch(() => {});
  }));
  phone.onIceCandidate.subscribe(candidate => { if (candidate) call.signal('ice', { candidate: typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate }).catch(() => {}); });
  await phone.setLocalDescription(await phone.createOffer());
  await call.signal('offer', { sdp: phone.localDescription.sdp });
  const answer = signals.find(item => item.kind === 'answer');
  await phone.setRemoteDescription({ type: 'answer', sdp: answer.payload.sdp });
  for (const item of signals.filter(signal => signal.kind === 'ice')) await phone.addIceCandidate(item.payload.candidate).catch(() => {});
  await new Promise(resolve => { const check = () => phone.connectionState === 'connected' ? resolve() : setTimeout(check, 50); check(); });

  // One genuine request opens one turn.
  const speech = encodeUlaw(tonePcm(800, 440, 6000));
  for (let offset = 0; offset < speech.length; offset += ULAW_FRAME_SAMPLES) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: offset / ULAW_FRAME_SAMPLES, timestamp: offset, ssrc: 777 }, speech.subarray(offset, offset + ULAW_FRAME_SAMPLES)));
    await wait(20);
  }
  for (let frame = 0; frame < 40; frame++) {
    await sender.sendRtp(new RtpPacket({ payloadType: 0, sequenceNumber: 2000 + frame, timestamp: 8000 + frame * ULAW_FRAME_SAMPLES, ssrc: 777 }, encodeUlaw(new Int16Array(ULAW_FRAME_SAMPLES))));
    await wait(20);
  }
  await new Promise(resolve => { const check = () => (sent.length && states.includes('speaking') ? resolve() : setTimeout(check, 50)); check(); });
  await wait(3500); // let the echoed reply run well past the guard window
  assert.deepEqual(sent, ['call mom please'], 'the echo was not transcribed into a second request');
  const stats = call.stats();
  assert.ok(stats.outFrames > 5, 'the reply was actually streamed');
  assert.ok(stats.inFrames > echo - 5, 'echo frames were received and judged');
});
