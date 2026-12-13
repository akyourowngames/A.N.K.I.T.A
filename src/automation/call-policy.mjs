// Whether one call reason may ring, becomes a quiet card, waits for quiet
// hours, or is dropped. Pure: the service owns persistence and delivery.
import { inQuietHours, localClock } from './notify.mjs';
import { dayCounters, recentWithin } from './delivery-policy.mjs';
import { CALL_REASON_LIMITS } from '../../desktop/shared/call-reason.mjs';

export const CALL_POLICY_REASONS = Object.freeze({
  RULE_DISABLED: 'rule-disabled', DUPLICATE: 'duplicate', COOLDOWN: 'cooldown',
  QUIET_HOURS: 'quiet-hours', NIGHT_SILENT: 'night-silent', DESK_CARD: 'desk-card',
  AWAY_CARD: 'away-card', CAP: 'cap', CAP_URGENT: 'cap-urgent', DEFAULT_CARD: 'default-card', RING: 'ring',
});

const MAX_KEYS = 100; // Dedupe fingerprints retained across the 12 h window.
const MINUTE_MS = 60_000;

/** Normalize persisted call policy state; unknown shapes fall back to empty. */
export function policyState(value = {}) {
  const record = value && typeof value === 'object' ? value : {};
  const spent = record.spent && typeof record.spent === 'object' ? record.spent : {};
  const keys = (Array.isArray(record.keys) ? record.keys : [])
    .filter(entry => entry && typeof entry.k === 'string' && Number.isFinite(Date.parse(entry.at)))
    .slice(-MAX_KEYS);
  const held = (Array.isArray(record.held) ? record.held : [])
    .filter(entry => entry && typeof entry.id === 'string')
    .slice(-CALL_REASON_LIMITS.HELD_MAX);
  return {
    version: 1,
    day: typeof record.day === 'string' ? record.day : '',
    spent: { normal: Math.max(0, Number(spent.normal) || 0), urgent: Math.max(0, Number(spent.urgent) || 0) },
    keys, held,
    lastCardAt: Number.isFinite(Number(record.lastCardAt)) ? Number(record.lastCardAt) : 0,
  };
}

export function callPolicy({
  rule, urgency = 'silent', key = '', state, now = new Date(), timeZone,
  quietHours = '', presence = 'away', caps = CALL_REASON_LIMITS.CAPS, item = {},
} = {}) {
  const time = now instanceof Date ? now : new Date(now);
  const base = policyState(state);
  const day = localClock(time, timeZone).date;
  const counts = dayCounters(base.spent, day, base.day);
  const fresh = recentWithin(base.keys.map(entry => ({ at: entry.at, key: entry.k })), time.getTime(), CALL_REASON_LIMITS.DEDUPE_MS, MAX_KEYS);
  const next = { ...base, day, spent: counts, keys: fresh.map(entry => ({ k: entry.key, at: entry.at })) };
  const stamp = time.toISOString();
  const decide = (action, reason) => {
    if (action === 'drop') return { action, reason, urgency, state: next };
    if (action === 'hold') {
      const held = [...next.held, {
        id: String(item.id || key || ''), ruleId: item.ruleId || rule?.id || null,
        reason: String(item.reason || '').slice(0, CALL_REASON_LIMITS.REASON_CHARS), urgency, at: stamp,
      }].slice(-CALL_REASON_LIMITS.HELD_MAX);
      // A held trigger is still the same situation; recording its key keeps the
      // next tick from appending a duplicate while quiet hours run.
      const keys = key ? [...next.keys, { k: key, at: stamp }].slice(-MAX_KEYS) : next.keys;
      return { action, reason, urgency, state: { ...next, held, keys } };
    }
    const spent = action === 'ring' ? { ...counts, [urgency]: counts[urgency] + 1 } : counts;
    const keys = key ? [...next.keys, { k: key, at: stamp }].slice(-MAX_KEYS) : next.keys;
    return { action, reason, urgency, state: { ...next, spent, keys, lastCardAt: action === 'card' ? time.getTime() : next.lastCardAt } };
  };

  if (!rule || rule.enabled === false) return decide('drop', CALL_POLICY_REASONS.RULE_DISABLED);
  if (key && next.keys.some(entry => entry.k === key)) return decide('drop', CALL_POLICY_REASONS.DUPLICATE);
  const lastAt = Date.parse(rule?.history?.lastAt || '');
  const cooldownMs = Math.max(0, Number(rule?.cooldownMinutes ?? CALL_REASON_LIMITS.RULE_COOLDOWN_MINUTES)) * MINUTE_MS;
  if (key && Number.isFinite(lastAt) && time.getTime() - lastAt < cooldownMs) return decide('drop', CALL_POLICY_REASONS.COOLDOWN);

  const quiet = inQuietHours(quietHours, time, timeZone);
  const urgent = urgency === 'urgent';
  const roomUrgent = () => counts.urgent < caps.urgent;
  const roomNormal = () => counts.normal < caps.normal;

  if (quiet && !urgent) return decide('hold', CALL_POLICY_REASONS.QUIET_HOURS);
  // A stale held failure at 07:00 is worse than an honest quiet card at 03:00.
  if (quiet && urgent && rule?.allowedAtNight !== true) return decide('card', CALL_POLICY_REASONS.NIGHT_SILENT);
  if (quiet && urgent) return roomUrgent() ? decide('ring', CALL_POLICY_REASONS.RING) : decide('card', CALL_POLICY_REASONS.CAP_URGENT);

  const present = presence !== 'away';
  if (present && !urgent) return decide('card', CALL_POLICY_REASONS.DESK_CARD);
  if (present) return roomUrgent() ? decide('ring', CALL_POLICY_REASONS.RING) : decide('card', CALL_POLICY_REASONS.CAP_URGENT);
  if (urgency === 'silent') return decide('card', CALL_POLICY_REASONS.AWAY_CARD);
  if (!urgent) return roomNormal() ? decide('ring', CALL_POLICY_REASONS.RING) : decide('card', CALL_POLICY_REASONS.CAP);
  return roomUrgent() ? decide('ring', CALL_POLICY_REASONS.RING) : decide('card', CALL_POLICY_REASONS.CAP_URGENT);
}
