import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { RTCPeerConnection, RTCRtpCodecParameters, MediaStreamTrack, RtpPacket } from 'werift';
import { decodeUlaw, encodeUlaw, pcmToWav, rms, ulawFrames, ULAW_SAMPLE_RATE, ULAW_FRAME_SAMPLES } from '../../src/core/ulaw.mjs';
import { transcribeAudio, synthesizeSarvam, chooseSarvamLanguage, resolveSarvamSpeaker } from '../../src/channels/voice.mjs';

const CODEC = () => new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: ULAW_SAMPLE_RATE, channels: 1, payloadType: 0 });
const SPEECH_RMS = 500; // µ-law decoded amplitude: above room noise, below shouting.
const SILENCE_MS = 650; // Milliseconds of quiet that close one spoken turn.
const MIN_UTTERANCE_MS = 350;
const MAX_UTTERANCE_MS = 15000;
const PACING_MS = 20; // One RTP audio frame.
const SPEECH_QUEUE = 1; // One turn at a time; a second utterance while thinking is dropped.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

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
    this.segment = []; this.speechMs = 0; this.silenceMs = 0;
    this.inSpeech = false; this.busy = false; this.outSpeaking = false;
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
    const speech = level > SPEECH_RMS;
    if (speech) {
      if (this.outSpeaking) this.outSpeaking = false; // barge-in: stop the reply packets
      this.inSpeech = true; this.silenceMs = 0;
      this.segment.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      this.speechMs += (samples.length / ULAW_SAMPLE_RATE) * 1000;
      if (this.speechMs >= MAX_UTTERANCE_MS) this.#flush();
      return;
    }
    if (!this.inSpeech) return;
    this.silenceMs += (samples.length / ULAW_SAMPLE_RATE) * 1000;
    this.segment.push(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    if (this.silenceMs >= SILENCE_MS) this.#flush();
  }

  #flush() {
    const pcm = Buffer.concat(this.segment);
    const durationMs = (pcm.length / 2 / ULAW_SAMPLE_RATE) * 1000;
    this.segment = []; this.speechMs = 0; this.silenceMs = 0; this.inSpeech = false;
    if (durationMs < MIN_UTTERANCE_MS || this.busy || this.closed) return;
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
      await wait(PACING_MS);
    }
    this.outSpeaking = false;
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
