import { fetchWithRetry } from "./net.mjs";
import { CUSTOM_PROVIDER_NAME } from './custom-providers.mjs';
import { declaredVision, declaredFree, declaredContext } from './model-capabilities.mjs';

/**
 * Default picks when the user did not pin a model. Ordered by preference;
 * refreshed against the live model list rather than frozen in time.
 */
/**
 * Auto-pick order.
 *
 * gpt-4o leads on measured throughput, not reputation. Same prompt set,
 * streamed, 4 rounds each (median): gpt-4o 194 tok/s vs gpt-4.1 58.5 tok/s,
 * with time-to-first-token a wash (1048ms vs 1066ms). A 300-token answer
 * projects to 2.6s on gpt-4o against 6.2s on gpt-4.1.
 *
 * Do not reorder without re-measuring - see docs/benchmark notes in the PR.
 */
const PREFERRED = [
  "gpt-4o",
  "gpt-4.1",
  "gpt-4o-mini",
  "claude-sonnet-5",
  "gemini-3.5-flash",
  "gpt-5-mini",
  "gpt-5.4",
];

const capable = (m, useTools) => !useTools || m.tools !== false;

/**
 * Choose a model id from a provider model list.
 *
 * - An explicit request for a tool-less model while tools are on throws
 *   instead of silently degrading the session.
 * - An explicit id with an empty list is trusted (offline / custom endpoint).
 * - Otherwise: server-marked default, then the preference list, then the
 *   largest known context window.
 */
export function pickModel(models, wanted = "", useTools = true) {
  const list = Array.isArray(models) ? models : [];
  const name = String(wanted || "").trim();

  if (name) {
    const exact = list.find((m) => m.id === name) || list.find((m) => m.id.includes(name));
    if (exact) {
      if (!capable(exact, useTools)) {
        throw new Error(
          `Model "${exact.id}" does not support tool calls. Disable tools (/tools off) or pick another model.`
        );
      }
      return { ...exact, matched: true };
    }
    if (!list.length) {
      return { id: name, name, vendor: "", tools: null, context: null, default: null, matched: true };
    }
  }

  const pool = list.filter((m) => capable(m, useTools));
  if (useTools && list.length && !pool.length) {
    throw new Error(
      "None of the available models support tool calls. Run with tools disabled (/tools off) or pick a compatible model."
    );
  }
  const from = pool.length ? pool : list;
  if (!from.length) throw new Error("No models are available from this provider.");

  // Two passes: all exact ids first, then partial. A single pass lets the
  // loose match cross models - "gpt-4o" would hit "gpt-4o-mini" before the
  // preference list ever reached "gpt-4.1".
  const auto =
    from.find((m) => m.default) ||
    PREFERRED.map((p) => from.find((m) => m.id === p)).find(Boolean) ||
    PREFERRED.map((p) => from.find((m) => m.id.includes(p))).find(Boolean) ||
    [...from].sort((a, b) => (b.context || 0) - (a.context || 0))[0] ||
    from[0];
  return { ...auto, matched: !name };
}

/**
 * Baseten's Meta Model API serves Muse Spark Open under a pinned slug. The
 * unpinned `meta-models/muse-spark-open` returns 403 in this workspace, so the
 * pin is the default rather than a fallback.
 */
export const BASETEN_DEFAULT_MODEL = "meta-models/muse-spark-open-1026";
export const BASETEN_CONTEXT_WINDOW = 1_048_576; // Tokens: Baseten's documented full Muse Spark window (dev.meta.ai/docs/muse-spark-open/deploy).
export const BASETEN_BASE_URL = "https://inference.baseten.co/v1";
export const BASETEN_MIN_TOKENS = 400; // Output tokens: reasoning consumes smaller budgets before answering.
export const BASETEN_DEFAULT_TOKENS = 4096; // Output tokens: file/tool arguments need room even when spoken replies are brief.
export const BASETEN_REASONING_EFFORT = "low"; // Lowest supported effort reduces voice response delay.
export const BASETEN_REASONING_LEVELS = [BASETEN_REASONING_EFFORT, "medium", "high", "xhigh"];

