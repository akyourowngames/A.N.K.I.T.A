/**
 * Voice-planner provider ids shared by the runtime, desktop settings and UI.
 *
 * `baseten` is the desktop default: it serves the Meta planner without changing
 * typed-chat settings. `custom` is any OpenAI-compatible `/chat/completions`
 * endpoint configured in Settings → Voice with its own URL, key and model.
 */
export const DEFAULT_DESKTOP_VOICE_PROVIDER = 'baseten';
export const VOICE_COMPATIBLE_PROVIDER = 'custom';
export const DESKTOP_VOICE_PROVIDERS = Object.freeze([DEFAULT_DESKTOP_VOICE_PROVIDER, VOICE_COMPATIBLE_PROVIDER]);
