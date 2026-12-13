import fs from "node:fs";
import path from "node:path";
import { writeTextFile } from "../../tools/shared/_shared.mjs";

/**
 * Approval tiers for MCP tool calls.
 *
 * The old rule was binary - `readOnlyHint:true` skipped the gate, everything
 * else asked - and a *trusted* server skipped it entirely. Composio was
 * trusted, so a connected Gmail could send mail with no prompt at all.
 *
 * Tiers replace that single flag with an explicit, inspectable decision:
 *
 *   tier 0  auto-allow   read-only tools
 *   tier 1  ask once     default for an unclassified tool
 *   tier 2  always ask   destructive verbs (send, delete, publish, pay, ...)
 *   tier 3  deny         explicit blocklist entry only
 *
 * Composio exposes a handful of *meta-tools* (`COMPOSIO_MULTI_EXECUTE_TOOL`)
 * whose arguments name the real action, so classification has to read the
 * arguments. A meta-tool is never shown to the user; the parsed `app: action`
 * is.
 */

export const TIER_AUTO = 0;
export const TIER_ASK = 1;
export const TIER_ALWAYS = 2;
export const TIER_DENY = 3;

export const TIER_LABELS = {
  [TIER_AUTO]: "auto-allow",
  [TIER_ASK]: "ask once",
  [TIER_ALWAYS]: "always ask",
  [TIER_DENY]: "denied",
};

/**
 * Highest-regret verbs, matched as substrings so `payment` and `resend` count.
 *
 * A false positive only costs an extra prompt, and asking is already the
 * default, so there is no reason to risk a false negative with word
 * boundaries. This is a heuristic only - it can never deny.
 */
export const DESTRUCTIVE_VERBS = /(send|delete|publish|pay|transfer|remove|destroy|revoke)/i;

/**
 * Read-only action words (issue #43): a fetch/list/get style action changes
 * nothing, so it runs without a prompt. Matched per token, never as a
 * substring, so `budget` does not count as `get`. A mutating word anywhere in
 * the same slug wins over a read word (`get_or_create` is not a read).
 */
const READ_TOKENS = new Set(['fetch', 'list', 'get', 'search', 'read', 'view', 'describe', 'retrieve', 'download', 'check', 'find', 'lookup', 'show', 'preview', 'count', 'status', 'info', 'details']);
const MUTATING_TOKENS = new Set(['create', 'update', 'edit', 'modify', 'post', 'upload', 'move', 'rename', 'archive', 'share', 'invite', 'add', 'set', 'write', 'patch', 'put', 'insert', 'append', 'replace', 'merge', 'assign', 'schedule', 'cancel', 'submit', 'approve', 'reject', 'start', 'stop', 'close', 'open']);

/** Per-service policy names used by the Plugins UI and the composio tool. */
export const SERVICE_POLICY_TIERS = { allow: TIER_AUTO, ask: TIER_ASK, always: TIER_ALWAYS, deny: TIER_DENY };
export const TIER_POLICY_NAMES = { [TIER_AUTO]: 'allow', [TIER_ASK]: 'ask', [TIER_ALWAYS]: 'always', [TIER_DENY]: 'deny' };

const normalizeApp = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const actionTokens = (text) => String(text || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);

/** Composio meta-tools: read-only discovery is always safe to run. */
export const COMPOSIO_SEARCH_TOOLS = "COMPOSIO_SEARCH_TOOLS";
export const COMPOSIO_GET_TOOL_SCHEMAS = "COMPOSIO_GET_TOOL_SCHEMAS";
export const COMPOSIO_MULTI_EXECUTE_TOOL = "COMPOSIO_MULTI_EXECUTE_TOOL";
export const COMPOSIO_MANAGE_CONNECTIONS = "COMPOSIO_MANAGE_CONNECTIONS";
const READ_ONLY_META_TOOLS = new Set([COMPOSIO_SEARCH_TOOLS, COMPOSIO_GET_TOOL_SCHEMAS]);

/**
 * Mail is the highest-regret action in the default toolset: sending is
 * irreversible and the recipient sees it. New Composio connections therefore
 * start with Gmail writes at "always ask" instead of inheriting the generic
 * default. Gmail reads resolve to auto-allow through the read-only heuristic.
 */
