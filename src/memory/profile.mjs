import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeTextFile } from '../../tools/shared/_shared.mjs';
import { redactValue } from '../security/secret-scrubber.mjs';
import { hashMemoryText, normalizeMemoryText } from './memory-identity.mjs';
import { withFileLock } from './file-lock.mjs';

export const MAX_ALWAYS = 12;
export const FACT_PROMPT_CAP = 160;
export const MAX_FORGOTTEN_HASHES = 100; // Keep a bounded history of forgotten-text fingerprints.
const READ_ONLY_USAGE_SUFFIX = '.usage.json'; // Sidecar stores counters so read-only recall never rewrites personal facts.
const READ_ONLY_USAGE_VERSION = 1; // Version the sidecar independently so its format can evolve safely.
const FORGOTTEN_HASH_PATTERN = /^[\da-f]{64}$/iu; // SHA-256 hex digest; reject malformed profile metadata.
const CONFLICTED_PIN_MARKER = ' — conflicts with another saved fact; ask the user which is current';
const key = normalizeMemoryText;
const DEFAULT_CONFIDENCE = 1; // A direct user statement is treated as certain.
export const INFERRED_CONFIDENCE = 0.6; // Extraction-guessed facts are softer.

/** Give an older fact the newer fields without changing its meaning. */
function normalizeFact(fact, usage = {}) {
  return {
    ...fact,
    confidence: Number.isFinite(fact.confidence) ? Math.min(1, Math.max(0, fact.confidence)) : DEFAULT_CONFIDENCE,
    lastRecalledAt: typeof fact.lastRecalledAt === 'string' ? fact.lastRecalledAt : null,
    lastConfirmedAt: typeof fact.lastConfirmedAt === 'string' ? fact.lastConfirmedAt : null,
    recallCount: Math.max(0, Math.floor(Number(fact.recallCount) || 0)),
    readOnlyRecallCount: Math.max(0, Math.floor(Number(usage.count ?? fact.readOnlyRecallCount) || 0)),
    lastReadOnlyRecalledAt: typeof (usage.lastAt ?? fact.lastReadOnlyRecalledAt) === 'string' ? (usage.lastAt ?? fact.lastReadOnlyRecalledAt) : null,
    conflictsWith: Array.isArray(fact.conflictsWith) ? fact.conflictsWith.filter(id => typeof id === 'string') : [],
  };
}

function readOnlyUsageFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.version !== READ_ONLY_USAGE_VERSION || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) return { valid: false, records: {} };
    const records = {};
    for (const [id, row] of Object.entries(data.records)) {
      const count = Number(row?.count);
      if (typeof id !== 'string' || !Number.isSafeInteger(count) || count < 0) continue;
      records[id] = { count, lastAt: typeof row.lastAt === 'string' ? row.lastAt : null };
    }
    return { valid: true, records };
  } catch (error) {
    return error.code === 'ENOENT' ? { valid: true, records: {} } : { valid: false, records: {} };
  }
}

function profileForWrite(data) {
  return { ...data, facts: data.facts.map(({ readOnlyRecallCount, lastReadOnlyRecalledAt, ...fact }) => fact) };
}

const clampConfidence = value => Number.isFinite(Number(value)) ? Math.min(1, Math.max(0, Number(value))) : DEFAULT_CONFIDENCE;

