import fs from 'node:fs';
import path from 'node:path';
import { CHATGPT_BROWSER_PROVIDER } from '../shared/chatgpt-browser.mjs';
import { normalizePermission } from '../shared/permissions.mjs';
import { VOICE_DEVICE_CHARS, DESKTOP_VOICE_PROVIDERS, DEFAULT_DESKTOP_VOICE_PROVIDER } from '../shared/voice.mjs';

const COMPATIBLE_PROVIDER = 'custom'; // Existing OpenAI-compatible route for a saved provider from a newer build.
const MODAL_PROVIDER = 'modal'; // Third-party OpenAI-compatible route added on ankita while this branch was open.
const PROVIDER_COMPATIBILITY_NOTICE = 'Your saved provider is newer than this build. Using its saved compatible connection through Custom.';
const PROVIDER_SETUP_NOTICE = 'Your saved provider is newer than this build. Open Settings / Providers to connect it; no replacement service was selected.';
// Both compatible routes read the same saved endpoint and key.
const COMPATIBLE_PROVIDERS = new Set([COMPATIBLE_PROVIDER, MODAL_PROVIDER]);
const providers = new Set(['copilot', 'groq', 'kilo', COMPATIBLE_PROVIDER, MODAL_PROVIDER, CHATGPT_BROWSER_PROVIDER]);
const appearances = new Set(['graphite', 'mono', 'slate']);
const RETIRED_SETTINGS_KEYS = new Set(['usageHeartbeat']); // Remove the old opt-in switch when settings are next saved.
const keys = new Set(['provider', 'model', 'customApiBase', 'customApiKey', 'groqApiKey', 'kiloApiKey', 'composioApiKey', 'appearance', 'contextWindow', 'maxTokens', 'contextCompaction', 'imageApiBase', 'imageApiKey', 'imageModel', 'unsplashAccessKey', 'pixabayApiKey', 'username', 'timeZone', 'profileSetupDone', 'disabledSkills', 'startAtLogin', 'trayNoticeSeen', 'permissionMode', 'permissionModeConfirmedAt',
  'voiceWakeWord', 'voiceStopWord', 'voiceIdleMs', 'voiceStandbyMs', 'voiceFollowUpMs']);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
export const VOICE_SETTINGS_KEYS = Object.freeze(['sarvamApiKey', 'basetenApiKey', 'voiceProvider', 'voiceApiBase', 'voiceApiKey', 'voiceModel', 'micDevice', 'voiceOutputDevice']); // Private API keys, the voice planner connection, and discovered audio-device preferences.
for (const key of VOICE_SETTINGS_KEYS) keys.add(key);
// Behaviour toggles are safe to change mid-session: they carry no device or
// credential, so saving them must not force the user to end voice first.
export const VOICE_BEHAVIOR_KEYS = Object.freeze(['voiceWakeWord', 'voiceStopWord', 'voiceIdleMs', 'voiceStandbyMs', 'voiceFollowUpMs']);
const VOICE_IDLE_LIMITS = Object.freeze({ min: 0, max: 600000, default: 15000 }); // Milliseconds; 0 means return to standby at once. Mirrors config.mjs.
const VOICE_STANDBY_LIMITS = Object.freeze({ min: 60000, max: 3600000, default: 600000 });
const VOICE_FOLLOW_UP_LIMITS = Object.freeze({ min: 0, max: 300000, default: 25000 }); // Milliseconds; 0 means strict mode: the wake word is required every time.
keys.add('secretScrubbing');
keys.add('secretWarningSeen');

