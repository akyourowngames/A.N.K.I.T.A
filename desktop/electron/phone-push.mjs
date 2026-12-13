import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  PUSH_TOKEN_PATTERN, PUSH_SEND_URL, PUSH_MIN_INTERVAL_MS, PUSH_DEDUPE_MS, PUSH_MAX_PER_HOUR,
  PUSH_SCOPE, PUSH_LABEL_CHARS, PUSH_TIMEOUT_MS, PUSH_RESPONSE_BYTES, PUSH_RECEIPT_URL,
  PUSH_RECEIPT_DELAY_MS, PUSH_TICK_MS,
} from '../shared/phone-pairing.mjs';
import { CALL_REASON_LIMITS } from '../shared/call-reason.mjs';

const STORE_VERSION = 1;
const PRIVATE_MODE = 0o600;
const TICKET_LIMIT = 50;

/**
 * Expo push delivery for paired phones. A token is registered by the phone
 * over the authenticated companion route; alerts carry no message text.
 */
export class PhonePush {
  constructor({ file, engine, teammates, deviceFor, watching = () => false, owned = () => false, computer = '', fetcher = globalThis.fetch, now = Date.now, cardGroupMs = CALL_REASON_LIMITS.CARD_GROUP_MS }) {
    this.file = file;
    this.engine = engine;
    this.teammatesOf = teammates;
    this.deviceFor = deviceFor;
    this.watching = watching;
    this.owned = owned;
    this.computer = computer;
    this.fetcher = fetcher;
    this.now = now;
    this.data = this.#load();
    this.dedupe = new Map();
    this.unsubscribe = null;
    this.timer = null;
    this.cardQueue = [];
    this.cardTimer = null;
    this.cardGroupMs = cardGroupMs;
  }

