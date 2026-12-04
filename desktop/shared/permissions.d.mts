export const PERMISSION_MODES: readonly ['ask', 'auto', 'full'];
export const DEFAULT_PERMISSION_MODE: 'auto';
export const PERMISSION_LABELS: Readonly<{ ask: string; auto: string; full: string }>;
export const PERMISSION_SUMMARIES: Readonly<{ ask: string; auto: string; full: string }>;
export function normalizePermission(value: unknown): 'ask' | 'auto' | 'full' | null;
export function effectivePermission(teammateMode: unknown, globalMode: unknown): 'ask' | 'auto' | 'full';
export function permissionModeOf(ctx: unknown): 'ask' | 'auto' | 'full';
export function isFullAccess(ctx: unknown): boolean;
