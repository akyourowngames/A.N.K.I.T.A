import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { RTCPeerConnection, RTCRtpCodecParameters, MediaStreamTrack, RtpPacket } from 'werift';
import { decodeUlaw, encodeUlaw, pcmToWav, rms, ulawFrames, ULAW_SAMPLE_RATE, ULAW_FRAME_SAMPLES } from '../../src/core/ulaw.mjs';
import { transcribeAudio, synthesizeSarvam, chooseSarvamLanguage, resolveSarvamSpeaker } from '../../src/channels/voice.mjs';

const CODEC = () => new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: ULAW_SAMPLE_RATE, channels: 1, payloadType: 0 });
const SPEECH_FLOOR_RMS = 300; // µ-law decoded amplitude: quiet-but-clear speech in a silent room clears this.
const NOISE_RATIO = 3; // Speech must stand this far above the tracked room-noise floor.
const NOISE_MIN_RMS = 60; // The floor never sinks below line hiss.
const NOISE_CEILING_RMS = 1000; // Rooms are loud, voices are louder: the floor never chases a clear voice.
const NOISE_RISE = 0.08; // Per steady frame: a fan or hum becomes the floor within ~200 ms.
const NOISE_FALL = 0.2; // Per frame: the floor drops back fast once the room goes quiet.
const LEVEL_WINDOW = 8; // Frames (160 ms) used to tell a steady hum from a moving voice.
const STEADY_SPREAD = 0.3; // Peak-to-trough under 30% of the peak means the sound is steady.
const BARGE_RMS = 2400; // Only a genuinely loud voice over the reply counts as barge-in.
const MIN_SPEECH_MS = 240; // Sustained speech before a segment opens; kills clicks and single pops.
const SILENCE_MS = 700; // Milliseconds of quiet that close one spoken turn.
const MIN_UTTERANCE_MS = 420;
const MAX_UTTERANCE_MS = 15000;
const ECHO_GUARD_MS = 700; // Milliseconds after our own speech during which inbound audio is ignored.
const BARGE_HOLD_MS = 250; // Sustained loud speech needed to stop a reply.
const DUPLICATE_WINDOW_MS = 12000; // Milliseconds in which the same transcript is treated as echo, not a new request.
const MIN_TEXT_CHARS = 4;
const TRIVIAL_TEXTS = new Set(['ankita', 'hi', 'hello', 'ok', 'okay', 'hmm', 'haan', 'han', 'yes', 'no', 'thank you']);
const PACING_MS = 20; // One RTP audio frame.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const normalizeText = value => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** A turn is worth running only when it carries words; echo and noise repeat themselves. */
export function classifyUtterance(text, { lastText = '', lastAt = 0, now = 0 } = {}) {
  const normalized = normalizeText(text);
  if (normalized.length < MIN_TEXT_CHARS || TRIVIAL_TEXTS.has(normalized)) return 'trivial';
  if (normalized === normalizeText(lastText) && now - lastAt < DUPLICATE_WINDOW_MS) return 'duplicate';
  return 'request';
}

/** Decode a Sarvam MP3 reply into 8 kHz mono PCM for PCMU. */
function decodeMp3(mp3, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', String(ULAW_SAMPLE_RATE), 'pipe:1'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`Audio decode exited ${code}`)));
    signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
    child.stdin.end(mp3);
  });
}

/**
 * One duplex call leg: the phone's WebRTC offer is answered here, PCMU audio is
 * decoded into spoken turns, each turn runs through the normal engine, and the
 * spoken reply streams back as PCMU. Audio is never written to disk beyond a
 * short-lived WAV for the existing STT path, removed immediately afterwards.
 */
