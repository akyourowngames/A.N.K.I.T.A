import { performance } from 'node:perf_hooks';
import { since } from '../memory/projects.mjs';

const PROFILE_ENTRY_LIMIT = 256; // Global ceiling across every kind, so the whole report stays bounded.
const PROFILE_PER_KIND_LIMIT = 32; // Default cap per kind; a new call site cannot eat the table before anyone notices.
const PROFILE_DECIMALS = 1; // Millisecond display precision, not a timing threshold.
const PROFILE_STALE_MS = 10 * 60 * 1000; // Wall-clock age after which a cached number is marked stale, never dropped.

/** Every legitimate finish() call site; a typo must fail loudly, not become a third bucket. */
export const PROFILE_KINDS = Object.freeze(['plugin', 'skill']);

export class StartupProfile {
  constructor({ now = () => performance.now(), wallNow = () => Date.now(), limit = PROFILE_ENTRY_LIMIT,
    perKindLimit = PROFILE_PER_KIND_LIMIT, perKindLimits = {} } = {}) {
    this.now = now; this.wallNow = wallNow; this.limit = limit;
    this.perKindLimits = { ...Object.fromEntries(PROFILE_KINDS.map(kind => [kind, perKindLimit])), ...perKindLimits };
    this.records = new Map();
    this.firstUses = new Map(); // First tool call per name, kept apart from boot timings.
  }
  finish(kind, name, started, status) {
    if (!PROFILE_KINDS.includes(kind)) throw new Error(`Unknown startup profile kind "${kind}". Add it to PROFILE_KINDS deliberately.`);
    const key = `${kind}:${name}`;
    const durationMs = Math.max(0, this.now() - started);
    // The first measurement in this process is the cold baseline; later reloads
    // are warm. Both stay visible so a slow cold start is not hidden by a fast
    // warm number (and vice versa).
    const coldMs = this.records.get(key)?.coldMs ?? durationMs;
    this.records.set(key, { kind, name, durationMs, coldMs, status, recordedAt: this.wallNow() });
    this.evict(kind);
  }
  /** Latency of the first call of a tool in this process; later calls are ignored. */
  firstUse(name, started, status) {
    if (this.firstUses.has(name)) return;
    this.firstUses.set(name, { name, durationMs: Math.max(0, this.now() - started), status, recordedAt: this.wallNow() });
  }
  firstUseReport() {
    const rows = [...this.firstUses.values()].sort((a, b) => b.durationMs - a.durationMs);
    return `First tool call timings (ms): ${rows.length ? rows.map(row => `${row.name} ${row.durationMs.toFixed(PROFILE_DECIMALS)} ms (${row.status})`).join(' · ') : 'no tool calls measured yet'}`;
  }
  /** Keep the slowest records: a slow plugin must not be crowded out by a pile of fast entries. */
  evict(kind) {
    const ofKind = [...this.records.entries()].filter(([, record]) => record.kind === kind);
    const cap = this.perKindLimits[kind] ?? PROFILE_PER_KIND_LIMIT;
    for (let excess = ofKind.length - cap; excess > 0; excess--) {
      const [key] = ofKind.sort((a, b) => a[1].durationMs - b[1].durationMs || a[1].recordedAt - b[1].recordedAt)[0];
      this.records.delete(key); ofKind.shift();
    }
    while (this.records.size > this.limit) {
      const [key] = [...this.records.entries()].sort((a, b) => a[1].durationMs - b[1].durationMs || a[1].recordedAt - b[1].recordedAt)[0];
      this.records.delete(key);
    }
  }
  clear() { this.records.clear(); this.firstUses.clear(); }
  snapshot() {
    const at = this.wallNow();
    return [...this.records.values()].map(record => ({ ...record, stale: at - record.recordedAt > PROFILE_STALE_MS }))
      .sort((a, b) => b.durationMs - a.durationMs);
  }
  /** The report in pieces, so a UI can dim the stale rows. Joined together they are format(). */
  segments() {
    const at = this.wallNow();
    const records = this.snapshot();
    const heading = { text: `Startup timings (ms): ${records.length ? '' : 'no components measured yet'}`, stale: false };
    return [heading, ...records.flatMap((record, index) => [
      ...(index ? [{ text: ' · ', stale: false }] : []),
      { text: `${record.kind} ${record.name} ${record.durationMs.toFixed(PROFILE_DECIMALS)} ms, ${since(new Date(record.recordedAt).toISOString(), at)} (${record.status}${record.coldMs !== record.durationMs ? `; cold ${record.coldMs.toFixed(PROFILE_DECIMALS)} ms` : ''}${record.stale ? '; stale, refreshed after a reload' : ''}; ${record.kind === 'plugin' ? `/mcp disable ${record.name}` : 'Plugins → Skills → Disable'})`, stale: record.stale },
    ])];
  }
  format() { return this.segments().map(segment => segment.text).join(''); }
}

export const startupProfile = new StartupProfile();
