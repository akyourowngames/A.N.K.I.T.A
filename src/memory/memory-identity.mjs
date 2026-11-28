import { createHash } from 'node:crypto';

const MEMORY_TEXT_HASH_ALGORITHM = 'sha256'; // One-way fingerprint algorithm for forgotten memory text.

/** Match the existing memory equality rule so forget markers use the same text identity. */
export function normalizeMemoryText(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

/** Retain a one-way fingerprint instead of the text the user asked to forget. */
export function hashMemoryText(value) {
  return createHash(MEMORY_TEXT_HASH_ALGORITHM).update(normalizeMemoryText(value)).digest('hex');
}
