/**
 * Voice-planner provider ids shared by the runtime, desktop settings and UI.
 *
 * `default` (the desktop default) reuses whichever provider and model are set as
 * the typed-chat default. `baseten` is the optional dedicated Meta planner that
 * does not change typed-chat settings. `custom` is any OpenAI-compatible
 * `/chat/completions` endpoint configured in Settings → Voice with its own URL,
 * key and model.
 */
export const VOICE_DEFAULT_PROVIDER = 'default';
export const VOICE_BASETEN_PROVIDER = 'baseten';
export const DEFAULT_DESKTOP_VOICE_PROVIDER = VOICE_DEFAULT_PROVIDER;
export const VOICE_COMPATIBLE_PROVIDER = 'custom';
export const DESKTOP_VOICE_PROVIDERS = Object.freeze([VOICE_DEFAULT_PROVIDER, VOICE_BASETEN_PROVIDER, VOICE_COMPATIBLE_PROVIDER]);
export const VOICE_API_REQUIRED_MESSAGE = 'Voice needs an API-backed conversation. Choose a model in Settings first.'; // Shared setup guard for status, session start and direct engine calls.