export class ProfileStore {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, facts: [] };
    this.readOnlyUsageAvailable = true;
  }

  load() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(data.facts)) throw new Error('invalid profile');
    } catch (err) {
      // Do not silently overwrite damaged personal memory on the next write.
      if (err.code !== 'ENOENT') throw new Error(`Cannot read profile: ${err.message}`);
      data = { version: 1, facts: [] };
    }
    const usage = readOnlyUsageFile(this.usageFile());
    this.readOnlyUsageAvailable = usage.valid;
    // Older profiles carry only id/text/kind/always/source; additive fields default safely.
    this.data = { version: 1,
      facts: data.facts.filter(f => f?.id && typeof f.text === 'string').map(f => normalizeFact(f, usage.records[f.id])),
      forgottenBefore: data.forgottenBefore || null,
      forgottenHashes: Array.isArray(data.forgottenHashes) ? data.forgottenHashes
        .filter(row => FORGOTTEN_HASH_PATTERN.test(row?.hash || '') && typeof row.forgottenAt === 'string' && Number.isFinite(Date.parse(row.forgottenAt)))
        .slice(-MAX_FORGOTTEN_HASHES) : [],
    };
    return this;
  }

  get facts() { return this.data.facts; }
  usageFile() { return `${this.file}${READ_ONLY_USAGE_SUFFIX}`; }

  mutate(fn) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const lock = `${this.file}.lock`;
    let fd;
    try {
      // A crashed synchronous write cannot legitimately hold this for a minute.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 60000) fs.unlinkSync(lock); } catch {}
      fd = fs.openSync(lock, 'wx');
    } catch { throw new Error('Profile is busy; retry the memory operation.'); }
    try {
      this.load();
      const result = fn();
      writeTextFile(this.file, JSON.stringify(redactValue(profileForWrite(this.data)), null, 2));
      return result;
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    }
  }

  add({ text, kind = 'fact', always, source = null, confidence, confirmed = true } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('text is required');
    if (always !== undefined && typeof always !== 'boolean') throw new Error('always must be boolean');
    return this.mutate(() => {
      const existing = this.facts.find(f => key(f.text) === key(text));
      if (existing) {
        if (always !== undefined) existing.always = always;
        existing.source = source;
        const now = new Date().toISOString();
        existing.updatedAt = now;
        if (confirmed) existing.lastConfirmedAt = now;
        if (confidence !== undefined) existing.confidence = clampConfidence(confidence);
        return existing;
      }
      const at = new Date().toISOString();
      const fact = { id: randomUUID(), text: text.trim(), kind: String(kind).slice(0, 40), always: always === true,
        createdAt: at, updatedAt: at, source, confidence: confidence === undefined ? DEFAULT_CONFIDENCE : clampConfidence(confidence),
        // Usage never proves freshness. Only a user-facing statement confirms a fact.
        lastConfirmedAt: confirmed ? at : null,
        lastRecalledAt: null, recallCount: 0, readOnlyRecallCount: 0, lastReadOnlyRecalledAt: null, conflictsWith: [] };
      this.facts.push(fact);
      return fact;
    });
  }

  /**
   * Mark two facts as contradicting without changing either text. Only the flag
   * is written; resolution stays an explicit user decision.
   */
  flagConflict(a, b) {
    if (!a || !b || a === b) return [];
    return this.mutate(() => {
      const left = this.facts.find(f => f.id === a), right = this.facts.find(f => f.id === b);
      if (!left || !right) return [];
      if (!left.conflictsWith.includes(b)) left.conflictsWith.push(b);
      if (!right.conflictsWith.includes(a)) right.conflictsWith.push(a);
      return [left, right];
    });
  }

  /** Drop a conflict flag once the user has resolved it either way. */
  clearConflict(a, b) {
    return this.mutate(() => {
      for (const [id, other] of [[a, b], [b, a]]) {
        const fact = this.facts.find(f => f.id === id);
        if (fact) fact.conflictsWith = fact.conflictsWith.filter(item => item !== other);
      }
    });
  }

  /** One batched write: a recall touches many facts but must not write per fact. */
  touchRecalled(ids, at = new Date().toISOString()) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string'));
    if (!wanted.size) return 0;
    return this.mutate(() => {
      let touched = 0;
      for (const fact of this.facts) {
        if (!wanted.has(fact.id)) continue;
        fact.lastRecalledAt = at;
        fact.recallCount = (fact.recallCount || 0) + 1;
        touched++;
      }
      return touched;
    });
  }

  /** Record read-only use in a sidecar; the personal profile file stays untouched. */
  touchReadOnlyRecalled(ids, at = new Date().toISOString()) {
    if (!this.readOnlyUsageAvailable) return {};
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && this.facts.some(fact => fact.id === id)));
    if (!wanted.size) return {};
    const file = this.usageFile();
    const updated = withFileLock(`${file}.lock`, () => {
      const current = readOnlyUsageFile(file);
      if (!current.valid) return {};
      for (const id of wanted) {
        const previous = current.records[id] || { count: 0, lastAt: null };
        current.records[id] = { count: Math.min(Number.MAX_SAFE_INTEGER, previous.count + 1), lastAt: at };
      }
      writeTextFile(file, JSON.stringify(redactValue({ version: READ_ONLY_USAGE_VERSION, records: current.records }), null, 2));
      return Object.fromEntries([...wanted].map(id => [id, current.records[id]]));
    });
    return updated || {};
  }

  update(id, patch = {}, { confirmed = patch.confirmed !== false } = {}) {
    if (patch.text !== undefined && (typeof patch.text !== 'string' || !patch.text.trim())) throw new Error('text is required');
    if (patch.always !== undefined && typeof patch.always !== 'boolean') throw new Error('always must be boolean');
    return this.mutate(() => {
      const fact = this.facts.find(f => f.id === id);
      if (!fact) throw new Error(`No personal fact ${id}`);
      // Consolidation must not overwrite a newer user edit.
      if (patch.expectedUpdatedAt && fact.updatedAt !== patch.expectedUpdatedAt) throw new Error('Fact changed since extraction; retry');
      if (patch.text !== undefined) fact.text = patch.text.trim();
      if (patch.kind !== undefined) fact.kind = String(patch.kind).slice(0, 40);
      if (patch.always !== undefined) fact.always = patch.always;
      fact.source = patch.source ?? null;
      const now = new Date().toISOString();
      fact.updatedAt = now;
      // Recall is not re-affirmation: only a user-facing write moves the
      // confirmation clock that expiry and confidence read.
      if (confirmed) fact.lastConfirmedAt = now;
      return fact;
    });
  }

  forget(id) {
    const forgotten = this.mutate(() => {
      const fact = this.facts.find(f => f.id === id);
      if (!fact) throw new Error(`No personal fact ${id}`);
      this.data.facts = this.facts.filter(f => f.id !== id);
      // A forgotten fact must not leave dangling conflict pointers behind, or
      // every later recall keeps reporting a conflict that no longer exists.
      for (const other of this.data.facts) other.conflictsWith = other.conflictsWith.filter(item => item !== id);
      // Fingerprint only this text. Keep any pre-existing coarse watermark for
      // legacy profiles, but do not advance it and hide unrelated old facts.
      const forgottenAt = new Date().toISOString();
      const fingerprint = { hash: hashMemoryText(fact.text), forgottenAt };
      this.data.forgottenHashes = this.data.forgottenHashes.filter(row => row.hash !== fingerprint.hash);
      this.data.forgottenHashes.push(fingerprint);
      this.data.forgottenHashes = this.data.forgottenHashes.slice(-MAX_FORGOTTEN_HASHES);
      return fact;
    });
    this.removeReadOnlyUsage(id);
    return forgotten;
  }

  removeReadOnlyUsage(id) {
    const file = this.usageFile();
    try {
      if (!fs.existsSync(file) || !this.readOnlyUsageAvailable) return;
      withFileLock(`${file}.lock`, () => {
        const current = readOnlyUsageFile(file);
        if (!current.valid || !Object.hasOwn(current.records, id)) return;
        delete current.records[id];
        writeTextFile(file, JSON.stringify(redactValue({ version: READ_ONLY_USAGE_VERSION, records: current.records }), null, 2));
      });
    } catch { /* Usage cleanup must not make an already completed forget fail. */ }
  }

  promptBlock() {
    const facts = this.facts.filter(f => f.always === true).slice(-MAX_ALWAYS);
    return facts.length ? ['Personal memory (user preferences; current requests take precedence):',
      ...facts.map(f => `  - ${f.text.replace(/\s+/g, ' ').slice(0, FACT_PROMPT_CAP)}${f.conflictsWith.length ? CONFLICTED_PIN_MARKER : ''}`)].join('\n') : '';
  }
}
