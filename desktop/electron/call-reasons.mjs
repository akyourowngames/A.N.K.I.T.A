import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CALL_REASON_EVENT, CALL_RULE_PROPOSAL_EVENT, CALL_REASON_LIMITS, CALL_REASON_URGENCIES, CALL_REASON_ACTIONS,
} from '../shared/call-reason.mjs';
import { callPolicy, policyState } from '../../src/automation/call-policy.mjs';
import { inQuietHours, localClock } from '../../src/automation/notify.mjs';
import { cronFire } from '../../src/automation/cron.mjs';
import { checkWatch } from '../../src/automation/watcher.mjs';
import { isFinalTaskStatus } from '../shared/background-task.mjs';

const RULES_VERSION = 1;
const TICK_MS = 30_000; // Milliseconds between schedule/snooze/held sweeps.
const CATCH_UP_MS = 30 * 60_000; // A missed accountability call older than this is skipped.
const FINAL_FAILED = new Set(['failed', 'cancelled', 'timeout', 'budget_exceeded', 'rejected', 'interrupted']);
const RULE_KINDS = new Set(['job-end', 'job-failed', 'job-approval', 'task-end', 'task-error', 'schedule', 'approval', 'watch-change']);
const WATCH_MIN_MINUTES = 5; // A watch rule never polls faster than this.
const MINUTE_MS = 60_000;

const text = (value, limit) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
const render = (template, values) => text(template, CALL_REASON_LIMITS.REASON_CHARS)
  .replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
const iso = value => new Date(value).toISOString();

function cleanChips(value) {
  return (Array.isArray(value) ? value : [])
    .map(chip => ({ kind: text(chip?.kind, 16) || 'info', text: text(chip?.text, CALL_REASON_LIMITS.CHIP_CHARS) }))
    .filter(chip => chip.text)
    .slice(0, CALL_REASON_LIMITS.CHIPS);
}

function normalizeRule(value) {
  if (!value || typeof value !== 'object') return null;
  const trigger = value.trigger && typeof value.trigger === 'object' ? value.trigger : {};
  if (!RULE_KINDS.has(trigger.kind)) return null;
  const urgency = CALL_REASON_URGENCIES.includes(value.urgency) ? value.urgency : 'silent';
  const cooldown = Number(value.cooldownMinutes);
  return {
    id: typeof value.id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value.id) ? value.id : randomUUID(),
    name: text(value.name, 80) || 'Ankita call rule',
    enabled: value.enabled !== false,
    createdAt: Number.isFinite(Date.parse(value.createdAt)) ? value.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    trigger: {
      kind: trigger.kind,
      routineId: text(trigger.routineId, 64) || null,
      toolName: text(trigger.toolName, 80) || null,
      threadId: text(trigger.threadId, 64) || null,
      cron: text(trigger.cron, 80) || null,
      at: Number.isFinite(Date.parse(trigger.at)) ? new Date(trigger.at).toISOString() : null,
      url: /^https:\/\//i.test(String(trigger.url || '')) ? text(trigger.url, 500) : null,
      regex: text(trigger.regex, 200) || null,
      selector: text(trigger.selector, 200) || null,
      everyMinutes: Number.isFinite(Number(trigger.everyMinutes)) ? Math.max(WATCH_MIN_MINUTES, Math.min(1440, Number(trigger.everyMinutes))) : 15,
      minDurationMinutes: Number.isFinite(Number(trigger.minDurationMinutes)) ? Math.max(0, Number(trigger.minDurationMinutes)) : 10,
    },
    urgency,
    userConfirmedUrgent: value.userConfirmedUrgent === true,
    allowedAtNight: value.allowedAtNight === true,
    cooldownMinutes: Number.isFinite(cooldown) ? Math.min(1440, Math.max(0, cooldown)) : CALL_REASON_LIMITS.RULE_COOLDOWN_MINUTES,
    reasonTemplate: text(value.reasonTemplate, CALL_REASON_LIMITS.REASON_CHARS),
    scope: { threadId: text(value.scope?.threadId, 64) || null, projectId: text(value.scope?.projectId, 64) || null },
    history: {
      rings: Math.max(0, Number(value.history?.rings) || 0), cards: Math.max(0, Number(value.history?.cards) || 0),
      answered: Math.max(0, Number(value.history?.answered) || 0), dismissed: Math.max(0, Number(value.history?.dismissed) || 0),
      lastAt: Number.isFinite(Date.parse(value.history?.lastAt)) ? value.history.lastAt : null,
    },
    mutedAt: null,
    proposedAt: Number.isFinite(Date.parse(value.proposedAt)) ? value.proposedAt : null,
    proposedBy: value.proposedBy === 'model' ? 'model' : 'user',
  };
}

