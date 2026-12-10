import path from 'node:path';

// Workspace effects whose result is checkable by reading the same path back.
// Commands and remote services stay advisory: there is no generic read-back.
const FILE_EFFECTS = new Set(['write_file', 'edit_file', 'edit_lines', 'apply_patch', 'delete_file', 'move_file', 'create_dir']);
const READBACK_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'search_files']);

const normalize = value => path.normalize(String(value || '')).replace(/^\.\//, '').replace(/\\/g, '/');

/** The file effect a successful tool call leaves behind, or null. */
export function highImpactEffect(name, args = {}) {
  if (!FILE_EFFECTS.has(name)) return null;
  const target = name === 'move_file' ? args.destination : args.path;
  if (typeof target !== 'string' || !target.trim()) return null;
  const normalized = normalize(target);
  return { path: normalized, tool: name, label: `${name} ${normalized}` };
}

/** True when a successful read-only call actually covers that effect. */
export function satisfiesReadback(effect, name, args = {}, failed = false) {
  if (failed || !READBACK_TOOLS.has(name)) return false;
  const target = normalize(args.path || args.pattern || '');
  if (!target) return false;
  if (name === 'read_file') return target === effect.path;
  if (name === 'list_dir') {
    if (target === '.' || target === '/') return true;
    return effect.path === target || effect.path.startsWith(`${target.replace(/\/$/, '')}/`);
  }
  // glob/search: a pattern covering the file's directory is acceptable evidence.
  if (target === '.' || target === '*' || target === '**') return true;
  return effect.path.includes(target.replace(/\*\*?/g, '').replace(/\/$/, '') || target);
}

export function readbackCorrection(labels = []) {
  const list = labels.slice(0, 6).join('; ');
  return `Read-back required before answering: ${list}. Use read_file (or list_dir for a created directory) and confirm the actual result. Do not claim success until that read-back returns successfully.`;
}

export function readbackUnverifiedFooter(labels = []) {
  const list = labels.slice(0, 6).join('; ').replace(/\s+/g, ' ');
  return `\n[UNVERIFIED: ${list}. The change was not read back; treat this result as unconfirmed.]`;
}
