import { COMPOSIO_FILE } from '../../src/core/config.mjs';
import { ComposioStore } from '../../src/integrations/composio-store.mjs';
import { authorize, canonicalSlug, connectedServices, connectionMode, listToolkits, removeAccount, removeService } from '../../src/integrations/composio.mjs';
import { TierPolicy, SERVICE_POLICY_TIERS, describeServicePolicy } from '../../src/integrations/mcp-tiers.mjs';

const cleanText = (value, max = 200) => String(value || '').slice(0, max);

// Milliseconds an overview is reused. The Plugins page refetches whenever it
// opens or regains focus; one network round trip per focus is waste, while
// fifteen seconds still feels immediate after connecting an account.
const OVERVIEW_TTL_MS = 15_000;

// Milliseconds a catalogue page is reused. The toolkit catalogue changes
// rarely, and a cursor stays valid, so five minutes saves most scans.
const CATALOG_TTL_MS = 5 * 60_000;

/**
 * Composio serves every toolkit mark as an SVG from its own CDN. Only that host
 * may reach the renderer: it is the single external origin allowed for images
 * beyond the existing Unsplash/Pixabay entries, so anything else is dropped
 * rather than handed to an <img src>.
 */
const PLUGIN_LOGO_HOST = 'logos.composio.dev';

export function pluginLogoUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.hostname !== PLUGIN_LOGO_HOST) return '';
    return url.toString();
  } catch { return ''; }
}

/** The desktop's small, secret-free boundary around Composio management. */
export class DesktopPlugins {
  constructor({ getConfig, storeFile = COMPOSIO_FILE, fetchImpl = fetch, isLive = () => false, tiers = null, getPolicy = null,
    now = Date.now, overviewTtlMs = OVERVIEW_TTL_MS, catalogTtlMs = CATALOG_TTL_MS } = {}) {
    this.getConfig = getConfig;
    this.storeFile = storeFile;
    this.fetchImpl = fetchImpl;
    this.isLive = isLive;
    // Prefer the live manager's policy so this page and the approval gate
    // cannot diverge; the in-memory fallback keeps tests off the real file.
    this.tiers = tiers || new TierPolicy();
    this.getPolicy = getPolicy;
    this.now = now;
    this.overviewTtlMs = overviewTtlMs;
    this.catalogTtlMs = catalogTtlMs;
    this.overviewCache = null; // { mode, at, value }
    this.overviewPending = null; // Single-flight promise: concurrent opens share one fetch.
    this.overviewSeq = 0; // Older forced/duplicate fetches must not overwrite a newer answer.
    this.catalogCache = new Map(); // JSON [query, cursor] -> { at, value }
    this.catalogPending = new Map();
    this.generation = 0; // Bumped on invalidate so pre-change responses never repopulate a cache.
  }

  policy() { return this.getPolicy?.() || this.tiers; }

  context() { return { ...this.getConfig(), composioStore: new ComposioStore(this.storeFile).load() }; }

  requireConfigured() {
    const config = this.context();
    if (connectionMode(config) === 'unavailable') throw new Error('Add a Composio project key in Settings → Providers first');
    return config;
  }

  /**
   * Drops every cached answer, including responses still in flight. Connect and
   * disconnect call this so the next read reflects the new account state, and
   * the refresh action calls it to force a live read.
   */
  invalidate() {
    this.generation++;
    this.overviewSeq++;
    this.overviewCache = null;
    this.overviewPending = null;
    this.catalogCache.clear();
    this.catalogPending.clear();
  }

  async overview({ force = false } = {}) {
    const config = this.context();
    const mode = connectionMode(config);
    if (mode === 'unavailable') return { mode, live: false, services: {} };
    if (!force) {
      const cache = this.overviewCache;
      if (cache && cache.mode === mode && this.now() - cache.at < this.overviewTtlMs) return cache.value;
      if (this.overviewPending) return this.overviewPending;
    }
    const generation = this.generation, seq = ++this.overviewSeq;
    const pending = this.#fetchOverview(config, mode, generation, seq)
      .finally(() => { if (this.overviewPending === pending) this.overviewPending = null; });
    this.overviewPending = pending;
    return pending;
  }

