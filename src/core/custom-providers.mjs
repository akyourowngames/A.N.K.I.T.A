/**
 * Named custom provider slots (CUSTOM_1_* … CUSTOM_5_*).
 *
 * A slot is an OpenAI-compatible endpoint with an optional default model. The
 * selectors below are the runtime handles used by `/model`, `--model` and the
 * desktop model picker: `custom3` picks slot 3's default model, while
 * `custom3/<model>` (or `custom3:<model>`) picks an explicit model from it.
 * Pure data helpers: no I/O, so config, CLI and desktop can share them.
 */

/** Slots the config parser and selectors understand. Kept in one place so the
 * env names, flat config fields and selector regex never drift apart. */
export const CUSTOM_PROVIDER_SLOTS = 5;

/** PROVIDER value used for any OpenAI-compatible endpoint without a preset. */
export const CUSTOM_PROVIDER_NAME = "custom";

/** Fields each slot carries, in the order the flat config fields are built. */
export const CUSTOM_PROVIDER_FIELDS = ["name", "apiBase", "apiKey", "model"];

/** Env suffix per field, so CUSTOM_3_API_BASE is never re-spelled by hand. */
export const CUSTOM_PROVIDER_ENV = { name: "NAME", apiBase: "API_BASE", apiKey: "API_KEY", model: "MODEL" };

/** `custom<1..5>` with an optional `/` or `:` model suffix. */
const SELECTOR = new RegExp(`^${CUSTOM_PROVIDER_NAME}([1-${CUSTOM_PROVIDER_SLOTS}])(?:[/:\\s]+(.+))?$`, "i");

/** Stable runtime id for a slot index (1-based). */
export function customProviderId(index) {
  return `${CUSTOM_PROVIDER_NAME}${index}`;
}

/** Flat config field for one slot field, e.g. customProvider3ApiKey. */
export function customProviderConfigKey(index, field) {
  return `customProvider${index}${field[0].toUpperCase()}${field.slice(1)}`;
}

/**
 * Configured slots, in index order. A slot counts as configured once it has an
 * API base; name and key are optional (local endpoints are often keyless).
 */
export function customProviderSlots(config = {}) {
  const slots = [];
  for (let index = 1; index <= CUSTOM_PROVIDER_SLOTS; index++) {
    const read = field => String(config[customProviderConfigKey(index, field)] ?? "").trim();
    const apiBase = read("apiBase");
    if (!apiBase) continue;
    slots.push({
      index,
      id: customProviderId(index),
      name: read("name") || `Custom provider ${index}`,
      apiBase,
      apiKey: read("apiKey"),
      model: read("model"),
    });
  }
  return slots;
}

/**
 * Parse a selector into its slot index and optional model. Anything that is not
 * a slot selector (`gpt-4o`, `custom6`, …) returns null so callers can keep
 * treating it as a plain model id.
 */
export function parseCustomProviderSelector(selector) {
  const text = String(selector ?? "").trim();
  const match = SELECTOR.exec(text);
  if (!match) return null;
  return { index: Number(match[1]), model: (match[2] || "").trim() };
}

/** Resolve a selector against configured slots; null when the slot is unset. */
export function resolveCustomProvider(config, selector) {
  const parsed = parseCustomProviderSelector(selector);
  if (!parsed) return null;
  const slot = customProviderSlots(config).find(item => item.index === parsed.index);
  if (!slot) return null;
  return { ...slot, model: parsed.model || slot.model };
}

/**
 * Point a config at a slot, in place, the same way API_BASE/API_KEY do. The
 * selected slot is kept on `customProvider` so callers can label the session.
 */
export function applyCustomProviderSelection(config, selector) {
  const slot = resolveCustomProvider(config, selector);
  if (!slot) return null;
  config.provider = CUSTOM_PROVIDER_NAME;
  config.apiBase = slot.apiBase;
  config.apiKey = slot.apiKey;
  config.model = slot.model;
  config.customProvider = slot;
  return slot;
}

/** Model-picker entries for configured slots, one per slot's default model. */
export function customProviderModelEntries(config = {}) {
  return customProviderSlots(config).map(slot => ({
    id: slot.model ? `${slot.id}/${slot.model}` : slot.id,
    name: slot.model || `${slot.name} · auto`,
    vendor: slot.name,
    context: null,
    tools: null,
    customProvider: slot.id,
    apiBase: slot.apiBase,
  }));
}