/** An IANA zone the runtime accepts, or null. */
function validTimeZone(value) {
  const zone = String(value || '').trim();
  if (!zone || zone.length > 100) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

export function normalizeApiBase(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { throw new Error('Enter a valid provider URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP or HTTPS provider URL without credentials or query parameters');
  }
  return url.toString().replace(/\/$/, '');
}

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid settings update');
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    // Ignore keys this build does not know. A newer window talking to an older
    // main process used to hard-fail every save ("Unknown desktop setting");
    // dropping the unknown field keeps the rest of the save working.
    if (!keys.has(key)) continue;
    if (key === 'provider') {
      if (!providers.has(value)) throw new Error('Choose a supported provider');
      clean.provider = value;
    } else if (key === 'appearance') {
      if (!appearances.has(value)) throw new Error('Choose a supported appearance');
      clean.appearance = value;
    } else if (key === 'customApiBase') {
      clean.customApiBase = normalizeApiBase(value);
    } else if (key === 'voiceApiBase') {
      clean.voiceApiBase = normalizeApiBase(value);
    } else if (key === 'voiceProvider') {
      // Ignore a provider this build does not know, so a settings file written
      // by a newer build cannot lock the window out of saving the rest.
      if (DESKTOP_VOICE_PROVIDERS.includes(value)) clean.voiceProvider = value;
    } else if (key === 'imageApiBase') {
      clean.imageApiBase = normalizeApiBase(value);
    } else if (key === 'permissionMode') {
      const mode = normalizePermission(value);
      if (!mode) throw new Error('Choose a valid permission mode');
      clean.permissionMode = mode;
    } else if (key === 'permissionModeConfirmedAt') {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new Error('Invalid permission confirmation');
      clean.permissionModeConfirmedAt = Math.floor(n);
    } else if (key === 'contextWindow' || key === 'maxTokens') {
      // 0 (or blank) means "leave it to the default / the model". Any positive
      // value is a token count the user typed; cap it so a typo cannot ask for
      // a billion-token window.
      const n = value === '' || value == null ? 0 : Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Error(`Enter a valid ${key === 'maxTokens' ? 'max output tokens' : 'context window'} value`);
      clean[key] = Math.floor(n);
    } else if (key === 'username') {
      if (typeof value !== 'string') throw new Error('Invalid name value');
      const name = value.trim();
      if (name.length > 100) throw new Error('Keep the display name under 100 characters');
      clean[key] = name;
    } else if (key === 'timeZone') {
      // Blank means "system local". Anything else must be a real IANA zone or
      // journaling, quiet hours and routine scheduling silently misbehave.
      if (value === '' || value == null) clean[key] = '';
      else {
        const zone = validTimeZone(value);
        if (!zone) throw new Error('Enter a valid timezone, e.g. Asia/Kolkata');
        clean[key] = zone;
      }
    } else if (key === 'voiceIdleMs' || key === 'voiceStandbyMs' || key === 'voiceFollowUpMs') {
      const limits = key === 'voiceIdleMs' ? VOICE_IDLE_LIMITS : key === 'voiceFollowUpMs' ? VOICE_FOLLOW_UP_LIMITS : VOICE_STANDBY_LIMITS;
      const n = Number(value);
      if (!Number.isFinite(n) || n < limits.min || n > limits.max) throw new Error(`Enter a valid ${key === 'voiceIdleMs' ? 'standby delay' : key === 'voiceFollowUpMs' ? 'follow-up window' : 'microphone timeout'} in milliseconds`);
      clean[key] = Math.floor(n);
    } else if (['profileSetupDone', 'startAtLogin', 'trayNoticeSeen', 'secretScrubbing', 'secretWarningSeen', 'contextCompaction', 'voiceWakeWord', 'voiceStopWord'].includes(key)) {
      clean[key] = value === true || value === 'true';
    } else if (key === 'disabledSkills') {
      if (!Array.isArray(value) || value.length > 100 || value.some(name => typeof name !== 'string' || !/^[a-z0-9-]{1,64}$/.test(name))) {
        throw new Error('Invalid disabled skills list');
      }
      clean[key] = [...new Set(value)];
    } else {
      if (typeof value !== 'string') throw new Error(`Invalid ${key} value`);
      const limit = key === 'micDevice' || key === 'voiceOutputDevice' ? VOICE_DEVICE_CHARS : key === 'model' || key === 'imageModel' || key === 'voiceModel' ? 200 : 4096;
      const text = value.trim();
      if (text.length > limit) throw new Error(`${key} is too long`);
      clean[key] = text;
    }
  }
  return clean;
}

