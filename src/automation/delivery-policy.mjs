// Shared primitives for proactive delivery budgets. Kept pure so both the
// heartbeat policy and the call-reason policy roll days and prune keys the
// same way; the heartbeat's full result is frozen by tests.

/** A local-day rollover restores the daily budget. */
export function rollDay(state, day) {
  return { day, sent: state?.day === day ? state.sent : 0 };
}

/** Recent entries inside the cooldown window, oldest first, bounded. */
export function recentWithin(recent, nowMs, cooldownMs, limit) {
  const cutoff = nowMs - Math.max(0, Number(cooldownMs) || 0);
  return (Array.isArray(recent) ? recent : []).filter(item => Date.parse(item.at) > cutoff).slice(-limit);
}

/** Per-tier counters for the current local day; zeros after a rollover. */
export function dayCounters(spent, day, stateDay) {
  const count = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
  return stateDay === day ? { normal: count(spent?.normal), urgent: count(spent?.urgent) } : { normal: 0, urgent: 0 };
}
