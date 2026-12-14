import path from 'node:path';
import { permissionModeOf } from '../../desktop/shared/permissions.mjs';

const WORKSPACE_WRITE_TOOLS = new Set(['write_file', 'edit_file', 'edit_lines', 'apply_patch', 'create_dir']);
const DESTRUCTIVE_TOOLS = new Set(['delete_file', 'move_file']);
const ABSOLUTE_PATH = /(?:^|[\s"'=(,])((?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"',;)]+)/g;

/**
 * Whether an approval-gated call may run without asking in the current mode.
 * Read-only calls never reach this decision.
 */
export function permissionDecision(ctx, tool, args = {}) {
  const mode = permissionModeOf(ctx);
  if (mode === 'full') return 'allow';
  if (mode !== 'auto') return 'ask';
  if (DESTRUCTIVE_TOOLS.has(tool)) return 'ask';
  if (WORKSPACE_WRITE_TOOLS.has(tool)) return 'allow';
  if (tool === 'run_command') return commandEscapesWorkspace(args?.command, ctx.workspacePath || ctx.cwd) ? 'ask' : 'allow';
  if (tool === 'git') return 'allow';
  return 'ask'; // browser, phone, computer, MCP and unknown tools
}

/** True when a command names an absolute path outside the workspace. */
export function commandEscapesWorkspace(command, workspacePath) {
  if (!workspacePath) return true;
  const root = path.resolve(workspacePath);
  const text = String(command || '');
  for (const match of text.matchAll(ABSOLUTE_PATH)) {
    const candidate = match[1].replace(/[.,;:]+$/, '');
    const resolved = path.resolve(candidate);
    const relative = path.relative(root, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return true;
  }
  return false;
}
