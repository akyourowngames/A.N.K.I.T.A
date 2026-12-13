import { invalidateCache } from './resource-cache.ts';

// TTLs are renderer-side freshness windows for surfaces that seed from cache
// without remounting; Today always revalidates on mount (stale-while-revalidate).
export const CACHE_TTL_MS = {
  pluginsOverview: 60_000,
  pluginsCatalog: 5 * 60_000,
};

export const CACHE_KEYS = {
  today: 'today',
  teammates: 'teammates',
  projects: 'projects',
  pluginsOverview: 'pluginsOverview',
  skills: 'skills',
  mcp: 'mcpOverview',
  browserPlugins: 'browserPlugins',
  computerUse: 'computerUse',
  secrets: 'secureStore',
  settingsHost: 'scheduleHostSettings',
};

export const pluginsCatalogKey = (query: string) => `pluginsCatalog:${query}`;

// Engine event -> cache keys that can no longer be trusted.
const EVENT_KEYS: Record<string, readonly string[]> = {
  'teammates-changed': [CACHE_KEYS.teammates],
  'projects-changed': [CACHE_KEYS.projects],
  'project-activity': [CACHE_KEYS.projects],
  'tools-changed': [CACHE_KEYS.pluginsOverview, CACHE_KEYS.mcp, CACHE_KEYS.skills],
  'settings-updated': [CACHE_KEYS.pluginsOverview, CACHE_KEYS.settingsHost],
  'secure-store-changed': [CACHE_KEYS.secrets],
  'browser-plugins-changed': [CACHE_KEYS.browserPlugins],
  'computer-use-changed': [CACHE_KEYS.computerUse],
  'assistant-task-changed': [CACHE_KEYS.today],
  'assistant-knowledge-changed': [CACHE_KEYS.today],
  'assistant-routines-changed': [CACHE_KEYS.today],
  'schedule-changed': [CACHE_KEYS.today],
  'routine-delivery-state': [CACHE_KEYS.today],
  'routine-run-start': [CACHE_KEYS.today],
  'routine-run-step': [CACHE_KEYS.today],
  'routine-run-end': [CACHE_KEYS.today],
  'routine-queued': [CACHE_KEYS.today],
  'task-started': [CACHE_KEYS.today],
  'task-end': [CACHE_KEYS.today],
  'skills-loaded': [CACHE_KEYS.skills],
};

export function keysForEvent(type: string): readonly string[] { return EVENT_KEYS[type] || []; }

export function invalidateForEvent(type: string): void {
  for (const key of keysForEvent(type)) invalidateCache(key);
}