/**
 * Modal serves a dedicated OpenAI-compatible deployment. The hostname belongs to
 * the owner's workspace, so it is configuration (`MODAL_BASE_URL`), never a code
 * default; the model slug and reasoning levels are stable deployment settings.
 */
export const MODAL_DEFAULT_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
export const MODAL_BASE_URL = ""; // Empty: supplied by MODAL_BASE_URL (workspace-specific deployment).
export const MODAL_CONTEXT_WINDOW = 1_048_576; // Tokens: advertised by the deployment's /v1/models.
export const MODAL_MIN_TOKENS = 400; // Output tokens: reasoning needs room before any answer tokens.
export const MODAL_DEFAULT_TOKENS = 4096; // Output tokens: file/tool arguments share this budget.
// The deployment rejects "minimal" with HTTP 400; `low` is its lowest reasoning
// level. `none` is also accepted and disables reasoning entirely (measured 0
// reasoning tokens, 6/6 attempts), which is the faster setting for voice.
export const MODAL_REASONING_EFFORT = "low";
export const MODAL_REASONING_LEVELS = ["none", MODAL_REASONING_EFFORT, "high", "xhigh", "max"];

/** Per-provider request defaults; providers without an entry keep their own shape. */
const REQUEST_DEFAULTS = {
  baseten: {
    minMaxTokens: BASETEN_MIN_TOKENS,
    maxTokensConfig: "basetenMaxTokens",
    defaultMaxTokens: BASETEN_DEFAULT_TOKENS,
    reasoningConfig: "basetenReasoningEffort",
    defaultReasoning: BASETEN_REASONING_EFFORT,
  },
  modal: {
    minMaxTokens: MODAL_MIN_TOKENS,
    maxTokensConfig: "modalMaxTokens",
    defaultMaxTokens: MODAL_DEFAULT_TOKENS,
    reasoningConfig: "modalReasoningEffort",
    defaultReasoning: MODAL_REASONING_EFFORT,
  },
};

/** Provider-specific request settings; other providers retain their own defaults. */
export function providerClientOptions(provider, config = {}) {
  const defaults = REQUEST_DEFAULTS[provider?.name];
  if (!defaults) return {};
  return {
    requestDefaults: {
      max_tokens: Math.max(defaults.minMaxTokens, config[defaults.maxTokensConfig] || defaults.defaultMaxTokens),
      reasoning_effort: config[defaults.reasoningConfig] || defaults.defaultReasoning,
    },
    minMaxTokens: defaults.minMaxTokens,
  };
}

/**
 * Named OpenAI-compatible gateways. "copilot" is handled by the CLI's GitHub
 * device flow; every other entry is a plain CompatibleClient target. A preset
 * only supplies defaults, so an explicit API_BASE / API_KEY / MODEL still wins.
 *
 * `keyless: true` means the gateway serves its free models with no credentials
 * at all - the CLI then skips its "no API_KEY set" note.
 */
export const PROVIDERS = {
  kilo: {
    label: "Kilo AI Gateway",
    apiBase: "https://api.kilo.ai/api/gateway",
    // Keyless free coding model with tool support. Availability is subject to
    // the gateway's free-tier rate limits.
    defaultModel: "poolside/laguna-s-2.1:free",
    keyless: true,
    anonymousFreeOnly: true, // Its public catalogue includes paid routes that require an authenticated account.
  },
  groq: {
    label: "Groq",
    apiBase: "https://api.groq.com/openai/v1",
    // Tool-capable and low-latency; measured ~0.8s TTFT on the free tier.
    defaultModel: "openai/gpt-oss-120b",
    // The key is the same GROQ_API_KEY already used for Whisper/Orpheus, so it
    // lives in config.groqApiKey rather than being duplicated into API_KEY.
    keyConfig: "groqApiKey",
    keyless: false,
  },
  baseten: {
    label: "Baseten (Meta Model APIs)",
    apiBase: BASETEN_BASE_URL,
    // Measured 2026-10-27 on this machine: ~3.3s per short tool-using turn,
    // versus ~5.6s for the Kilo free routes. The pinned `-1026` slug is the one
    // that answers; the unpinned slug returns 403 in this workspace.
    defaultModel: BASETEN_DEFAULT_MODEL,
    keyConfig: "basetenApiKey",
    envKey: "BASETEN_API_KEY",
    baseUrlConfig: "basetenBaseUrl",
    modelConfig: "basetenModel",
    defaultContextWindow: BASETEN_CONTEXT_WINDOW,
    keyless: false,
  },
  modal: {
    label: "Modal (DeepSeek)",
    apiBase: MODAL_BASE_URL,
    // The deployment is owner-specific; MODAL_BASE_URL is required and exposed
    // through Voice settings diagnostics rather than assumed.
    defaultModel: MODAL_DEFAULT_MODEL,
    keyConfig: "modalApiKey",
    envKey: "MODAL_PROXY_TOKEN_ID + MODAL_PROXY_TOKEN_SECRET",
    baseUrlConfig: "modalBaseUrl",
    modelConfig: "modalModel",
    baseUrlEnvKey: "MODAL_BASE_URL",
    defaultContextWindow: MODAL_CONTEXT_WINDOW,
    keyless: false,
  },
};