export function applyDesktopSettings(base, saved = {}) {
  const config = { ...base };
  for (const key of VOICE_SETTINGS_KEYS) if (own(saved, key)) config[key] = saved[key];
  for (const key of VOICE_BEHAVIOR_KEYS) if (own(saved, key)) config[key] = saved[key];
  if (own(saved, 'provider')) {
    config.provider = saved.provider;
    // API_BASE from .env otherwise wins over PROVIDER in the shared bootstrap.
    config.apiBase = '';
    config.apiKey = '';
    config.model = '';
  }
  if (own(saved, 'groqApiKey')) config.groqApiKey = saved.groqApiKey;
  if (own(saved, 'composioApiKey')) config.composioApiKey = saved.composioApiKey;
  for (const key of ['imageApiKey', 'unsplashAccessKey', 'pixabayApiKey']) {
    if (own(saved, key)) config[key] = saved[key];
  }
  if (own(saved, 'imageApiBase')) config.imageApiBase = saved.imageApiBase || base.imageApiBase || '';
  if (own(saved, 'permissionMode')) config.permissionMode = saved.permissionMode;
  if (own(saved, 'imageModel')) config.imageModel = saved.imageModel || base.imageModel || 'gpt-image-1';
  if (COMPATIBLE_PROVIDERS.has(config.provider)) {
    if (own(saved, 'customApiBase')) config.apiBase = saved.customApiBase;
    if (own(saved, 'customApiKey')) config.apiKey = saved.customApiKey;
  } else if (config.provider === 'kilo' && own(saved, 'kiloApiKey')) {
    config.apiKey = saved.kiloApiKey;
  }
  if (own(saved, 'model')) config.model = saved.model;
  // A name or timezone set in the app wins over the env/config-file values, so
  // the onboarding step and Profile tab actually take effect without a restart.
  if (own(saved, 'username') && saved.username) config.username = saved.username;
  if (own(saved, 'timeZone') && saved.timeZone) config.timeZone = saved.timeZone;
  // A compatible endpoint often advertises no context window, so the app falls
  // back to a small default and can run out of room for tools. Let the user
  // declare the real numbers; an explicit value must win over the default.
  if (own(saved, 'contextWindow') && saved.contextWindow > 0) {
    config.contextWindow = saved.contextWindow;
    config.contextWindowExplicit = true;
  }
  if (own(saved, 'maxTokens') && saved.maxTokens > 0) {
    config.maxTokens = saved.maxTokens;
    config.maxTokensExplicit = true;
  }
  // Compaction is on by default in the app: silently dropping a long thread is
  // the worse default. A saved choice (including off) always wins, and an
  // explicit CONTEXT_COMPACTION in .env still overrides the app default.
  if (own(saved, 'contextCompaction')) config.contextCompaction = saved.contextCompaction === true;
  else if (!base.contextCompactionExplicit) config.contextCompaction = true;
  return config;
}

/** Persist the keyless starter provider only before the first desktop launch. */
export function seedFreshDesktopProvider(settings, teammatesFile, baseConfig, injectedConfig = false) {
  if (injectedConfig || fs.existsSync(settings.file) || fs.existsSync(teammatesFile)) return false;
  if (['provider', 'apiBase', 'apiKey', 'model'].some(key => baseConfig?.[key])) return false;
  settings.update({ provider: 'kilo' });
  return true;
}

export class DesktopSettingsStore {
  constructor(file) { this.file = file; this.data = {}; this.preserved = {}; this.providerNotice = null; }