export class CallAudio {
  constructor({ engine, getConfig, threadId, sendSignal, onState = () => {}, transcribe = transcribeAudio,
    synthesizePcm = null, wavDirectory = os.tmpdir(), platform = process.platform, now = Date.now } = {}) {
    Object.assign(this, { engine, getConfig, threadId, sendSignal, onState, transcribe, wavDirectory, platform, now });
    this.pc = null; this.sender = null; this.closed = false; this.signal_ = new AbortController();
    this.segment = []; this.speechMs = 0; this.silenceMs = 0; this.leadMs = 0;
    this.inSpeech = false; this.busy = false; this.outSpeaking = false;
    this.echoUntil = 0; this.bargeMs = 0;
    // The gate follows the room instead of a fixed bar: quiet rooms let quiet
    // voices through, and a steady fan or hum is learned instead of gating you.
    this.noiseFloor = NOISE_MIN_RMS; this.level = 0; this.gate = SPEECH_FLOOR_RMS;
    this.recentLevels = [];
    this.counters = { inFrames: 0, outFrames: 0, utterances: 0, skipped: { trivial: 0, duplicate: 0, busy: 0 } };
    this.lastText = ''; this.lastTurnAt = 0;
    this.sequence = 0; this.timestamp = 0; this.ssrc = Math.floor(Math.random() * 0xffffff) + 1;
    this.track = new MediaStreamTrack({ kind: 'audio', id: `ankita-desk-${randomUUID().slice(0, 8)}` });
    this.synthesizePcm = synthesizePcm || (async (text, config, signal) => {
      if (!config.sarvamApiKey) throw new Error('Add your Sarvam key in Voice settings for call audio.');
      const languageCode = chooseSarvamLanguage({ text });
      const mp3 = await synthesizeSarvam({ apiKey: config.sarvamApiKey, model: config.sarvamTtsModel,
        speaker: resolveSarvamSpeaker(config, languageCode), languageCode, text, signal });
      return decodeMp3(mp3, signal);
    });
    this.work = Promise.resolve();
  }

  state(value) { try { this.onState(value); } catch {} }
  stats() { return { ...this.counters, skipped: { ...this.counters.skipped } }; }

