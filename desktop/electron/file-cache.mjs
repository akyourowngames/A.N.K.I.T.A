import fs from 'node:fs';

/**
 * Small main-process cache for JSON files that are read on UI hot paths.
 *
 * The desktop reads the same session, receipt, task and settings files many
 * times per action (Today, the island, the jobs panel, every thread load).
 * Reparsing them is the cost this module removes: a file is only parsed again
 * when its `mtimeMs:size` signature changes.
 *
 * Correctness notes:
 * - The signature is checked on every call, so another process's write is
 *   picked up as soon as its mtime/size differs.
 * - Callers that write a cached file themselves must call `forget(file)` (or
 *   `set(file, value)`) because a same-size rewrite inside one clock tick can
 *   leave the signature unchanged on some filesystems.
 * - Cached values are shared, not copied. Treat what a reader returns as
 *   immutable; derive new data (the transcript mapper does) instead of editing it.
 */

// Milliseconds a missing file is remembered before it is probed again. Boot
// reads several optional stores in one frame; re-statting a path that does not
// exist yet is pure waste, but the window stays short so a file created by
// another process appears promptly.
export const DEFAULT_NEGATIVE_TTL_MS = 2_000;

// The signature is `mtimeMs:size`; the separator only makes it readable in
// test assertions and debug output.
const SIGNATURE_SEPARATOR = ':';

/** `mtimeMs:size` for an existing file, or null when it does not exist. */
export function statSignature(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}${SIGNATURE_SEPARATOR}${stat.size}`;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export class FileCache {
  constructor({ now = Date.now, negativeTtlMs = DEFAULT_NEGATIVE_TTL_MS } = {}) {
    if (!Number.isFinite(negativeTtlMs) || negativeTtlMs < 0) throw new Error('A file cache needs a non-negative missing-file TTL in milliseconds.');
    this.now = now;
    this.negativeTtlMs = negativeTtlMs;
    this.entries = new Map();
    this.counters = { hits: 0, misses: 0, parses: 0, missing: 0 };
  }

  /** Counters for tests and the bench: parses is how many JSON.parse calls happened. */
  stats() { return { ...this.counters, entries: this.entries.size }; }

  /** Drops cached values (counters stay, so a long run remains measurable). */
  forget(file) { this.entries.delete(file); }

  /** Drops cached values and counters. */
  reset() { this.entries.clear(); this.counters = { hits: 0, misses: 0, parses: 0, missing: 0 }; }

  /**
   * Parsed JSON for `file`, re-read only when its signature changes.
   *
   * `transform` runs once per fresh parse, never on a hit. `fallback` is
   * returned while the file is missing; only missing files are negative-cached,
   * so a malformed file throws on every call instead of hiding the problem.
   */
  read(file, { transform = value => value, fallback = null } = {}) {
    const entry = this.entries.get(file);
    // A remembered miss is answered without touching the filesystem until the
    // short window closes; that is the whole point of the negative cache.
    if (entry?.missing === true && this.now() - entry.at < this.negativeTtlMs) { this.counters.hits++; this.counters.missing++; return fallback; }
    const signature = statSignature(file);
    if (signature === null) {
      this.entries.set(file, { missing: true, at: this.now() });
      this.counters.misses++; this.counters.missing++;
      return fallback;
    }
    if (entry && entry.missing !== true && entry.signature === signature) { this.counters.hits++; return entry.value; }
    this.counters.misses++; this.counters.parses++;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      // The file can vanish between the stat and the read; that is the same
      // state as "missing", not a corrupt store.
      if (error?.code !== 'ENOENT') throw error;
      this.entries.set(file, { missing: true, at: this.now() });
      return fallback;
    }
    const value = transform(raw);
    this.entries.set(file, { signature, value });
    return value;
  }

  /** Stores a value the caller just wrote, so the next read does not reparse. */
  set(file, value) {
    const signature = statSignature(file);
    if (signature === null) { this.entries.set(file, { missing: true, at: this.now() }); return value; }
    this.entries.set(file, { signature, value });
    return value;
  }
}

// One shared cache for simple read-once call sites; engines own an instance so
// their counters (and tests) stay isolated from unrelated readers.
const shared = new FileCache();
export const readJsonCached = (file, options) => shared.read(file, options);
export const fileCacheStats = () => shared.stats();
export const resetFileCache = () => shared.reset();