const DEFAULT_APP_TIERS = { composio: { gmail: TIER_ALWAYS } };

export function isTier(value) {
  return value === TIER_AUTO || value === TIER_ASK || value === TIER_ALWAYS || value === TIER_DENY;
}

/**
 * `GMAIL_SEND_EMAIL` -> { app: "gmail", action: "send email", slug }.
 * The app is the first segment; everything after it is the action.
 */
export function splitSlug(slug) {
  const text = String(slug || "").trim();
  if (!text) return null;
  const [app, ...rest] = text.split(/[_/.:-]+/).filter(Boolean);
  if (!app) return null;
  return { slug: text, app: app.toLowerCase(), action: rest.join(" ").toLowerCase() };
}

/**
 * The concrete app actions a call will perform.
 *
 * A plain tool is its own action. A meta-tool wraps one or more real actions in
 * its arguments, and the tier that matters is the worst one enclosed.
 */
export function enclosedActions(toolName, args = {}) {
  const name = String(toolName || "");
  if (READ_ONLY_META_TOOLS.has(name)) return [];
  if (name === COMPOSIO_MULTI_EXECUTE_TOOL) {
    const entries = Array.isArray(args?.tools) ? args.tools : [];
    return entries.map((entry) => splitSlug(entry?.slug || entry?.tool_slug || entry?.name)).filter(Boolean);
  }
  if (name === COMPOSIO_MANAGE_CONNECTIONS) {
    // Connecting opens an OAuth flow the user is already watching; removing a
    // connection is destructive to working setup.
    const mode = String(args?.action || args?.operation || "add").toLowerCase();
    const tier = mode === "remove" || mode === "delete" ? TIER_ALWAYS : TIER_ASK;
    return [{ slug: name, app: "connections", action: mode, syntheticTier: tier }];
  }
  return [];
}

/**
 * read-only -> 0, destructive verb -> 2, anything unknown -> 1.
 *
 * A subject (the real action inside a meta-tool) is classified by its own
 * words: `GMAIL_FETCH_EMAILS` is a read even though the meta-tool carrying it
 * advertises no hint. Without a subject, an explicit readOnlyHint still wins,
 * and a plain read-word name (`gmail_get_profile`) is treated as a read.
 */
export function heuristicTier({ tool, subject }) {
  const text = [tool?.name, subject?.slug, subject?.action].filter(Boolean).join(" ");
  const tokens = actionTokens(text);
  if (!subject && tool?.annotations?.readOnlyHint === true) return TIER_AUTO;
  if (DESTRUCTIVE_VERBS.test(text)) return TIER_ALWAYS;
  if (tokens.some((token) => MUTATING_TOKENS.has(token))) return TIER_ASK;
  if (tokens.some((token) => READ_TOKENS.has(token))) return TIER_AUTO;
  return TIER_ASK;
}

/**
 * Resolution order:
 *   blocklist -> explicit per-tool rule -> explicit per-app rule -> read-only
 *   heuristic -> app defaults -> heuristic.
 * Tier 3 is reached only through an explicit blocklist entry or an explicit
 * per-app deny, so a heuristic can never silently deny. An explicit per-app
 * `allow` does cover the whole app (including its reads and writes); the
 * read-only heuristic only beats the shipped defaults, never a user rule.
 */