  async #ensurePeer() {
    if (this.pc) return;
    this.pc = new RTCPeerConnection({ codecs: { audio: [CODEC()] } });
    this.sender = await this.pc.addTrack(this.track);
    this.pc.onTrack.subscribe(track => track.onReceiveRtp.subscribe(rtp => {
      if (!this.closed && rtp?.payload) this.#receive(rtp.payload);
    }));
    this.pc.onIceCandidate.subscribe(candidate => {
      if (!candidate || this.closed) return;
      let payload;
      try { payload = typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate; } catch { return; }
      this.sendSignal('ice', { candidate: payload });
    });
    this.pc.connectionStateChange.subscribe(state => {
      if (this.closed) return;
      if (state === 'failed' || state === 'disconnected' || state === 'closed') this.state('error');
      else if (state === 'connected') this.state('listening');
    });
  }

  async signal(kind, payload = {}) {
    if (this.closed) return;
    if (kind === 'offer') {
      if (typeof payload.sdp !== 'string' || !payload.sdp.includes('m=audio')) throw new Error('The call offer has no audio.');
      await this.#ensurePeer();
      await this.pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.sendSignal('answer', { sdp: answer.sdp });
      return { answered: true };
    }
    if (kind === 'ice') {
      if (this.pc && payload.candidate) await this.pc.addIceCandidate(payload.candidate).catch(() => {});
      return { accepted: true };
    }
    throw new Error('Unsupported call signal.');
  }

  /** Phone microphone audio arrives as µ-law RTP at 20 ms intervals. */
  #receive(payload) {
    const samples = decodeUlaw(payload);
    const level = rms(samples);
    const frameMs = (samples.length / ULAW_SAMPLE_RATE) * 1000;
    this.counters.inFrames += 1;
    this.level = level;
    // Our own voice and the room's echo must never become a new request.
    if (this.outSpeaking) {
      this.bargeMs = level > BARGE_RMS ? this.bargeMs + frameMs : 0;
      if (this.bargeMs >= BARGE_HOLD_MS) {
        this.outSpeaking = false; this.bargeMs = 0;
        this.echoUntil = this.now() + ECHO_GUARD_MS;
        this.state('listening');
      }
      return;
    }
    if (this.now() < this.echoUntil) return;
    this.recentLevels.push(level);
    if (this.recentLevels.length > LEVEL_WINDOW) this.recentLevels.shift();
    const gate = Math.max(SPEECH_FLOOR_RMS, this.noiseFloor * NOISE_RATIO);
    this.gate = gate;
    if (!this.inSpeech) {
      const peak = Math.max(...this.recentLevels);
      const steady = this.recentLevels.length >= LEVEL_WINDOW && peak - Math.min(...this.recentLevels) < peak * STEADY_SPREAD;
      // Non-speech frames teach the floor what this room sounds like: a steady
      // hum anywhere under a clear voice, or anything below the gate, counts.
      if ((level <= gate || (steady && level <= NOISE_CEILING_RMS))) {
        const target = Math.max(NOISE_MIN_RMS, level);
        this.noiseFloor += (target - this.noiseFloor) * (target > this.noiseFloor ? NOISE_RISE : NOISE_FALL);
      }
    }
    const speech = level > gate;
    if (speech) {
      this.speechMs += frameMs; this.silenceMs = 0;
      if (!this.inSpeech && this.speechMs < MIN_SPEECH_MS) return; // a click, not a voice
      this.inSpeech = true;
      this.segment.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      if (this.speechMs >= MAX_UTTERANCE_MS) this.#flush();
      return;
    }
    this.speechMs = 0;
    if (!this.inSpeech) return;
    this.silenceMs += frameMs;
    this.segment.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    if (this.silenceMs >= SILENCE_MS) this.#flush();
  }

  #flush() {
    const pcm = Buffer.concat(this.segment);
    const durationMs = (pcm.length / 2 / ULAW_SAMPLE_RATE) * 1000;
    this.segment = []; this.speechMs = 0; this.silenceMs = 0; this.inSpeech = false;
    if (durationMs < MIN_UTTERANCE_MS) return;
    if (this.busy) { this.counters.skipped.busy += 1; return; }
    this.busy = true;
    this.work = this.work.then(() => this.#turn(pcm)).catch(error => { if (!this.closed) this.state(`error: ${error.message}`); })
      .finally(() => { this.busy = false; if (!this.closed && !this.outSpeaking) this.state('listening'); });
  }

  async #turn(pcm) {
    const wav = path.join(this.wavDirectory, `ankita-call-${randomUUID()}.wav`);
    let heard = null;
    try {
      fs.writeFileSync(wav, pcmToWav(pcm), { mode: 0o600 });
      heard = await this.transcribe({ config: this.getConfig(), wavPath: wav });
    } finally { try { fs.unlinkSync(wav); } catch {} }
    const text = String(heard?.text || '').trim();
    if (!text || this.closed) return;
    const verdict = classifyUtterance(text, { lastText: this.lastText, lastAt: this.lastTurnAt, now: this.now() });
    if (verdict !== 'request') { this.counters.skipped[verdict] += 1; return; }
    this.lastText = text; this.lastTurnAt = this.now(); this.counters.utterances += 1;
    this.state('thinking');
    this.engine.send(this.threadId, text, null, { surface: 'phone' });
    await this.engine.waitForTurn(this.threadId);
    if (this.closed) return;
    const messages = this.engine.loadThread(this.threadId);
    const reply = [...messages].reverse().find(message => message.role === 'assistant' && String(message.content || '').trim());
    if (!reply) return;
    const spoken = String(reply.content).trim();
    const config = this.getConfig();
    const audio = await this.synthesizePcm(spoken, config, this.signal_);
    if (this.closed || !audio?.length) return;
    await this.#stream(audio);
  }

  async #stream(pcm) {
    if (!this.sender) return;
    this.outSpeaking = true; this.state('speaking');
    const frames = ulawFrames(pcm);
    for (let index = 0; index < frames.length; index++) {
      if (this.closed || !this.outSpeaking) break;
      this.sequence = (this.sequence + 1) & 0xffff;
      const packet = new RtpPacket({ payloadType: 0, sequenceNumber: this.sequence, timestamp: this.timestamp, ssrc: this.ssrc, marker: index === 0 }, frames[index]);
      this.timestamp = (this.timestamp + ULAW_FRAME_SAMPLES) >>> 0;
      await this.sender.sendRtp(packet).catch(() => {});
      this.counters.outFrames += 1;
      await wait(PACING_MS);
    }
    this.outSpeaking = false;
    this.echoUntil = this.now() + ECHO_GUARD_MS;
    if (!this.closed) this.state('listening');
  }

  async close() {
    if (this.closed) return;
    this.closed = true; this.outSpeaking = false;
    this.signal_?.abort?.();
    try { await this.pc?.close(); } catch {}
    this.pc = null; this.sender = null;
    this.state('off');
  }
}
