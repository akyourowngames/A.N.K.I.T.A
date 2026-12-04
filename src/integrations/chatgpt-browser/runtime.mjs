import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { CHATGPT_BROWSER_PROVIDER, BROWSER_TRANSPORT_NOTICE } from './protocol.mjs';
import { sameOperationBinding, STOP_PHASES, OPERATION_OUTCOMES } from './operation-store.mjs';
import { BRIDGE_READY_STATUS, OBSERVATION_MAX_AGE_MS, SEND_ACCEPT_TIMEOUT_MS, SEND_READY_POLL_MS } from '../../../services/chatgpt-bridge/config.mjs';
import { CHATGPT_SETUP_MESSAGE, CHATGPT_COMPANION_UPDATE_MESSAGE } from '../../../desktop/shared/chatgpt-browser.mjs';
import { validateBrowserUploads } from './attachments.mjs';
import { validateMentionNames, APP_MENTION_ERRORS, APP_TAG_REJECTION_CODE } from './app-mentions.mjs';

const stopKey = binding => `${binding.threadId}:${binding.epoch}`;
const SEND_ACCEPT_TIMEOUT_MESSAGE = 'ChatGPT did not confirm that your message was received. Check the selected chat; ANKITA will not send it again automatically.';
const SEND_REJECTION_MESSAGES = Object.freeze({
  'page-busy': 'ChatGPT is still busy in the selected chat. Stop its generation or wait for it to finish.',
  'human-attachments': 'ChatGPT has an attachment or draft in the composer that blocked sending.',
  'draft-unavailable': 'ANKITA could not place the message in the selected ChatGPT editor.',
  'control-pending': 'ChatGPT did not enable its Send button in time. Check the selected chat and try again.',
  'upload-unconfirmed': 'ChatGPT did not confirm the attachment upload.',
  'page-unavailable': 'The selected ChatGPT page is not ready. Open it and try again.',
  'authorization-spent': 'This message was already authorized once and will not be clicked again.',
  'dispatch-unconfirmed': 'ChatGPT did not confirm the Send click. Check the selected chat before trying again.',
  'delivery-uncertain': 'ChatGPT did not confirm what happened after Send. It will not be sent again automatically.',
}); // Fixed companion reasons only; no page text.

