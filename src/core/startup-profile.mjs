import { performance } from 'node:perf_hooks';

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
  }
  finish(kind, name, started, status) {
    if (!PROFILE_KINDS.includes(kind)) throw new Error(`Unknown startup profile kind "${kind}". Add it to PROFILE_KINDS deliberately.`);
    const key = `${kind}:${name}`;
    this.records.set(key, { kind, name, durationMs: Math.max(0, this.now() - started), status, recordedAt: this.wallNow() });
    this.evict(kind);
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
  clear() { this.records.clear(); }
  snapshot() {
    const at = this.wallNow();
    return [...this.records.values()].map(record => ({ ...record, stale: at - record.recordedAt > PROFILE_STALE_MS }))
      .sort((a, b) => b.durationMs - a.durationMs);
  }
  format() {
    const records = this.snapshot();
    return `Startup timings (ms): ${records.length ? records.map(record => `${record.kind} ${record.name} ${record.durationMs.toFixed(PROFILE_DECIMALS)} ms (${record.status}${record.stale ? '; stale, refreshed after a reload' : ''}; ${record.kind === 'plugin' ? `/mcp disable ${record.name}` : 'Plugins → Skills → Disable'})`).join(' · ') : 'no components measured yet'}`;
  }
}

export const startupProfile = new StartupProfile();
