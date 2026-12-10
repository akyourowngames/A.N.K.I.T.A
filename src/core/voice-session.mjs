import { CompatibleClient, resolveProvider, providerClientOptions } from './provider.mjs';
import { VOICE_COMPATIBLE_PROVIDER, VOICE_DEFAULT_PROVIDER, VOICE_API_REQUIRED_MESSAGE } from './voice-providers.mjs';
import { stripForSpeech } from '../channels/voice.mjs';
import { modelContextWindow } from './model-capabilities.mjs';

// Short spoken receipts, never a claim that delegated work has finished.
const ACK_LINES = {
  'hi-IN': ['Haan.', 'Dekh rahi hoon.', 'Theek hai.'],
  'en-IN': ['Okay.', 'Taking a look.', 'All right.'],
};
const DEFAULT_ACK_LANGUAGE = 'en-IN'; // English backup when detection is absent or unsupported.
const VOICE_REPLY_MAX_SENTENCES = 2; // Complete sentences: the owner's limit for conversational voice replies.
const VOICE_SENTENCE_BOUNDARY = /(?<=[.!?])\s+|(?<=[।॥])\s*/u; // Hindi danda is a sentence ending, including without a space.
const VOICE_SPEAKABLE_CHARACTER = /[\p{L}\p{N}]/u; // Ignore punctuation-only Markdown list markers after speech cleanup.
export const VOICE_REPLY_INSTRUCTIONS = `Voice conversation: answer in one or two short sentences, at most two spoken lines. Be crisp and directly answer the request in the user's language.
Skip greetings, repeated questions, lists, recaps and extra offers unless requested. Put any longer details in the requested file or artifact; briefly say where they are.
For work, report the result and any essential failure or permission needed. Never hide a failure or claim an action succeeded without evidence.`;

/** Keep complete sentence boundaries for both speech limits and resumable report clips. */
export function voiceReplySentences(text, { maxChars = Infinity } = {}) {
  return stripForSpeech(text, maxChars).split(VOICE_SENTENCE_BOUNDARY)
    .map(sentence => sentence.trim()).filter(sentence => VOICE_SPEAKABLE_CHARACTER.test(sentence))
    .slice(0, VOICE_REPLY_MAX_SENTENCES);
}
export function voiceReplyForSpeech(text, options) { return voiceReplySentences(text, options).join(' '); }

/** Cache one short clip per sentence in the queue; synthesis begins only when selected. */
export function createVoiceReportSpeech({ jobId, label, text, synthesize, signal, turn, maxChars = Infinity }) {
  const parts = voiceReplySentences(text, { maxChars }).map(text => ({ text, prepare: signal => synthesize(text, { signal }) }));
  return { jobId, label, kind: 'report', text: parts.map(part => part.text).join(' '),
    parts, prepare: parts[0]?.prepare || (async () => null), signal, turn, line: { text: parts.map(part => part.text).join(' ') } };
}

/** One runtime discovery per voice session; unplug/reopen failures force rediscovery. */
export function createVoiceMicrophone({ detect, preferred = '' }) {
  let discovery;
  return {
    get() {
      return discovery ||= Promise.resolve().then(() => detect(preferred)).then(microphone => {
        if (!microphone) discovery = null;
        return microphone;
      }, error => { discovery = null; throw error; });
    },
    invalidate() { discovery = null; },
  };
}

