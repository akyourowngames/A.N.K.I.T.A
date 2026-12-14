/**
 * Permission modes shared by the engine, tools, settings and renderer.
 * - ask:  every mutating action asks.
 * - auto: workspace file edits and safe workspace commands run automatically;
 *         destructive, outside-workspace, device and network actions ask.
 * - full: no approvals and no workspace path restriction (explicit opt-in).
 */
export const PERMISSION_MODES = Object.freeze(['ask', 'auto', 'full']);
export const DEFAULT_PERMISSION_MODE = 'auto'; // Desktop default; CLI callers default to ask.
export const PERMISSION_LABELS = Object.freeze({
  ask: 'Ask every time',
  auto: 'Auto (workspace)',
  full: 'Full access',
});
export const PERMISSION_SUMMARIES = Object.freeze({
  ask: 'Reads run freely. Every edit, command and outside action asks first.',
  auto: 'Workspace edits and safe workspace commands run without asking. Destructive, outside and device actions still ask.',
  full: 'No approvals and no folder limits. Only turn this on for work you trust.',
});

export function normalizePermission(value) {
  const mode = String(value || '').trim();
  return PERMISSION_MODES.includes(mode) ? mode : null;
}

/** Per-teammate override, then the global default, then Auto on the desktop. */
export function effectivePermission(teammateMode, globalMode) {
  return normalizePermission(teammateMode) || normalizePermission(globalMode) || DEFAULT_PERMISSION_MODE;
}

/** Execution-time mode; contexts without any configured mode stay cautious. */
export function permissionModeOf(ctx) {
  return normalizePermission(ctx?.permissionMode) || normalizePermission(ctx?.config?.permissionMode) || 'ask';
}

/**
 * Mode after the in-memory session grant ("Always allow", CLI --yes, scheduled
 * job grant). The grant is an input to the one matrix, never a parallel bypass,
 * so every approval decision still flows through permissionDecision().
 */
export function effectiveMode(ctx) {
  return ctx?.autoApprove === true ? 'full' : permissionModeOf(ctx);
}

export function isFullAccess(ctx) {
  return permissionModeOf(ctx) === 'full';
}