/**
 * Resolve a PROVIDER name to its preset. Unknown names return null so the CLI
 * can fail loudly instead of silently falling back to Copilot. The default
 * (empty or "copilot") is GitHub Copilot itself.
 */
export function resolveProvider(name) {
  const key = String(name || "").trim().toLowerCase();
  if (!key || key === "copilot") {
    return { name: "copilot", label: "GitHub Copilot", apiBase: "", apiKey: "", defaultModel: "", keyless: false };
  }
  // A custom endpoint has no preset: its base URL, key and model come from
  // config (API_BASE/API_KEY or a CUSTOM_n_* slot), so the caller fills them in.
  if (key === CUSTOM_PROVIDER_NAME) {
    return { name: CUSTOM_PROVIDER_NAME, label: "Custom provider", apiBase: "", apiKey: "", defaultModel: "", keyless: false };
  }
  const preset = PROVIDERS[key];
  if (!preset) return null;
  return { name: key, apiKey: "", keyless: false, ...preset };
}

/**
 * Minimal client for any OpenAI-compatible `/chat/completions` endpoint
 * (Ollama, LM Studio, OpenRouter, ...). Same surface as CopilotClient:
 * baseUrl, headers(stream), ensureToken(), models().
 */
export class CompatibleClient {
  constructor({ apiBase, apiKey = "", model = "", contextWindow = null, freeOnly = false, requestDefaults = {}, minMaxTokens = 0 } = {}) {
    if (!apiBase) throw new Error("API_BASE is required for a custom endpoint.");
    this._base = String(apiBase).replace(/\/$/, "");
    this.apiKey = apiKey;
    this.configuredModel = model;
    this.contextWindow = contextWindow;
    this.freeOnly = freeOnly;
    this.requestDefaults = requestDefaults;
    this.minMaxTokens = minMaxTokens;
    this.modelCapabilities = new Map();
  }

  get baseUrl() {
    return this._base;
  }

  async ensureToken() {
    return null;
  }

  headers(stream) {
    const headers = {
      "Content-Type": "application/json",
      Accept: stream ? "text/event-stream" : "application/json",
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  async models() {
    try {
      const res = await fetchWithRetry(`${this._base}/models`, { headers: this.headers(false) });
      if (!res.ok) throw new Error(`Model list failed (${res.status})`);
      const data = await res.json();
      const available = (data.data || []).filter(model => !this.freeOnly || this.apiKey || declaredFree(model));
      const list = available.map((m) => ({
        id: m.id,
        name: m.name || m.id,
        vendor: m.vendor || m.publisher || m.owned_by || "",
        tools: Array.isArray(m.supported_parameters)
          ? m.supported_parameters.includes("tools")
          : (m.capabilities?.supports?.tool_calls ?? null),
        context: declaredContext(m),
        default: m.default ?? null,
        vision: declaredVision(m),
      }));
      this.modelCapabilities = new Map(list.map(model => [model.id, { vision: model.vision, tools: model.tools, context: model.context }]));
      if (!list.length) throw new Error("Model list is empty.");
      return list;
    } catch (err) {
      if (this.configuredModel) {
        return [
          {
            id: this.configuredModel,
            name: this.configuredModel,
            vendor: "",
            tools: null,
            context: this.contextWindow ?? null,
            default: true,
          },
        ];
      }
      throw err;
    }
  }
}