  async #fetchOverview(config, mode, generation, seq) {
    const raw = await connectedServices(config, this.fetchImpl);
    const services = {};
    for (const [name, value] of Object.entries(raw)) {
      let slug;
      try { slug = canonicalSlug(name); } catch { continue; }
      services[slug] = {
        connected: Boolean(value?.connected), pending: Boolean(value?.pending), status: cleanText(value?.status, 40),
        policy: describeServicePolicy(this.policy(), 'composio', slug),
        accounts: (Array.isArray(value?.accounts) ? value.accounts : []).slice(0, 30).map(account => ({
          id: cleanText(account?.id, 128), alias: cleanText(account?.alias, 64), status: cleanText(account?.status, 40),
        })).filter(account => account.id),
      };
    }
    const value = { mode, live: Boolean(this.isLive()), services, cachedAt: new Date(this.now()).toISOString() };
    if (generation === this.generation && seq === this.overviewSeq) this.overviewCache = { mode, at: this.now(), value };
    return value;
  }

  async catalog({ query = '', cursor = '' } = {}) {
    const config = this.requireConfigured();
    if (typeof query !== 'string' || query.length > 100 || typeof cursor !== 'string' || cursor.length > 1000) throw new Error('Invalid plugin search');
    const key = JSON.stringify([query, cursor]);
    const cache = this.catalogCache.get(key);
    if (cache && this.now() - cache.at < this.catalogTtlMs) return cache.value;
    const pending = this.catalogPending.get(key);
    if (pending) return pending;
    const generation = this.generation;
    const promise = this.#fetchCatalog(config, query, cursor).then(value => {
      if (generation === this.generation) this.catalogCache.set(key, { at: this.now(), value });
      return value;
    }).finally(() => { if (this.catalogPending.get(key) === promise) this.catalogPending.delete(key); });
    this.catalogPending.set(key, promise);
    return promise;
  }

  async #fetchCatalog(config, query, cursor) {
    // Composio sorts by usage. Its API does not search on this route, so scan
    // consecutive pages until a search finds matches or the catalog ends.
    let next = cursor;
    const cards = [];
    for (let page = 0; page < (query ? 5 : 1); page++) {
      const result = await listToolkits(config, { query: query.trim(), cursor: next }, this.fetchImpl);
      for (const item of result.cards) {
        let slug;
        try { slug = canonicalSlug(item.slug); } catch { continue; }
        cards.push({ slug, label: cleanText(item.label || slug, 90), blurb: cleanText(item.blurb, 160), noAuth: Boolean(item.noAuth), logo: pluginLogoUrl(item.logo) });
      }
      next = typeof result.nextCursor === 'string' && result.nextCursor.length <= 1000 && result.nextCursor !== next ? result.nextCursor : '';
      if (cards.length || !next) break;
    }
    return { cards, nextCursor: next || null };
  }

  // Config and argument errors stay synchronous, as callers and tests rely on;
  // only the network result is a promise. A completed change drops stale caches.
  connect({ slug, alias } = {}) {
    const config = this.requireConfigured();
    return authorize(config, slug, alias, this.fetchImpl).then(result => { this.invalidate(); return result; });
  }

  disconnectAccount({ slug, accountId } = {}) {
    const config = this.requireConfigured();
    return removeAccount(config, slug, accountId, this.fetchImpl).then(result => { this.invalidate(); return result; });
  }

  disconnectService({ slug } = {}) {
    const config = this.requireConfigured();
    return removeService(config, slug, this.fetchImpl).then(result => { this.invalidate(); return result; });
  }

  /**
   * Per-app allow/ask/always/deny (issue #43). `default` clears the user's
   * rule so the shipped defaults apply again. This is a local trust setting,
   * stored on disk by the policy, so it needs no Composio connection.
   */
  setServicePolicy({ slug, policy } = {}) {
    const app = canonicalSlug(slug);
    const name = policy === null || policy === undefined || policy === 'default' ? null : String(policy).toLowerCase();
    const tierPolicy = this.policy();
    if (name === null) tierPolicy.clearAppTier('composio', app);
    else if (Object.hasOwn(SERVICE_POLICY_TIERS, name)) tierPolicy.setTier('composio', `app:${app}`, SERVICE_POLICY_TIERS[name]);
    else throw new Error('Choose allow, ask, always, deny, or the default for this app');
    // The overview embeds each app's policy; a stale page must not survive the edit.
    this.invalidate();
    return { slug: app, policy: describeServicePolicy(tierPolicy, 'composio', app) };
  }
}