export function resolveTier({ serverId, toolName, tool, args = {}, policy = null } = {}) {
  const blocklist = policy?.blocklistFor?.(serverId) || [];
  const explicit = (name) => {
    const value = policy?.tierFor?.(serverId, name);
    return isTier(value) ? value : null;
  };
  // Only an explicit user rule counts as an app rule here. The shipped
  // defaults are consulted after the read-only heuristic, so a locked-down
  // app (Gmail) still lets reads run free while its writes keep asking.
  const explicitApp = (app) => {
    const value = policy?.appTierFor?.(serverId, app);
    return isTier(value) ? value : null;
  };
  const defaultApp = (app) => {
    const entries = DEFAULT_APP_TIERS[serverId] || {};
    const found = Object.entries(entries).find(([name]) => normalizeApp(name) === normalizeApp(app));
    return found && isTier(found[1]) ? found[1] : null;
  };

  const actions = enclosedActions(toolName, args).map((action) => {
    if (isTier(action.syntheticTier)) return { ...action, tier: action.syntheticTier, reason: "meta-tool action" };
    if (blocklist.includes(action.slug)) return { ...action, tier: TIER_DENY, reason: "blocked" };
    const rule = explicit(action.slug);
    if (rule !== null) return { ...action, tier: rule, reason: "tool rule" };
    const app = explicitApp(action.app);
    if (app !== null) return { ...action, tier: app, reason: `app rule (${action.app})` };
    const heuristic = heuristicTier({ tool, subject: action });
    if (heuristic === TIER_AUTO) return { ...action, tier: TIER_AUTO, reason: "heuristic" };
    const fallback = defaultApp(action.app);
    if (fallback !== null) return { ...action, tier: fallback, reason: `app rule (${action.app})` };
    return { ...action, tier: heuristic, reason: "heuristic" };
  });

  if (!actions.length) {
    // The blocklist outranks everything, including the read-only shortcuts.
    if (blocklist.includes(toolName)) {
      return { tier: TIER_DENY, reason: "blocked", actions: [], label: describeCall(toolName, []) };
    }
    // A catalog search reads metadata and performs no app action, so there is
    // nothing for the user to meaningfully approve.
    if (READ_ONLY_META_TOOLS.has(String(toolName))) {
      return { tier: TIER_AUTO, reason: "read-only discovery", actions: [], label: describeCall(toolName, []) };
    }
    const rule = explicit(toolName);
    const tier = rule !== null ? rule : heuristicTier({ tool });
    return { tier, reason: rule !== null ? "tool rule" : "heuristic", actions: [], label: describeCall(toolName, []) };
  }

  const worst = actions.reduce((max, action) => (action.tier > max.tier ? action : max), actions[0]);
  return { tier: worst.tier, reason: worst.reason, actions, label: describeCall(toolName, actions) };
}

/**
 * What the user is shown. A meta-tool name is never surfaced - the plan is
 * explicit that "COMPOSIO_MULTI_EXECUTE_TOOL" tells the user nothing, while
 * "gmail: send email" tells them what they are approving.
 */
export function describeCall(toolName, actions = []) {
  if (!actions.length) return String(toolName || "MCP tool");
  return actions.map((action) => `${action.app}: ${action.action || action.slug}`).join(", ");
}

export const TIERS_VERSION = 1;

/**
 * Explicit tier overrides, per server, on disk.
 *
 * Deliberately NOT stored in the MCP server record: `composio` is a synthetic
 * connection that never appears in `mcp.json`, and adding a command-less
 * record there would make reconcile try to spawn a process that does not
 * exist. A separate file keeps the policy generic across every server.
 */
export class TierPolicy {
  constructor(file = null) {
    this.file = file;
    this.data = { version: TIERS_VERSION, servers: {} };
    if (file) this.load();
  }

