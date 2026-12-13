import test from 'node:test';
import assert from 'node:assert/strict';
import { CACHE_KEYS, keysForEvent, pluginsCatalogKey } from '../../desktop/renderer/src/lib/cache-keys.ts';

test('engine events map to the cache keys they invalidate', () => {
  assert.deepEqual(keysForEvent('teammates-changed'), [CACHE_KEYS.teammates]);
  assert.deepEqual(keysForEvent('tools-changed'), [CACHE_KEYS.pluginsOverview, CACHE_KEYS.mcp, CACHE_KEYS.skills]);
  assert.deepEqual(keysForEvent('routine-run-end'), [CACHE_KEYS.today]);
  assert.deepEqual(keysForEvent('assistant-task-changed'), [CACHE_KEYS.today]);
  assert.deepEqual(keysForEvent('unknown-event'), []);
});

test('catalog keys are scoped by query', () => {
  assert.equal(pluginsCatalogKey('mail'), 'pluginsCatalog:mail');
  assert.notEqual(pluginsCatalogKey('mail'), pluginsCatalogKey(''));
});