/**
 * Owns call rules, reason objects, restraint state and delivery. Rules are the
 * durable source of truth; reasons are live for a day. Every alert decision is
 * delegated to the pure callPolicy so caps and quiet hours stay testable.
 */
export class CallReasons {
  constructor({ engine, calls = null, push = null, presence = null, configDir, emit = () => {}, now = Date.now, ids = randomUUID, tickMs = TICK_MS, watchCheck = checkWatch } = {}) {
    this.engine = engine;
    this.callsOf = typeof calls === 'function' ? calls : () => calls;
    this.pushOf = typeof push === 'function' ? push : () => push;
    this.presence = presence;
    this.directory = configDir;
    this.rulesFile = path.join(configDir, 'call-rules.json');
    this.stateFile = path.join(configDir, 'call-reasons-state.json');
    this.emit = emit;
    this.now = now;
    this.ids = ids;
    this.tickMs = tickMs;
    this.rules = [];
    this.proposals = [];
    this.reasons = new Map();
    this.state = policyState();
    this.unsubscribe = null;
    this.timer = null;
    this.writeTail = Promise.resolve();
    this.lastSchedule = new Map();
    this.watchState = {};
    this.watchCheck = watchCheck;
    this.activeCall = null;
    this.#load();
  }

  attach() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.engine?.onEvent?.(event => this.handle(event)) || null;
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    this.timer.unref?.();
  }

  close() {
    try { this.unsubscribe?.(); } catch {}
    if (this.timer) clearInterval(this.timer);
    this.timer = null; this.unsubscribe = null;
  }

  #load() {
    try {
      const rules = JSON.parse(fs.readFileSync(this.rulesFile, 'utf8'));
      const all = Array.isArray(rules?.rules) ? rules.rules.map(normalizeRule).filter(Boolean) : [];
      this.rules = all.filter(rule => !rule.proposedAt);
      this.proposals = all.filter(rule => rule.proposedAt).slice(-CALL_REASON_LIMITS.PROPOSALS_MAX);
      this.watchState = rules?.watches && typeof rules.watches === 'object' && !Array.isArray(rules.watches) ? rules.watches : {};
    } catch { this.rules = []; this.proposals = []; this.watchState = {}; }
    try { this.state = policyState(JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))); } catch { this.state = policyState(); }
  }

  #write(file, data) {
    fs.mkdirSync(this.directory, { recursive: true });
    const body = JSON.stringify(data);
    const temp = `${file}.${process.pid}.tmp`;
    this.writeTail = this.writeTail.then(() => {
      fs.writeFileSync(temp, body, { mode: 0o600 });
      fs.renameSync(temp, file);
    }).catch(() => {});
    return this.writeTail;
  }
  #saveRules() { return this.#write(this.rulesFile, { version: RULES_VERSION, rules: [...this.rules, ...this.proposals], watches: this.watchState }); }
  #saveState() { return this.#write(this.stateFile, this.state); }

  get quietHours() { return text(this.engine?.config?.quietHours, 20); }
  get timeZone() { return text(this.engine?.config?.timeZone, 64) || undefined; }
  get presenceState() { return this.presence?.state === 'away' ? 'away' : 'present'; }
  get mode() {
    const mode = this.engine?.config?.permissionMode;
    return mode === 'full' || mode === 'auto' || mode === 'ask' ? mode : 'ask';
  }

  covers(kind) {
    if (kind === 'approval') return this.rules.some(rule => rule.enabled && rule.trigger.kind === 'approval');
    if (kind === 'job-alert') return this.rules.some(rule => rule.enabled && ['job-end', 'job-failed', 'job-approval'].includes(rule.trigger.kind));
    return false; // No rule type owns passive turn-end notices yet.
  }

  /** Engine events → reason drafts. Public so tests can drive it directly. */
  handle(event) {
    if (!event || typeof event.type !== 'string') return;
    if (event.type === 'routine-failed') this.#job(event, 'job-failed');
    else if (event.type === 'routine-run-end' && event.status === 'ok') this.#job(event, 'job-end');
    else if (event.type === 'approval-request') this.#approval(event);
    else if (event.type === 'approval-resolved' || event.type === 'routine-approval-ended') this.#resolveApproval(event.requestId);
    else if (event.type === 'task-end' && isFinalTaskStatus(event.status)) this.#task(event);
  }

  #matching(kind, { routineId = null, threadId = null, toolName = null } = {}) {
    return this.rules.filter(rule => rule.enabled && rule.trigger.kind === kind
      && (!rule.trigger.routineId || rule.trigger.routineId === routineId)
      && (!rule.trigger.threadId || rule.trigger.threadId === threadId)
      && (!rule.trigger.toolName || rule.trigger.toolName === toolName));
  }

  #job(event, kind) {
    for (const rule of this.#matching(kind, { routineId: event.routineId, threadId: event.threadId })) {
      const name = text(event.name || event.routineId, 60);
      const failed = kind === 'job-failed';
      this.#offer(rule, {
        source: 'job', threadId: event.threadId || null, routineId: event.routineId, runId: event.runId || null,
        reason: rule.reasonTemplate ? render(rule.reasonTemplate, { name, status: event.status || '' }) : (failed ? `Job failed: ${name}` : `Job finished: ${name}`),
        detail: text(event.text || event.status || '', CALL_REASON_LIMITS.DETAIL_CHARS),
        chips: [{ kind: 'job', text: name }, ...(event.status ? [{ kind: 'wait', text: event.status }] : [])],
        key: `${rule.id}:${event.routineId}:${failed ? 'failed' : 'end'}:${event.runId || ''}`,
      });
    }
  }

  #task(event) {
    const failed = FINAL_FAILED.has(event.status);
    for (const rule of this.#matching(failed ? 'task-error' : 'task-end', { threadId: event.threadId })) {
      const duration = Number(event.durationMs) || 0;
      if (!failed && duration < (rule.trigger.minDurationMinutes || 0) * MINUTE_MS) continue;
      const label = text(event.label || 'Background task', 60);
      this.#offer(rule, {
        source: 'task', threadId: event.threadId || null, taskLabel: label,
        reason: rule.reasonTemplate ? render(rule.reasonTemplate, { name: label, status: event.status || '' }) : (failed ? `Task failed: ${label}` : `Task finished: ${label}`),
        detail: text(event.error || event.tail || event.status || '', CALL_REASON_LIMITS.DETAIL_CHARS),
        chips: [{ kind: 'task', text: label }, { kind: 'wait', text: Math.round(duration / MINUTE_MS) + ' min' }],
        key: `${rule.id}:${event.taskId}:${event.status}`,
      });
    }
  }

  #approval(event) {
    const routine = Boolean(event.routineId);
    for (const rule of this.#matching(routine ? 'job-approval' : 'approval', { routineId: event.routineId, threadId: event.threadId, toolName: event.toolName })) {
      this.#offer(rule, {
        source: 'approval', threadId: event.threadId || null, requestId: event.requestId, routineId: event.routineId || null,
        reason: rule.reasonTemplate ? render(rule.reasonTemplate, { name: text(event.toolName, 40), status: 'approval' }) : `Approval needed: ${text(event.toolName, 40)}`,
        detail: text(event.detail, CALL_REASON_LIMITS.DETAIL_CHARS),
        chips: [{ kind: 'project', text: text(event.toolName, CALL_REASON_LIMITS.CHIP_CHARS) }],
        actions: ['approve', 'decline', 'snooze', 'text'],
        key: `${rule.id}:approval:${event.requestId}`,
      });
    }
  }

  #taskActions() { return ['decline', 'snooze', 'text']; }

  #offer(rule, draft) {
    const decision = callPolicy({
      rule, urgency: rule.urgency, key: draft.key, state: this.state, now: new Date(this.now()),
      timeZone: this.timeZone, quietHours: this.quietHours, presence: this.presenceState,
      item: { id: this.ids(), ruleId: rule.id, reason: draft.reason },
    });
    this.state = decision.state;
    void this.#saveState();
    if (decision.action === 'drop' || decision.action === 'hold') return null;
    const reason = {
      id: this.ids(), ruleId: rule.id, at: new Date(this.now()).toISOString(), source: draft.source,
      threadId: draft.threadId || null, projectId: rule.scope.projectId || null,
      reason: text(draft.reason, CALL_REASON_LIMITS.REASON_CHARS), detail: text(draft.detail, CALL_REASON_LIMITS.DETAIL_CHARS),
      urgency: rule.urgency, chips: cleanChips(draft.chips), window: null,
      requestId: draft.requestId || null, runId: draft.runId || null, routineId: draft.routineId || null,
      taskLabel: draft.taskLabel || null, key: draft.key,
      actions: draft.actions || (draft.requestId ? ['approve', 'decline', 'snooze', 'text'] : this.#taskActions()),
      callId: null, delivery: decision.action === 'ring' ? 'ring' : 'card',
      resolution: null, resolvedAt: null, expiresAt: new Date(this.now() + CALL_REASON_LIMITS.RTTL_MS).toISOString(),
      rearmAt: null, attempts: 0,
    };
    return this.#deliver(reason, decision.action);
  }

  #deliver(reason, action) {
    const calls = this.callsOf();
    const current = calls?.viewerState?.();
    const canRing = action === 'ring' && current?.phase === 'idle';
    if (canRing) {
      try {
        const started = calls.start({
          threadId: reason.threadId || '', message: reason.reason,
          source: reason.window ? 'screen' : 'camera', device: reason.window || '',
          reason: this.view(reason), ringTtlMs: reason.urgency === 'urgent' ? CALL_REASON_LIMITS.RING_TTL_URGENT_MS : CALL_REASON_LIMITS.RING_TTL_MS,
        });
        reason.callId = started?.id || null;
        reason.delivery = 'ring';
        this.#remember(reason);
        this.emit({ type: CALL_REASON_EVENT, reason: this.view(reason) });
        return reason;
      } catch { /* No paired phone or busy call falls through to a card. */ }
    }
    reason.delivery = 'card';
    this.#remember(reason);
    this.emit({ type: CALL_REASON_EVENT, reason: this.view(reason) });
    if (this.presenceState === 'away') {
      try { this.pushOf()?.notifyCards?.([this.view(reason)]); } catch { /* Push is best effort. */ }
    }
    return reason;
  }

  #remember(reason) {
    this.reasons.set(reason.id, reason);
    const open = [...this.reasons.values()].filter(item => !item.resolution);
    for (const stale of open.slice(0, Math.max(0, open.length - CALL_REASON_LIMITS.REASONS_KEEP))) this.reasons.delete(stale.id);
    const rule = this.rules.find(item => item.id === reason.ruleId);
    if (rule) {
      const stamp = new Date(this.now()).toISOString();
      rule.history.lastAt = stamp;
      if (reason.delivery === 'ring') rule.history.rings += 1; else rule.history.cards += 1;
      void this.#saveRules();
    }
  }

  async tick() {
    const time = this.now();
    this.#sweep(time);
    this.#releaseHeld();
    this.#snoozes(time);
    this.#schedules(time);
    await this.#watches(time);
  }

  #sweep(time) {
    for (const reason of [...this.reasons.values()]) {
      if (!reason.resolution && Date.parse(reason.expiresAt) <= time) {
        reason.resolution = 'expired'; reason.resolvedAt = new Date(time).toISOString();
        this.emit({ type: CALL_REASON_EVENT, reason: null, cleared: reason.id });
      }
    }
  }

  #releaseHeld() {
    if (!this.state.held.length || inQuietHours(this.quietHours, new Date(this.now()), this.timeZone)) return;
    const held = [...this.state.held];
    this.state = { ...this.state, held: [] };
    void this.#saveState();
    for (const item of held) {
      const rule = this.rules.find(entry => entry.id === item.ruleId);
      if (rule) this.#offer(rule, { source: 'job', reason: item.reason, detail: '', chips: [], key: `held:${item.id}`, threadId: rule.scope.threadId });
    }
  }

  #snoozes() {
    for (const reason of this.reasons.values()) {
      if (reason.resolution || !reason.rearmAt || Date.parse(reason.rearmAt) > this.now()) continue;
      reason.rearmAt = null; reason.attempts += 1;
      if (reason.attempts > 1) reason.urgency = 'silent';
      this.#deliver(reason, callPolicy({ rule: this.rules.find(rule => rule.id === reason.ruleId), urgency: reason.urgency, key: '', state: this.state, now: new Date(this.now()), timeZone: this.timeZone, quietHours: this.quietHours, presence: this.presenceState }).action === 'ring' ? 'ring' : 'card');
    }
  }

  #schedules(time) {
    for (const rule of this.rules.filter(entry => entry.enabled && entry.trigger.kind === 'schedule')) {
      const anchor = Date.parse(rule.history.lastAt || '') || Date.parse(rule.createdAt) || time - MINUTE_MS;
      if (anchor > time) continue;
      const due = rule.trigger.at
        ? Date.parse(rule.trigger.at) > anchor && Date.parse(rule.trigger.at) <= time
        : rule.trigger.cron ? cronFire(rule.trigger.cron, new Date(Math.max(anchor, time - CATCH_UP_MS)), this.timeZone).getTime() <= time : false;
      if (!due) continue;
      const day = localClock(new Date(time), this.timeZone).date;
      this.#offer(rule, {
        source: 'schedule', threadId: rule.scope.threadId, reason: rule.reasonTemplate || rule.name, detail: '', chips: [{ kind: 'wait', text: day }],
        key: `${rule.id}:${day}`, actions: ['decline', 'snooze', 'text'],
      });
    }
  }

  async #watches(time) {
    for (const rule of this.rules.filter(entry => entry.enabled && entry.trigger.kind === 'watch-change' && entry.trigger.url)) {
      const state = this.watchState[rule.id] || {};
      const interval = Math.max(WATCH_MIN_MINUTES, Number(rule.trigger.everyMinutes) || 15) * MINUTE_MS;
      if (state.checkedAt && time - Date.parse(state.checkedAt) < interval) continue;
      state.checkedAt = new Date(time).toISOString();
      let result;
      try { result = await this.watchCheck({ url: rule.trigger.url, regex: rule.trigger.regex || '', selector: rule.trigger.selector || '' }); }
      catch { this.watchState[rule.id] = state; continue; }
      if (!result || result.error || !result.digest) { this.watchState[rule.id] = state; void this.#saveRules(); continue; }
      const firstObservation = !state.digest;
      if (!firstObservation && result.digest !== state.digest && result.digest !== state.alertedDigest) {
        state.alertedDigest = result.digest;
        this.#offer(rule, {
          source: 'watch', threadId: rule.scope.threadId,
          reason: rule.reasonTemplate ? render(rule.reasonTemplate, { name: rule.name, status: 'changed' }) : `Changed: ${rule.name}`,
          detail: text(result.value ?? '', CALL_REASON_LIMITS.DETAIL_CHARS),
          chips: [{ kind: 'project', text: text(rule.name, CALL_REASON_LIMITS.CHIP_CHARS) }],
          key: `${rule.id}:watch:${result.digest}`,
        });
      }
      state.digest = result.digest;
      this.watchState[rule.id] = state;
      void this.#saveRules();
    }
  }

  /** Track reason-call lifetime so a connected call can leave one honest line. */
  onCallEvent(event) {
    if (!event || event.type !== 'call-state') return;
    const call = event.call && typeof event.call === 'object' ? event.call : {};
    if (call.phase === 'ringing' && call.reason && typeof call.reason.id === 'string') {
      this.activeCall = { callId: call.id, reasonId: call.reason.id, answeredAt: null };
      return;
    }
    if (!this.activeCall) return;
    if (call.phase === 'active' && call.id === this.activeCall.callId) { this.activeCall.answeredAt = this.now(); return; }
    if (call.phase === 'idle') {
      const active = this.activeCall;
      this.activeCall = null;
      if (active.answeredAt) this.#summarize(active, event.endedReason);
    }
  }

  #summarize(active, endedReason) {
    const reason = this.reasons.get(active.reasonId);
    const seconds = Math.max(0, Math.round((this.now() - active.answeredAt) / 1000));
    const spoke = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60 ? ` ${seconds % 60}s` : ''}`;
    const outcome = reason?.resolution ? `Outcome: ${reason.resolution}.` : 'Reason stayed open.';
    const ending = endedReason && endedReason !== 'ended' && endedReason !== 'phone-ended' ? ` Call ended: ${endedReason}.` : '';
    const line = `Reason call about "${reason?.reason || 'an update'}" — answered, spoke ${spoke}. ${outcome}${ending}`
      .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 400);
    try { this.engine?.assistant?.()?.memorySave?.({ text: line, kind: 'fact' }); } catch { /* Memory is best effort. */ }
  }

  /** Ring the phone for one card at the user's explicit request. */
  ring(reasonId) {
    const reason = this.reasons.get(reasonId);
    if (!reason || reason.resolution) return { status: 'not-found' };
    const calls = this.callsOf();
    if (calls?.viewerState?.().phase !== 'idle') return { status: 'busy' };
    try {
      const started = calls.start({
        threadId: reason.threadId || '', message: reason.reason, source: reason.window ? 'screen' : 'camera',
        device: reason.window || '', reason: this.view(reason), ringTtlMs: reason.urgency === 'urgent' ? CALL_REASON_LIMITS.RING_TTL_URGENT_MS : CALL_REASON_LIMITS.RING_TTL_MS,
      });
      reason.callId = started?.id || null; reason.delivery = 'ring';
      this.#remember(reason);
      this.emit({ type: CALL_REASON_EVENT, reason: this.view(reason) });
      return { status: 'ringing', reason: this.view(reason) };
    } catch { return { status: 'unavailable' }; }
  }

  /** Resolve a reason from the phone or the island. */
  async act(reasonId, action) {
    if (action === CALL_REASON_ACTIONS.acceptRule || action === CALL_REASON_ACTIONS.skipRule) return this.#proposalAction(reasonId, action);
    const reason = this.reasons.get(reasonId);
    if (!reason) return { status: 'not-found' };
    if (reason.resolution) return { status: 'conflict', reason: this.view(reason) };
    if (action === CALL_REASON_ACTIONS.muteRule) {
      if (reason.ruleId) this.#muteRule(reason.ruleId);
      return { status: 'resolved', reason: this.view(reason) };
    }
    if (!['approve', 'decline', 'snooze', 'text'].includes(action)) return { status: 'invalid' };
    if (reason.requestId && (action === 'approve' || action === 'decline')) {
      const accepted = this.engine?.respondApproval?.(reason.requestId, action === 'approve');
      if (accepted === false) return { status: 'conflict', reason: this.view(reason) };
      reason.resolution = action === 'approve' ? 'approved' : 'declined';
      const rule = this.rules.find(item => item.id === reason.ruleId);
      if (rule) { rule.history.answered += action === 'approve' ? 1 : 0; rule.history.dismissed += action === 'decline' ? 1 : 0; void this.#saveRules(); }
    } else if (action === 'snooze') {
      reason.rearmAt = new Date(this.now() + CALL_REASON_LIMITS.SNOOZE_MS).toISOString();
      reason.resolution = null;
    } else {
      reason.resolution = action === 'approve' ? 'approved' : action === 'decline' ? 'declined' : 'text';
    }
    if (reason.resolution) reason.resolvedAt = new Date(this.now()).toISOString();
    const calls = this.callsOf();
    if (reason.callId && calls?.viewerState?.().id === reason.callId) await calls.end('reason-' + action).catch(() => {});
    this.emit({ type: CALL_REASON_EVENT, reason: reason.resolution ? null : this.view(reason), cleared: reason.resolution ? reason.id : undefined });
    return { status: 'resolved', reason: this.view(reason) };
  }

  #muteRule(ruleId) {
    const rule = this.rules.find(item => item.id === ruleId);
    if (!rule) return;
    rule.enabled = false; rule.mutedAt = new Date(this.now()).toISOString();
    for (const reason of this.reasons.values()) {
      if (reason.ruleId === ruleId && !reason.resolution) { reason.resolution = 'muted'; reason.resolvedAt = rule.mutedAt; }
    }
    void this.#saveRules();
    this.emit({ type: CALL_REASON_EVENT, reason: null, cleared: ruleId });
  }

  #resolveApproval(requestId) {
    if (!requestId) return;
    for (const reason of this.reasons.values()) {
      if (reason.requestId !== requestId || reason.resolution) continue;
      reason.resolution = 'expired'; reason.resolvedAt = new Date(this.now()).toISOString();
      this.emit({ type: CALL_REASON_EVENT, reason: null, cleared: reason.id });
    }
  }

  #proposalAction(ruleId, action) {
    const index = this.proposals.findIndex(rule => rule.id === ruleId);
    if (index < 0) return { status: 'not-found' };
    const [proposal] = this.proposals.splice(index, 1);
    if (action === CALL_REASON_ACTIONS.acceptRule) {
      if (this.rules.length >= CALL_REASON_LIMITS.RULES_MAX) return { status: 'conflict' };
      proposal.proposedAt = null; proposal.enabled = true;
      this.rules.push(proposal);
      this.emit({ type: CALL_RULE_PROPOSAL_EVENT, rule: null, cleared: ruleId });
    } else {
      this.emit({ type: CALL_RULE_PROPOSAL_EVENT, rule: null, cleared: ruleId });
    }
    void this.#saveRules();
    return { status: 'resolved', rule: proposal };
  }

  saveRule(input, { by = 'user' } = {}) {
    const rule = normalizeRule({ ...input, proposedBy: by });
    if (!rule) throw new Error('That call rule is not valid.');
    rule.createdAt = Number.isFinite(Date.parse(input?.createdAt)) ? input.createdAt : new Date(this.now()).toISOString();
    const existing = this.rules.find(item => item.id === rule.id);
    if (existing) {
      Object.assign(existing, { ...rule, id: existing.id, createdAt: existing.createdAt, history: existing.history });
      void this.#saveRules();
      return this.ruleView(existing);
    }
    if (this.rules.length >= CALL_REASON_LIMITS.RULES_MAX) throw new Error('Too many call rules.');
    const needsReview = by === 'model' && (this.mode === 'ask'
      || rule.urgency === 'urgent' && !rule.userConfirmedUrgent
      || rule.allowedAtNight);
    if (by === 'model' && rule.urgency === 'urgent' && !rule.userConfirmedUrgent) rule.urgency = 'normal';
    if (needsReview) {
      rule.proposedAt = new Date(this.now()).toISOString(); rule.enabled = false;
      this.proposals = [...this.proposals, rule].slice(-CALL_REASON_LIMITS.PROPOSALS_MAX);
      void this.#saveRules();
      this.emit({ type: CALL_RULE_PROPOSAL_EVENT, rule: this.ruleView(rule) });
      return this.ruleView(rule);
    }
    this.rules.push(rule);
    void this.#saveRules();
    return this.ruleView(rule);
  }

  removeRule(ruleId) {
    const before = this.rules.length + this.proposals.length;
    this.rules = this.rules.filter(rule => rule.id !== ruleId);
    this.proposals = this.proposals.filter(rule => rule.id !== ruleId);
    if (this.rules.length + this.proposals.length === before) return false;
    void this.#saveRules();
    return true;
  }

  view(reason) {
    return reason && {
      id: reason.id, reason: reason.reason, detail: reason.detail, urgency: reason.urgency, source: reason.source,
      projectId: reason.projectId, threadId: reason.threadId, chips: reason.chips, actions: reason.actions,
      delivery: reason.delivery, at: reason.at, expiresAt: reason.expiresAt, resolution: reason.resolution,
      rearmAt: reason.rearmAt,
    };
  }

  ruleView(rule) {
    return rule && {
      id: rule.id, name: rule.name, enabled: rule.enabled, trigger: { ...rule.trigger }, urgency: rule.urgency,
      userConfirmedUrgent: rule.userConfirmedUrgent, allowedAtNight: rule.allowedAtNight,
      cooldownMinutes: rule.cooldownMinutes, reasonTemplate: rule.reasonTemplate, history: { ...rule.history },
      mutedAt: rule.mutedAt, proposedAt: rule.proposedAt, proposedBy: rule.proposedBy,
    };
  }

  list() { return [...this.reasons.values()].filter(reason => !reason.resolution).map(reason => this.view(reason)); }
  listRules() { return this.rules.map(rule => this.ruleView(rule)); }
  listProposals() { return this.proposals.map(rule => this.ruleView(rule)); }

  stateView() {
    const day = localClock(new Date(this.now()), this.timeZone).date;
    const spent = this.state.day === day ? this.state.spent : { normal: 0, urgent: 0 };
    return {
      presence: this.presenceState, quietHours: this.quietHours, day,
      spent, caps: CALL_REASON_LIMITS.CAPS, held: this.state.held.length,
      rulesEnabled: this.rules.filter(rule => rule.enabled).length,
      mode: this.mode,
    };
  }
}