/** Resolve only voice settings; an explicit broken setup must not silently change planners. */
export function createVoiceBrain(config, current = {}) {
  const name = String(config.voiceProvider || '').trim().toLowerCase();
  const contextWindowExplicit = Boolean(config.voiceContextWindow || config.contextWindowExplicit);
  if (!name) return config.voiceModel ? { client: current.client, model: config.voiceModel,
    contextWindow: config.voiceContextWindow || config.contextWindow, contextWindowExplicit, label: 'current provider' } : null;
  // "Use your default provider" reuses the live typed-chat session, so the
  // owner's saved provider, key and model apply without a second setup step.
  if (name === VOICE_DEFAULT_PROVIDER) {
    if (!current.client) throw new Error(VOICE_API_REQUIRED_MESSAGE);
    return { client: current.client, model: config.voiceModel || current.model || config.model,
      contextWindow: config.voiceContextWindow || config.contextWindow, contextWindowExplicit, label: 'your default provider' };
  }
  // An owner-supplied OpenAI-compatible service keeps its own URL, key and model;
  // nothing here may fall back to the typed-chat provider's credentials.
  if (name === VOICE_COMPATIBLE_PROVIDER) {
    const apiBase = String(config.voiceApiBase || '').trim();
    const model = String(config.voiceModel || '').trim();
    if (!apiBase) throw new Error('The OpenAI-compatible voice service needs a base URL.');
    if (!model) throw new Error('The OpenAI-compatible voice service needs a model name.');
    const contextWindow = config.voiceContextWindow || (config.contextWindowExplicit && config.contextWindow) || undefined;
    return {
      client: new CompatibleClient({ apiBase, apiKey: config.voiceApiKey || '', model, contextWindow }),
      model, contextWindow, contextWindowExplicit, label: 'OpenAI-compatible',
    };
  }
  const selected = resolveProvider(name);
  if (!selected) throw new Error(`Unknown VOICE_PROVIDER "${name}".`);
  if (selected.name === 'copilot') {
    if (!current.client || resolveProvider(config.provider)?.name !== selected.name) throw new Error('VOICE_PROVIDER=copilot requires the current GitHub Copilot session.');
    return { client: current.client, model: config.voiceModel || current.model,
      contextWindow: config.voiceContextWindow || config.contextWindow, contextWindowExplicit, label: selected.label };
  }
  const apiBase = config.voiceApiBase || (selected.baseUrlConfig && config[selected.baseUrlConfig]) || selected.apiBase;
  const apiKey = selected.apiKey || (selected.keyConfig && config[selected.keyConfig]) || '';
  if (!selected.keyless && !apiBase) throw new Error(`VOICE_PROVIDER=${name} needs ${selected.baseUrlEnvKey || 'API_BASE'}.`);
  if (!selected.keyless && !apiKey) throw new Error(`VOICE_PROVIDER=${name} needs ${selected.envKey || 'its provider key'}.`);
  const model = config.voiceModel || (selected.modelConfig && config[selected.modelConfig]) || selected.defaultModel;
  const contextWindow = config.voiceContextWindow || (config.contextWindowExplicit && config.contextWindow) ||
    (selected.defaultContextWindow && model === selected.defaultModel ? selected.defaultContextWindow : config.contextWindow);
  return {
    client: new CompatibleClient({ apiBase, apiKey, model, contextWindow, ...providerClientOptions(selected, config) }),
    model,
    contextWindow,
    contextWindowExplicit,
    label: selected.label,
  };
}

/** A shared catalogue request may outlive one cancelled utterance; keep its eventual rejection observed. */
async function voiceDiscoveryResult(discovery, signal) {
  if (!signal) return discovery;
  let abort;
  const cancelled = new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([discovery, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

/** Pin every model round to the voice planner; restore the typed session even on abort. */
export async function withVoiceBrain(agent, brain, run, { signal } = {}) {
  const fields = ['client', 'model', 'config', 'contextWindow', 'tool', '_activeModelClient', '_activeModel', 'systemSuffix'];
  const saved = fields.map(key => [key, Object.hasOwn(agent, key), agent[key]]);
  try {
    signal?.throwIfAborted();
    agent.systemSuffix = [agent.systemSuffix, VOICE_REPLY_INSTRUCTIONS].filter(Boolean).join('\n\n');
    if (brain) {
      if (!brain.client?.modelCapabilities?.has(brain.model) && typeof brain.client?.models === 'function') {
        brain.discovery ||= Promise.resolve().then(() => brain.client.models());
      }
      const models = brain.discovery ? await voiceDiscoveryResult(brain.discovery, signal) : undefined;
      const contextWindow = modelContextWindow({ ...brain, models, contextWindow: brain.contextWindow || agent.contextWindow });
      Object.assign(agent, { client: brain.client, model: brain.model, tool: null });
      if (contextWindow) agent.contextWindow = contextWindow;
      agent.config = { ...agent.config, model: brain.model, contextWindow: agent.contextWindow,
        contextWindowExplicit: brain.contextWindowExplicit ?? agent.config?.contextWindowExplicit };
    }
    signal?.throwIfAborted();
    return await run();
  } finally {
    for (const [key, existed, value] of saved) {
      if (existed) agent[key] = value;
      else delete agent[key];
    }
  }
}

/** Synthesize before listening, then select from memory without another network wait. */
export function createAcknowledgements({ synthesize }) {
  const clips = new Map();
  const cursors = new Map();
  let warming;
  return {
    prewarm() {
      return warming ||= Promise.all(Object.entries(ACK_LINES).map(async ([language, lines]) => {
        const results = await Promise.all(lines.map(async text => {
          try {
            const audio = await synthesize(text, language);
            return audio?.length ? { text, audio } : null;
          } catch { return null; }
        }));
        clips.set(language, results.filter(Boolean));
      }));
    },
    next(language) {
      const key = ACK_LINES[language] ? language : DEFAULT_ACK_LANGUAGE;
      const available = clips.get(key) || [];
      if (!available.length) return null;
      const index = cursors.get(key) || 0;
      cursors.set(key, index + 1);
      return available[index % available.length];
    },
  };
}