  load() {
    if (!this.file) return this;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.data = {
        version: TIERS_VERSION,
        servers: parsed && typeof parsed.servers === "object" && parsed.servers ? parsed.servers : {},
      };
    } catch {
      // Missing or malformed: heuristics still apply, so this is not unsafe.
      this.data = { version: TIERS_VERSION, servers: {} };
    }
    return this;
  }

  save() {
    if (!this.file) return this;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeTextFile(this.file, JSON.stringify(this.data, null, 2), "\n");
    return this;
  }

  /** Re-read before writing: the CLI and a running daemon each hold their own. */
  _fresh() {
    if (!this.file) return this;
    this.load();
    return this;
  }

  _server(serverId, create = false) {
    const id = String(serverId || "");
    if (!id) return null;
    if (!this.data.servers[id]) {
      if (!create) return null;
      this.data.servers[id] = { tiers: {}, blocklist: [], stats: { allowed: 0, asked: 0, denied: 0 } };
    }
    const record = this.data.servers[id];
    if (!record.tiers || typeof record.tiers !== "object") record.tiers = {};
    if (!Array.isArray(record.blocklist)) record.blocklist = [];
    if (!record.stats) record.stats = { allowed: 0, asked: 0, denied: 0 };
    return record;
  }

  tierFor(serverId, name) {
    return this._server(serverId)?.tiers?.[String(name)] ?? null;
  }

  appTierFor(serverId, app) {
    const tiers = this._server(serverId)?.tiers || {};
    // App keys arrive in different shapes: the Plugins UI says `google_drive`,
    // an enclosed action slug says `googledrive`. Compare letters and digits
    // only, so both spellings find the same rule.
    const target = normalizeApp(app);
    for (const [name, tier] of Object.entries(tiers)) {
      if (name.startsWith('app:') && normalizeApp(name.slice(4)) === target) return tier;
    }
    return null;
  }

  /** Remove a per-app rule so the shipped defaults apply again. */
  clearAppTier(serverId, app) {
    const record = this._server(serverId);
    if (!record) return;
    const target = normalizeApp(app);
    for (const name of Object.keys(record.tiers)) {
      if (name.startsWith('app:') && normalizeApp(name.slice(4)) === target) delete record.tiers[name];
    }
    this.save();
  }

  blocklistFor(serverId) {
    return this._server(serverId)?.blocklist || [];
  }

  setTier(serverId, name, tier) {
    const record = this._server(serverId, true);
    record.tiers[String(name)] = tier;
    this.save();
    return tier;
  }

  block(serverId, name) {
    const record = this._server(serverId, true);
    if (!record.blocklist.includes(String(name))) record.blocklist.push(String(name));
    this.save();
    return record.blocklist;
  }

  unblock(serverId, name) {
    const record = this._server(serverId, true);
    record.blocklist = record.blocklist.filter((entry) => entry !== String(name));
    this.save();
    return record.blocklist;
  }

  stats(serverId) {
    const record = this._server(serverId, true);
    this.save();
    return record.stats;
  }

  /** Tier changes that lower protection are themselves approval-worthy. */
  lowersProtection(serverId, previousTier, nextTier) {
    const before = isTier(previousTier) ? previousTier : TIER_ASK;
    return nextTier < before;
  }

  /** Audit counter for "why did it send that mail?". */
  recordDecision(serverId, decision) {
    const record = this._server(serverId, true);
    const key = decision === "allowed" ? "allowed" : decision === "denied" ? "denied" : "asked";
    record.stats[key] += 1;
    this.save();
    return record.stats;
  }

  /** Effective view for the UI and `/composio tiers`. */
  describe(serverId, tools = []) {
    const record = this._server(serverId, false);
    const explicit = Object.entries(record?.tiers || {}).map(([name, tier]) => ({ name, tier, label: TIER_LABELS[tier] }));
    return { explicit, blocklist: [...(record?.blocklist || [])], stats: { ...(record?.stats || { allowed: 0, asked: 0, denied: 0 }) }, tools };
  }
}

/**
 * What one connected app is allowed to do, in the terms the Plugins page and
 * `/composio tiers` show: the user's own rule when they set one, the shipped
 * default otherwise, and the tiers reads and writes actually resolve to.
 */
export function describeServicePolicy(policy, serverId, app) {
  const explicit = policy?.appTierFor?.(serverId, app) ?? null;
  const explicitTier = isTier(explicit) ? explicit : null;
  const defaults = DEFAULT_APP_TIERS[serverId] || {};
  const fallback = Object.entries(defaults).find(([name]) => normalizeApp(name) === normalizeApp(app));
  const defaultTier = fallback && isTier(fallback[1]) ? fallback[1] : null;
  return {
    tier: explicitTier,
    policy: explicitTier === null ? null : TIER_POLICY_NAMES[explicitTier],
    label: explicitTier === null ? 'Uses the default' : TIER_LABELS[explicitTier],
    source: explicitTier === null ? 'default' : 'your rule',
    readTier: explicitTier ?? TIER_AUTO,
    writeTier: explicitTier ?? defaultTier ?? TIER_ASK,
  };
}
