import { randomUUID } from 'node:crypto';
import { CALL_RING_TTL_MS, CALL_ACTIVE_MAX_MS, CALL_MESSAGE_CHARS, CALL_FRAME_BYTES, CALL_FRAME_MIN_INTERVAL_MS } from '../shared/phone-pairing.mjs';
import { CALL_EVENT, CALL_SOURCES } from '../shared/calls.mjs';
import { CALL_SIGNAL_ENTRIES } from '../shared/phone-pairing.mjs';
import { safeTarget } from './capture-args.mjs';

const JPEG_PREFIX = 'data:image/jpeg;base64,';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const AUDIO_STATE_CHARS = 140; // Characters: whole "error: ..." lines reach the phone uncut.
const SOURCES = new Set(CALL_SOURCES);

/**
 * One phone call at a time. The desktop rings the paired phone; on accept the
 * laptop camera (or screen) is captured in memory only and the phone can see
 * live frames and send its own snapshots back. No frame ever touches disk.
 */
export class PhoneCalls {
  constructor({ engine, capture = null, push = null, hasPhone = null, createAudio = null, emit = () => {}, now = Date.now, ids = randomUUID, ringTtlMs = CALL_RING_TTL_MS, activeMaxMs = CALL_ACTIVE_MAX_MS } = {}) {
    this.engine = engine; this.capture = capture; this.push = push && typeof push === 'object' ? push : null;
    this.hasPhone = hasPhone; this.createAudio = createAudio; this.audio = null; this.audioState = 'off'; this.signals = []; this.signalSeq = 0;
    this.emit = emit; this.now = now; this.ids = ids; this.ringTtlMs = ringTtlMs; this.activeMaxMs = activeMaxMs;
    this.call = null; this.ringTimer = null; this.capTimer = null;
    this.streamClosers = new Set(); this.streamCount = 0;
  }
  #threadName(threadId) {
    try { return this.engine?.listTeammates?.().find(item => item.id === threadId)?.name || 'Ankita'; } catch { return 'Ankita'; }
  }
  #publish(extra = {}) {
    const state = this.viewerState();
    try { this.emit({ type: CALL_EVENT, call: state, ...extra }); } catch { /* A closed window does not own the call. */ }
    return state;
  }
  viewerState() {
    const call = this.call;
    if (!call) return { id: null, phase: 'idle', threadId: null, threadName: '', message: '', source: 'camera', startedAt: 0, phoneFrameAt: 0, videoReady: false, audio: 'off', reason: null, target: '' };
    return { id: call.id, phase: call.phase, threadId: call.threadId, threadName: call.threadName, message: call.message,
      source: call.source, camera: call.device || '', startedAt: call.startedAt, phoneFrameAt: call.phoneFrameAt || 0, videoReady: call.videoReady === true,
      audio: this.audioState, audioStats: this.audio?.stats?.() || null, reason: call.reason || null,
      target: call.source === 'screen' ? call.device || '' : '' };
  }
  #clearTimers() { clearTimeout(this.ringTimer); this.ringTimer = null; clearTimeout(this.capTimer); this.capTimer = null; }
  async #stopCapture() {
    this.captureStopping ||= Promise.resolve(this.capture?.stop?.()).catch(() => {});
    try { await this.captureStopping; } finally { this.captureStopping = null; }
  }
  /** Ring the paired phone. Returns the viewer state; a clear error when unusable. */
  start({ threadId, message = '', source = 'camera', device = '', reason = null, ringTtlMs = null } = {}) {
    if (this.call) throw Object.assign(new Error('A call is already in progress.'), { status: 409 });
    if (this.hasPhone && !this.hasPhone()) throw new Error('Pair a phone with this computer before calling.');
    if (!threadId || !this.engine?.listTeammates?.().some(item => item.id === threadId)) throw new Error('Choose an existing conversation before calling.');
    if (!SOURCES.has(source)) throw new Error('Choose the camera or the screen for a call.');
    const at = this.now();
    const ttl = Number.isFinite(Number(ringTtlMs)) && Number(ringTtlMs) > 0 ? Number(ringTtlMs) : this.ringTtlMs;
    this.call = { id: this.ids(), threadId, threadName: this.#threadName(threadId), message: String(message || '').slice(0, CALL_MESSAGE_CHARS),
      phase: 'ringing', source, device: safeTarget(device), startedAt: at, acceptedAt: 0, phoneFrameAt: 0, phoneFrame: null, videoReady: false, deviceId: null,
      reason: reason && typeof reason === 'object' ? reason : null, ringTtlMs: ttl };
    this.ringTimer = setTimeout(() => { if (this.call?.phase === 'ringing') void this.end('no-answer'); }, ttl);
    this.ringTimer.unref?.();
    const state = this.#publish();
    const hint = this.call.reason;
    void this.push?.notifyCall?.({ callId: state.id, threadId, caller: state.threadName, message: state.message,
      reason: hint ? { id: hint.id, reason: hint.reason, urgency: hint.urgency } : null });
    return state;
  }
  async accept(device) {
    const call = this.#requireCall();
    if (call.phase !== 'ringing') throw Object.assign(new Error('This call is not ringing.'), { status: 409 });
    call.phase = 'active'; call.acceptedAt = this.now(); call.deviceId = device?.id || null;
    this.audioState = 'waiting'; this.signals = []; this.signalSeq = 0;
    clearTimeout(this.ringTimer); this.ringTimer = null;
    this.capTimer = setTimeout(() => { void this.end('time-limit'); }, this.activeMaxMs);
    this.capTimer.unref?.();
    this.captureReady = Promise.resolve(this.capture?.start?.({ source: call.source, ...(call.device ? { device: call.device } : {}) })).then(() => { call.videoReady = true; }, () => { call.videoReady = false; });
    this.#publish();
    await this.captureReady.catch(() => {});
    return this.viewerState();
  }
  async decline(device) {
    const call = this.#requireCall();
    if (call.phase === 'ringing') call.phase = 'declined';
    await this.end('declined', { silent: true });
    return this.viewerState();
  }
  async end(reason = 'ended', { silent = false } = {}) {
    const call = this.call;
    if (!call) return this.viewerState();
    this.#clearTimers();
    for (const close of [...this.streamClosers]) close();
    await this.audio?.close?.().catch(() => {});
    this.audio = null; this.audioState = 'off'; this.signals = [];
    await this.#stopCapture();
    this.call = null;
    this.#publish({ endedReason: String(reason || 'ended').slice(0, 40) });
    return this.viewerState();
  }
  /** Available cameras, so the strip can offer a real webcam instead of a virtual one. */
  async cameras() { return (await this.capture?.devices?.().catch(() => [])) || []; }

  async setDevice(device, camera) {
    const call = this.#requireActive(device);
    const name = safeTarget(camera);
    if (!name) throw new Error('Choose a camera on this computer.');
    call.device = name; call.videoReady = false;
    this.#publish();
    await this.capture?.stop?.().catch(() => {});
    try { await this.capture?.start?.({ source: call.source, device: name }); call.videoReady = true; } catch { call.videoReady = false; }
    this.#publish();
    return this.viewerState();
  }

  async setSource(device, source) {
    const call = this.#requireActive(device);
    if (!SOURCES.has(source)) throw new Error('Choose the camera or the screen for a call.');
    call.source = source; call.videoReady = false;
    this.#publish();
    await this.capture?.stop?.().catch(() => {});
    try { await this.capture?.start?.({ source, ...(call.device ? { device: call.device } : {}) }); call.videoReady = true; } catch { call.videoReady = false; }
    this.#publish();
    return this.viewerState();
  }
  /** Latest laptop frame as a JSON-safe data URL, or null while nothing is captured. */
  async frame(device) {
    const call = this.#requireActive(device);
    const jpeg = await this.capture?.latest?.();
    if (!jpeg || !jpeg.length) return null;
    return { jpeg: `${JPEG_PREFIX}${Buffer.from(jpeg).toString('base64')}`, at: this.now(), source: call.source };
  }
  /** Same frame for this computer's island: no device check, active calls only. */
  async preview() {
    if (this.call?.phase !== 'active') return null;
    const jpeg = await this.capture?.latest?.();
    return jpeg && jpeg.length ? `${JPEG_PREFIX}${Buffer.from(jpeg).toString('base64')}` : null;
  }
  #setWatch(on) {
    try { void Promise.resolve(this.capture?.watch?.(on)).catch(() => {}); } catch { /* Polling still works without push. */ }
  }
  /** Push captured frames to one live viewer; close it when the call ends. */
  openStream(device, send, onClosed = () => {}) {
    const call = this.#requireActive(device);
    if (typeof this.capture?.onFrame !== 'function') return null;
    let open = true;
    const off = this.capture.onFrame(jpeg => {
      if (!open || this.call !== call || call.phase !== 'active') return;
      try { send(jpeg); } catch { /* Its socket close handler tears the subscription down. */ }
    });
    this.streamCount += 1;
    if (this.streamCount === 1) this.#setWatch(true);
    const close = () => {
      if (!open) return;
      open = false;
      try { off?.(); } catch {}
      this.streamClosers.delete(close);
      this.streamCount = Math.max(0, this.streamCount - 1);
      if (!this.streamCount) this.#setWatch(false);
      try { onClosed(); } catch {}
    };
    this.streamClosers.add(close);
    return { close };
  }
  /** A phone snapshot; stored in memory and shown on the desktop overlay. */
  receivePhoneFrame(device, value) {
    const call = this.#requireActive(device);
    const at = this.now();
    if (call.phoneFrameAt && at - call.phoneFrameAt < CALL_FRAME_MIN_INTERVAL_MS) throw Object.assign(new Error('Frames are arriving too quickly.'), { status: 429, retryAfter: 1 });
    const raw = typeof value === 'string' ? value.replace(/^data:image\/jpeg;base64,/i, '') : '';
    if (!raw || raw.length > CALL_FRAME_BYTES || !BASE64.test(raw)) throw new Error('That is not a valid camera frame.');
    const bytes = Buffer.from(raw, 'base64');
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('That is not a JPEG frame.');
    call.phoneFrame = bytes; call.phoneFrameAt = at;
    this.#publish({ phoneFrame: `${JPEG_PREFIX}${raw}` });
    return { at };
  }
  /** Phone → desktop WebRTC signaling; the first offer starts the audio leg. */
  async signal(device, { kind, payload } = {}) {
    const call = this.#requireActive(device);
    if (!['offer', 'ice'].includes(kind)) throw new Error('Unsupported call signal.');
    if (kind === 'offer' && !payload?.sdp) throw new Error('The call offer is missing.');
    if (!this.audio && kind === 'offer' && this.createAudio) {
      this.audio = this.createAudio({ call: { ...this.call }, sendSignal: (signalKind, signalPayload) => this.#queueSignal(signalKind, signalPayload),
        onState: state => { this.audioState = String(state || 'off').slice(0, AUDIO_STATE_CHARS); this.#publish(); } });
    }
    if (!this.audio) throw Object.assign(new Error('Call audio is not ready on this computer.'), { status: 503 });
    const result = await this.audio.signal(kind, payload);
    return { ...result, call: this.viewerState() };
  }
  #queueSignal(kind, payload) {
    if (!this.call || !this.audio) return;
    this.signalSeq += 1;
    this.signals.push({ n: this.signalSeq, kind, payload });
    if (this.signals.length > CALL_SIGNAL_ENTRIES) this.signals = this.signals.slice(-CALL_SIGNAL_ENTRIES);
  }
  pollSignals(device, after = 0) {
    this.#requireActive(device);
    const cursor = Number.isSafeInteger(after) && after >= 0 ? after : 0;
    // The phone paints a mic meter from this, so "did my voice arrive?" is
    // something the person can see, not guess.
    const audio = { state: this.audioState, level: Math.round(Number(this.audio?.level) || 0), gate: Math.round(Number(this.audio?.gate) || 0) };
    return { signals: this.signals.filter(item => item.n > cursor), cursor: this.signalSeq, audio };
  }
  deviceGone(deviceId) {
    if (this.call && this.call.deviceId === deviceId) void this.end('phone-disconnected');
  }
  #requireCall() {
    if (!this.call) { const error = new Error('No call is in progress.'); error.status = 404; throw error; }
    return this.call;
  }
  #requireActive(device) {
    const call = this.#requireCall();
    if (call.phase !== 'active') throw Object.assign(new Error('This call is not active.'), { status: 409 });
    if (call.deviceId && device?.id && call.deviceId !== device.id) { const error = new Error('This call belongs to another phone.'); error.status = 403; throw error; }
    return call;
  }
  async close() { await this.end('quit'); await this.capture?.close?.().catch(() => {}); }
}