/** Browser conversation only: no API client or competing Agent loop. */
export class ChatGptRuntime {
  constructor({ bridge, delivery, store, history = value => value, onEvent = () => {}, onCancel = async () => {}, onReadyBinding = async () => {}, acceptTimeoutMs = SEND_ACCEPT_TIMEOUT_MS } = {}) {
    if (!bridge?.view || !delivery?.enqueue || !store?.get) throw new TypeError('Browser runtime needs its bound bridge and durable delivery');
    this.kind = CHATGPT_BROWSER_PROVIDER; this.bridge = bridge; this.delivery = delivery; this.store = store;
    this.history = history; this.onEvent = onEvent; this.pending = new Map(); this.preparing = new Set(); this.closed = false;
    this.onCancel = onCancel; this.onReadyBinding = onReadyBinding; this.cancelling = new Map(); this.stops = new Map();
    this.acceptTimeoutMs = acceptTimeoutMs;
    this.recoverable = [];
  }
  view() {
    const view = this.bridge.view(), stop = [...this.stops.values()].find(item => sameOperationBinding(item.binding, view.binding));
    return { ...view, remoteStop: sameOperationBinding(stop?.binding, view.binding) ? stop.phase : null };
  }
  listModels() { return this.view().models.map(model => ({ id: model.id, name: model.label, tools: true })); }
  async restore() {
    const binding = this.view().binding;
    if (!binding) return;
    const stop = await this.store.stopCommand(binding);
    if (stop) this.stops.set(stopKey(binding), { binding, phase: stop.phase });
    await this.refreshRecoverable();
  }
  async refreshRecoverable() {
    const binding = this.view().binding;
    if (!binding) { this.recoverable = []; return; }
    const rows = await this.store.list(binding);
    if (!sameOperationBinding(binding, this.view().binding)) return; // An old asynchronous read cannot publish recovery for a replacement selection.
    this.recoverable = rows.filter(row => !row.consumed && !this.pending.has(row.id) &&
      [OPERATION_OUTCOMES.accepted, OPERATION_OUTCOMES.dispatched, OPERATION_OUTCOMES.uncertain, OPERATION_OUTCOMES.completed].includes(row.outcome))
      .map(row => ({ id: row.id, outcome: row.outcome }));
  }
  async send({ threadId, text, attachments = [], appNames = [], signal, onProgress, onQueued } = {}) {
    let view = this.view(), binding = view.binding;
    if (this.closed || view.status !== BRIDGE_READY_STATUS || !binding) throw new Error(CHATGPT_SETUP_MESSAGE);
    if (binding.threadId !== threadId) throw new Error('This browser conversation belongs to another teammate. Choose it in ChatGPT connection settings.');
    const uploads = validateBrowserUploads(attachments);
    const names = validateMentionNames(appNames);
    if (names.length && view.nativeAppTagsReady !== true) throw new Error(CHATGPT_COMPANION_UPDATE_MESSAGE);
    if (signal?.aborted) throw signal.reason ?? new Error('Browser reply cancelled');
    if ([...this.pending.values()].some(owner => sameOperationBinding(owner.binding, binding)) || this.preparing.has(binding.epoch))
      throw new Error('The selected ChatGPT conversation is already replying');
    this.preparing.add(binding.epoch);
    try {
    if ((await this.store.list(binding)).some(row => [OPERATION_OUTCOMES.claimed, OPERATION_OUTCOMES.dispatched, OPERATION_OUTCOMES.accepted, OPERATION_OUTCOMES.uncertain].includes(row.outcome)))
      throw new Error('Resume the unresolved browser reply before sending another message. It will not be sent again.');
    if (await this.store.isStopped(binding)) {
      // Stop is local-first. Do not freeze the owner waiting for a native Stop
      // receipt; the next Send uses a fresh epoch and will be refused by the
      // page composer if ChatGPT is still generating.
      const renewed = await this.bridge.renewBinding(binding);
      const deadline = Date.now() + OBSERVATION_MAX_AGE_MS;
      while (Date.now() < deadline) {
        view = this.view();
        if (!sameOperationBinding(view.binding, renewed)) throw new Error('Browser binding changed while preparing the new message');
        if (view.status === BRIDGE_READY_STATUS) break;
        await pause(SEND_READY_POLL_MS, undefined, { signal });
      }
      if (view.status !== BRIDGE_READY_STATUS) throw new Error(CHATGPT_SETUP_MESSAGE);
      binding = renewed;
    }
    await this.onReadyBinding(binding);
    if (this.closed || signal?.aborted || !sameOperationBinding(this.view().binding, binding)) throw new Error('Browser connection changed before Send');
    const id = randomUUID();
    let resolve, reject;
    const completion = new Promise((yes, no) => { resolve = yes; reject = no; });
    // Observe errors even if queue persistence fails before the caller starts awaiting completion.
    void completion.catch(() => {});
    let timedOut = false;
    const owner = { id, binding, resolve, reject, onProgress, clearTimer: null };
    this.pending.set(id, owner);
    const acceptTimer = setTimeout(() => {
      timedOut = true;
      void this.store.uncertain(id, binding).catch(() => {});
      reject(new Error(SEND_ACCEPT_TIMEOUT_MESSAGE));
    }, this.acceptTimeoutMs);
    acceptTimer.unref?.();
    owner.clearTimer = () => clearTimeout(acceptTimer);
    this.preparing.delete(binding.epoch);
    const abort = () => { void this.cancelBinding(binding).catch(error => reject(error)); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const input = { id, binding, kind: 'send', text: this.history(String(text ?? '')), ...(uploads.length ? { attachments: uploads } : {}), ...(names.length ? { appNames: names } : {}) };
      const operation = await (this.bridge.enqueue ? this.bridge.enqueue(input) : this.delivery.enqueue(input));
      await onQueued?.(operation);
      if (signal?.aborted) await this.cancelBinding(binding);
      return await completion;
    } finally {
      owner.clearTimer();
      signal?.removeEventListener('abort', abort); this.pending.delete(id);
      if (timedOut) await this.refreshRecoverable();
    }
    } finally { this.preparing.delete(binding.epoch); }
  }
  async resume({ threadId, operationId, signal, onProgress } = {}) {
    const view = this.view(), binding = view.binding, operation = await this.store.get(operationId);
    const readable = view.status === BRIDGE_READY_STATUS || (view.status === 'blocked' && view.blockedReason === BROWSER_TRANSPORT_NOTICE);
    if (this.closed || !readable || !binding || binding.threadId !== threadId || !sameOperationBinding(operation?.binding, binding)) throw new Error(CHATGPT_SETUP_MESSAGE);
    if ([...this.pending.values()].some(owner => sameOperationBinding(owner.binding, binding)) || this.preparing.has(binding.epoch))
      throw new Error('The selected ChatGPT conversation is already replying');
    if (signal?.aborted) throw new Error('Browser reply cancelled');
    if (operation.outcome === OPERATION_OUTCOMES.completed) return { outcome: 'completed', operationId, text: this.history(operation.completion.text) };
    if (![OPERATION_OUTCOMES.accepted, OPERATION_OUTCOMES.uncertain, OPERATION_OUTCOMES.dispatched].includes(operation.outcome)) throw new Error('This saved operation cannot be resumed');
    let reject;
    const completion = new Promise((resolve, no) => { reject = no; this.pending.set(operationId, { id: operationId, binding, resolve, reject: no, onProgress }); });
    void completion.catch(() => {});
    const abort = () => { void this.cancelBinding(binding).catch(reject); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      // Observation only. Recovery cannot re-enqueue, dispatch, or launch native action transports.
      const current = await this.store.get(operationId);
      if (current.outcome === OPERATION_OUTCOMES.completed) this.deliveryEvent({ type: 'completed', operationId, binding, completion: current.completion });
      return await completion;
    } finally { signal?.removeEventListener('abort', abort); this.pending.delete(operationId); }
  }
  async deliveryEvent(event) {
    if (event.type === 'stop-confirmed' || event.type === 'stop-uncertain') {
      const stop = [...this.stops.values()].find(item => sameOperationBinding(item.binding, event.binding));
      if (sameOperationBinding(stop?.binding, event.binding)) {
        stop.phase = event.type === 'stop-confirmed' ? STOP_PHASES.confirmed : STOP_PHASES.uncertain;
        this.onEvent(event);
      }
      return;
    }
    const owner = this.pending.get(event.operationId);
    if (!sameOperationBinding(event.binding, this.view().binding)) return;
    if (owner && sameOperationBinding(owner.binding, event.binding)) {
      owner.clearTimer?.();
      if (event.type === 'progress') owner.onProgress?.({ ...event.progress, text: this.history(event.progress.text) });
      if (event.type === 'completed') owner.resolve({ outcome: 'completed', text: this.history(event.completion.text), operationId: event.operationId });
      if (event.type === 'blocked') {
        const sent = event.reason === BROWSER_TRANSPORT_NOTICE && Boolean((await this.store.get(event.operationId))?.dispatchedAt);
        if (!sent) owner.reject(new Error(event.reason === BROWSER_TRANSPORT_NOTICE
          ? 'ChatGPT disconnected before your message was sent. Open ChatGPT, then send your message again.'
          : `ChatGPT reported ${event.reason}. Resolve it in the selected chat before explicitly resuming. No fallback or automatic retry was started.`));
      }
      if (event.type === 'rejected' || event.type === 'uncertain') {
        const known = APP_MENTION_ERRORS[event.reason];
        const message = known ?? SEND_REJECTION_MESSAGES[event.reason] ?? (event.type === 'uncertain'
          ? 'ChatGPT delivery could not be confirmed. The message may have been sent and will not be sent again.'
          : 'ChatGPT did not accept this message. Check its editor and connection before trying again.');
        const error = new Error(message);
        if (event.type === 'rejected' && known) { error.code = APP_TAG_REJECTION_CODE; error.reason = event.reason; }
        error.reason = event.reason; owner.reject(error);
      }
    }
    if (event.type !== 'progress') await this.refreshRecoverable(); // Includes observation-only finals after the active caller has already ended.
    this.onEvent(event);
  }
  async cancel(threadId) {
    const owners = [...this.pending.values()].filter(owner => owner.binding.threadId === threadId);
    const current = this.view().binding;
    const bindings = [...new Map(owners.map(owner => [owner.binding.epoch, owner.binding])).values()];
    if (!bindings.length && current?.threadId === threadId) bindings.push(current);
    bindings.sort((left, right) => Number(sameOperationBinding(right, current)) - Number(sameOperationBinding(left, current)));
    if (!bindings.length) return false;
    const results = await Promise.allSettled(bindings.map(binding => this.cancelBinding(binding, owners.filter(owner => sameOperationBinding(owner.binding, binding)))));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return results.some(result => result.value === true);
  }
  async cancelBinding(binding, owners = [...this.pending.values()].filter(owner => sameOperationBinding(owner.binding, binding))) {
    if (!binding || !binding.threadId) return false;
    const key = `${binding.threadId}:${binding.epoch}`;
    if (this.cancelling.has(key)) return this.cancelling.get(key);
    const stopping = (async () => {
      try {
        await this.delivery.stop(binding);
        const command = await this.store.stopCommand(binding);
        this.stops.set(stopKey(binding), { binding, phase: command?.phase ?? STOP_PHASES.confirmed });
        await this.refreshRecoverable();
        this.onEvent({ type: 'stopped', binding });
        await this.onCancel(binding);
      } finally {
        for (const owner of owners) owner.reject(new Error('Browser reply cancelled by user'));
      }
      return true;
    })();
    this.cancelling.set(key, stopping);
    try { return await stopping; } finally { this.cancelling.delete(key); }
  }
  async waitForStop(binding, timeoutMs = OBSERVATION_MAX_AGE_MS) {
    const deadline = Date.now() + timeoutMs;
    do {
      const command = await this.store.stopCommand(binding);
      if (!command || command.phase === STOP_PHASES.confirmed) return true;
      if (Date.now() >= deadline) return false;
      await pause(Math.min(SEND_READY_POLL_MS, Math.max(1, deadline - Date.now())));
    } while (true);
  }
  async close() {
    this.closed = true;
    const results = await Promise.allSettled([...new Set([...this.pending.values()].map(owner => owner.binding.threadId))].map(id => this.cancel(id)));
    await Promise.all([...this.stops.values()].map(stop => this.waitForStop(stop.binding)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}