  load() {
    this.preserved = {};
    this.providerNotice = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const saved = parsed.settings || {};
      // Loading an older build must not lock the user out of Settings. Reuse only
      // an explicitly saved compatible endpoint; applyDesktopSettings clears env
      // credentials so an absent endpoint cannot silently choose another service.
      const compatible = typeof saved.provider === 'string' && !providers.has(saved.provider);
      this.data = validatePatch(compatible ? { ...saved, provider: COMPATIBLE_PROVIDER } : saved);
      this.preserved = Object.fromEntries(Object.entries(saved).filter(([key]) => !keys.has(key) && !RETIRED_SETTINGS_KEYS.has(key)));
      if (compatible) this.providerNotice = this.data.customApiBase ? PROVIDER_COMPATIBILITY_NOTICE : PROVIDER_SETUP_NOTICE;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.data = {};
    }
    return this;
  }

  preview(patch) { return { ...this.data, ...validatePatch(patch) }; }

  save(next) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = path.join(path.dirname(this.file), `.${path.basename(this.file)}.${process.pid}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, settings: { ...this.preserved, ...next } }, null, 2), { mode: 0o600 });
      fs.renameSync(temp, this.file);
      try { fs.chmodSync(this.file, 0o600); } catch { /* Windows may ignore mode changes. */ }
    } finally {
      try { fs.unlinkSync(temp); } catch {}
    }
    this.data = next;
    return this;
  }

  update(patch) { return this.save(this.preview(patch)); }

  publicView(config) {
    const provider = this.data.provider || (config.apiBase && !['groq', 'kilo'].includes(config.provider) ? COMPATIBLE_PROVIDER : config.provider || 'copilot');
    return {
      provider,
      providerNotice: provider === COMPATIBLE_PROVIDER ? this.providerNotice : null,
      model: this.data.model || config.model || '',
      username: this.data.username || config.username || '',
      timeZone: this.data.timeZone || config.timeZone || '',
      profileSetupDone: Boolean(this.data.profileSetupDone),
      secretScrubbing: this.data.secretScrubbing !== false,
      secretWarningSeen: this.data.secretWarningSeen === true,
      customApiBase: this.data.customApiBase || (provider === COMPATIBLE_PROVIDER ? config.apiBase || '' : ''),
      appearance: this.data.appearance || 'graphite',
      contextWindow: this.data.contextWindow || 0,
      maxTokens: this.data.maxTokens || 0,
      // Reflect the value that actually applies: a saved choice, else the
      // effective config (env override or the app's default-on).
      contextCompaction: own(this.data, 'contextCompaction') ? this.data.contextCompaction === true : config.contextCompaction === true,
      permissionMode: this.data.permissionMode || 'auto',
      permissionModeConfirmedAt: this.data.permissionModeConfirmedAt || null,
      voiceWakeWord: own(this.data, 'voiceWakeWord') ? this.data.voiceWakeWord === true : config.voiceWakeWord !== false,
      voiceStopWord: own(this.data, 'voiceStopWord') ? this.data.voiceStopWord === true : config.voiceStopWord !== false,
      voiceIdleMs: own(this.data, 'voiceIdleMs') ? this.data.voiceIdleMs : (config.voiceIdleMs ?? VOICE_IDLE_LIMITS.default),
      voiceStandbyMs: own(this.data, 'voiceStandbyMs') ? this.data.voiceStandbyMs : (config.voiceStandbyMs ?? VOICE_STANDBY_LIMITS.default),
      voiceFollowUpMs: own(this.data, 'voiceFollowUpMs') ? this.data.voiceFollowUpMs : (config.voiceFollowUpMs ?? VOICE_FOLLOW_UP_LIMITS.default),
      imageApiBase: this.data.imageApiBase || config.imageApiBase || '',
      imageModel: this.data.imageModel || config.imageModel || 'gpt-image-1',
      hasImageApiKey: Boolean(this.data.imageApiKey || config.imageApiKey),
      hasUnsplashAccessKey: Boolean(this.data.unsplashAccessKey || config.unsplashAccessKey),
      hasPixabayApiKey: Boolean(this.data.pixabayApiKey || config.pixabayApiKey),
      hasCustomApiKey: Boolean(this.data.customApiKey || (provider === COMPATIBLE_PROVIDER && config.apiKey)),
      hasGroqKey: Boolean(own(this.data, 'groqApiKey') ? this.data.groqApiKey : config.groqApiKey),
      hasKiloKey: Boolean(this.data.kiloApiKey || (provider === 'kilo' && config.apiKey)),
      hasComposioKey: Boolean(own(this.data, 'composioApiKey') ? this.data.composioApiKey : config.composioApiKey),
      hasSarvamKey: Boolean(own(this.data, 'sarvamApiKey') ? this.data.sarvamApiKey : config.sarvamApiKey),
      hasBasetenKey: Boolean(own(this.data, 'basetenApiKey') ? this.data.basetenApiKey : config.basetenApiKey),
      voiceProvider: own(this.data, 'voiceProvider') ? this.data.voiceProvider : config.voiceProvider || DEFAULT_DESKTOP_VOICE_PROVIDER,
      voiceApiBase: own(this.data, 'voiceApiBase') ? this.data.voiceApiBase : config.voiceApiBase || '',
      voiceModel: own(this.data, 'voiceModel') ? this.data.voiceModel : config.voiceModel || '',
      hasVoiceApiKey: Boolean(own(this.data, 'voiceApiKey') ? this.data.voiceApiKey : config.voiceApiKey),
      micDevice: own(this.data, 'micDevice') ? this.data.micDevice : config.micDevice || '',
      voiceOutputDevice: own(this.data, 'voiceOutputDevice') ? this.data.voiceOutputDevice : config.voiceOutputDevice || '',
    };
  }
}

export async function testCustomProvider({ apiBase, apiKey = '', fetchImpl = fetch }) {
  const base = normalizeApiBase(apiBase);
  if (!base) throw new Error('Enter the provider API URL first');
  let response;
  try {
    response = await fetchImpl(`${base}/models`, {
      headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('Connection timed out after 8 seconds');
    throw new Error('Could not reach the provider. Check the URL and network.');
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error('Provider returned HTTP 401. Use the combined token `wk-<id>.ws-<secret>` (both parts, joined by a dot) and a URL ending in /v1.');
    throw new Error(`Provider returned HTTP ${response.status}. Check the URL and API key.`);
  }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.data)) throw new Error('The endpoint did not return a valid model list');
  return { ok: true, models: body.data.length, status: response.status };
}