  #load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed?.version !== STORE_VERSION || !Array.isArray(parsed.tokens) || !Array.isArray(parsed.tickets)) throw new Error('invalid');
      const tokens = parsed.tokens.filter(item => item && typeof item.deviceId === 'string' && PUSH_TOKEN_PATTERN.test(item.token) && Object.values(PUSH_SCOPE).includes(item.scope));
      return { version: STORE_VERSION, tokens, tickets: parsed.tickets.filter(item => item && typeof item.id === 'string').slice(-TICKET_LIMIT) };
    } catch { return { version: STORE_VERSION, tokens: [], tickets: [] }; }
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data), { mode: PRIVATE_MODE });
  }

  attach() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.engine.onEvent?.(event => this.handle(event)) || null;
    this.timer = setInterval(() => { void this.tick(); }, PUSH_TICK_MS);
    this.timer.unref?.();
  }

  close() {
    try { this.unsubscribe?.(); } catch {}
    if (this.timer) clearInterval(this.timer);
    if (this.cardTimer) clearTimeout(this.cardTimer);
    this.cardTimer = null;
    this.timer = null;
    this.unsubscribe = null;
  }

  summary() {
    return { enabled: true, registered: this.data.tokens.length };
  }

  status(deviceId) {
    const entry = this.data.tokens.find(item => item.deviceId === deviceId);
    return entry ? { registered: true, scope: entry.scope } : { registered: false, scope: null };
  }

  register(deviceId, input = {}) {
    if (typeof input.token !== 'string' || !PUSH_TOKEN_PATTERN.test(input.token)) throw Object.assign(new Error('The phone did not send a valid push token.'), { status: 400 });
    if (!Object.values(PUSH_SCOPE).includes(input.scope)) throw Object.assign(new Error('Choose whether to alert for this teammate or every teammate.'), { status: 400 });
    if (input.platform !== undefined && (typeof input.platform !== 'string' || input.platform.length > 32)) throw Object.assign(new Error('Unsupported phone platform.'), { status: 400 });
    this.data.tokens = this.data.tokens.filter(item => item.deviceId !== deviceId);
    this.data.tokens.push({ deviceId, token: input.token, scope: input.scope, platform: typeof input.platform === 'string' ? input.platform : 'unknown', createdAt: new Date(this.now()).toISOString(), lastSentAt: 0, hourStart: 0, hourCount: 0 });
    this.#save();
    return this.status(deviceId);
  }

  removeDevice(deviceId) {
    const before = this.data.tokens.length;
    this.data.tokens = this.data.tokens.filter(item => item.deviceId !== deviceId);
    if (this.data.tokens.length !== before) this.#save();
  }

  /** Ring the phone for an incoming call. High priority, still inside the hourly cap. */
  notifyCall({ callId, threadId = '', caller = 'Ankita', message = '', reason = null } = {}) {
    const now = this.now();
    const recipients = this.data.tokens.filter(token => {
      if (now - (token.hourStart || 0) >= 3600000) { token.hourStart = now; token.hourCount = 0; }
      return (token.hourCount || 0) < PUSH_MAX_PER_HOUR;
    });
    if (!recipients.length) return false;
    const payload = {
      title: 'Ankita is calling',
      body: `${String(caller).slice(0, PUSH_LABEL_CHARS)} · ${String(this.computer).slice(0, PUSH_LABEL_CHARS)}`,
      sound: 'default', priority: 'high',
      channelId: reason?.urgency === 'urgent' ? 'ankita-calls-urgent' : 'ankita-calls',
      data: { v: 1, kind: 'call', sessionId: threadId, callId, message: String(message || '').slice(0, 200),
        ...(reason ? {
          reasonId: String(reason.id || '').slice(0, 64),
          urgency: ['silent', 'normal', 'urgent'].includes(reason.urgency) ? reason.urgency : 'normal',
          reason: String(reason.reason || '').slice(0, CALL_REASON_LIMITS.REASON_CHARS),
        } : {}) },
    };
    for (const token of recipients) { token.hourCount = (token.hourCount || 0) + 1; void this.#deliver(token, payload); }
    this.#save();
    return true;
  }

  /** Quiet reason cards, grouped so several updates become one silent alert. */
  notifyCards(cards = []) {
    if (!Array.isArray(cards) || !cards.length) return false;
    for (const card of cards) {
      if (!card || typeof card.id !== 'string') continue;
      const urgency = card.urgency === 'urgent' ? 'urgent' : card.urgency === 'normal' ? 'normal' : 'silent';
      this.cardQueue.push({ id: card.id.slice(0, 64), reason: String(card.reason || '').slice(0, CALL_REASON_LIMITS.REASON_CHARS), urgency, threadId: String(card.threadId || '').slice(0, 64) });
    }
    this.cardQueue = this.cardQueue.slice(-8);
    if (this.cardTimer) return true;
    this.cardTimer = setTimeout(() => { this.cardTimer = null; void this.#flushCards(); }, this.cardGroupMs);
    this.cardTimer.unref?.();
    return true;
  }

  async #flushCards() {
    const cards = this.cardQueue.splice(0).slice(-4);
    if (!cards.length) return;
    const now = this.now();
    const recipients = this.data.tokens.filter(token => {
      if (now - (token.hourStart || 0) >= 3600000) { token.hourStart = now; token.hourCount = 0; }
      return (token.hourCount || 0) < PUSH_MAX_PER_HOUR;
    });
    if (!recipients.length) return;
    const more = cards.length > 1 ? ` +${cards.length - 1} more` : '';
    const payload = {
      title: 'Ankita has an update',
      body: `${cards[0].reason.slice(0, PUSH_LABEL_CHARS)}${more}`,
      sound: null, priority: 'normal', channelId: 'ankita-cards',
      data: { v: 2, kind: 'card', sessionId: cards.length === 1 ? cards[0].threadId : '', reasonId: cards[0].id, cards: cards.map(card => ({ id: card.id, reason: card.reason, urgency: card.urgency })) },
    };
    for (const token of recipients) { token.hourCount = (token.hourCount || 0) + 1; void this.#deliver(token, payload); }
    this.#save();
  }

  handle(event) {
    if (!event || typeof event.threadId !== 'string') return;
    // A rule that owns this kind of alert replaces the generic push entirely.
    // Ownership is declared by rules, never by listener order or event races.
    if ((event.type === 'approval-request' && this.owned('approval')) || (event.type === 'turn-end' && this.owned('finished'))) return;
    if (event.type === 'approval-request') {
      if (event.routineId) return;
      this.#notify('approval', event.threadId, `approval:${event.threadId}:${event.requestId || ''}`);
    } else if (event.type === 'turn-end' && event.threadId) {
      this.#notify('finished', event.threadId, `finished:${event.threadId}:${event.turnId || ''}`);
    }
  }

  #notify(kind, threadId, dedupe) {
    const teammate = this.teammatesOf().find(item => item.id === threadId);
    if (!teammate) return;
    const now = this.now();
    for (const [key, at] of this.dedupe) if (now - at > PUSH_DEDUPE_MS) this.dedupe.delete(key);
    const recipients = this.data.tokens.filter(token => {
      if (this.watching(token.deviceId, threadId)) return false;
      if (token.scope === PUSH_SCOPE.assigned) {
        const device = this.deviceFor(token.deviceId);
        if (!device || device.teammateId !== threadId) return false;
      }
      if (token.lastSentAt && now - token.lastSentAt < PUSH_MIN_INTERVAL_MS) return false;
      if (now - (token.hourStart || 0) >= 3600000) { token.hourStart = now; token.hourCount = 0; }
      if ((token.hourCount || 0) >= PUSH_MAX_PER_HOUR) return false;
      if (this.dedupe.has(`${token.deviceId}:${dedupe}`)) return false;
      return true;
    });
    if (!recipients.length) return;
    const payload = {
      title: kind === 'approval' ? 'Ankita needs approval' : 'Ankita finished a reply',
      body: `${teammate.name.slice(0, PUSH_LABEL_CHARS)} · ${String(this.computer).slice(0, PUSH_LABEL_CHARS)}`,
      sound: 'default', priority: 'high',
      data: { v: 1, kind, sessionId: threadId },
    };
    for (const token of recipients) {
      this.dedupe.set(`${token.deviceId}:${dedupe}`, now);
      token.lastSentAt = now;
      token.hourCount = (token.hourCount || 0) + 1;
      void this.#deliver(token, payload);
    }
    this.#save();
  }

  async #deliver(token, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
    try {
      const response = await this.fetcher(PUSH_SEND_URL, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ to: token.token, ...payload }), signal: controller.signal,
      });
      const text = await response.text().catch(() => '');
      if (Buffer.byteLength(text) > PUSH_RESPONSE_BYTES) return;
      let data = null;
      try { data = JSON.parse(text); } catch { return; }
      const ticket = Array.isArray(data?.data) ? data.data[0] : data?.data;
      if (ticket?.status === 'ok' && typeof ticket.id === 'string') {
        this.data.tickets.push({ id: ticket.id, deviceId: token.deviceId, at: this.now(), checked: false });
        this.data.tickets = this.data.tickets.slice(-TICKET_LIMIT);
        this.#save();
      } else if (ticket?.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
        this.data.tokens = this.data.tokens.filter(item => item.deviceId !== token.deviceId);
        this.#save();
      }
    } catch { /* notification delivery is best-effort */ }
    finally { clearTimeout(timer); }
  }

  /** Expo receipts catch tokens that become invalid after an accepted send. */
  async tick() {
    const ready = this.data.tickets.filter(item => !item.checked && this.now() - item.at >= PUSH_RECEIPT_DELAY_MS);
    if (!ready.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
    try {
      const response = await this.fetcher(PUSH_RECEIPT_URL, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ids: ready.map(item => item.id) }), signal: controller.signal,
      });
      const text = await response.text().catch(() => '');
      if (Buffer.byteLength(text) > PUSH_RESPONSE_BYTES) return;
      let data = null;
      try { data = JSON.parse(text); } catch { return; }
      for (const ticket of ready) {
        ticket.checked = true;
        if (data?.data?.[ticket.id]?.status === 'error' && data.data[ticket.id].details?.error === 'DeviceNotRegistered') {
          this.data.tokens = this.data.tokens.filter(item => item.deviceId !== ticket.deviceId);
        }
      }
      this.data.tickets = this.data.tickets.filter(item => !item.checked).slice(-TICKET_LIMIT);
      this.#save();
    } catch { /* receipts are retried on the next tick */ }
    finally { clearTimeout(timer); }
  }
}
