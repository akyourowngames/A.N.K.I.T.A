import { CompatibleClient, resolveProvider, pickModel, providerClientOptions } from './provider.mjs';
import { CopilotClient, resolveGithubToken, deviceLogin, writeAuth } from './auth.mjs';
import { modelContextWindow } from './model-capabilities.mjs';
import { applyCustomProviderSelection } from './custom-providers.mjs';

/**
 * Connect one named custom provider slot and pick its model. The model list may
 * be empty (many local endpoints), so an explicit or configured model is trusted
 * by pickModel instead of failing.
 */
export async function connectCustomProvider({ slot, config = {}, model = "", useTools = true, CompatibleClientClass = CompatibleClient } = {}) {
  if (!slot?.apiBase) throw new Error(`Custom provider${slot?.index ? ` ${slot.index}` : ''} has no API base`);
  const wanted = String(model || slot.model || "").trim();
  const client = new CompatibleClientClass({
    apiBase: slot.apiBase,
    apiKey: slot.apiKey,
    model: wanted,
    contextWindow: config.contextWindow,
  });
  const models = await client.models();
  const picked = pickModel(models, wanted, useTools);
  client.configuredModel = picked.id;
  return { client, models, model: picked.id, provider: { name: slot.id, label: slot.name }, picked };
}

/** Shared provider bootstrap for terminal and desktop front ends. */
export async function createSession({
  config,
  onDeviceCode,
  CopilotClientClass = CopilotClient,
  CompatibleClientClass = CompatibleClient,
  resolveToken = resolveGithubToken,
  login = deviceLogin,
} = {}) {
  // A custom-slot selector may arrive from --model or a saved desktop setting;
  // resolve it before the provider branch so the right endpoint is connected.
  if (config.model && !config.customProvider) applyCustomProviderSelection(config, config.model);
  const provider = config.provider === 'custom'
    ? { name: 'custom', label: 'Custom provider', apiBase: config.apiBase, apiKey: config.apiKey, defaultModel: '', keyless: !config.apiKey }
    : resolveProvider(config.provider);
  if (!provider) throw new Error(`Unknown provider "${config.provider}"`);
  if (provider.name === 'custom' && !config.apiBase) throw new Error('Custom provider API URL is required');
  if (provider.name !== 'copilot' && !config.apiBase) {
    config.apiBase = (provider.baseUrlConfig && config[provider.baseUrlConfig]) || provider.apiBase;
    config.apiKey ||= provider.apiKey || (provider.keyConfig && config[provider.keyConfig]) || '';
    config.model ||= (provider.modelConfig && config[provider.modelConfig]) || provider.defaultModel || '';
  }

  let client;
  if (config.apiBase) {
    client = new CompatibleClientClass({ apiBase: config.apiBase, apiKey: config.apiKey, model: config.model, contextWindow: config.contextWindow, freeOnly: Boolean(provider.anonymousFreeOnly && config.apiBase === provider.apiBase), ...providerClientOptions(provider, config) });
  } else {
    let token = resolveToken();
    if (!token) {
      token = await login(onDeviceCode ? { onDeviceCode, log: () => {}, write: () => {} } : {});
      writeAuth({ github_token: token, saved_at: new Date().toISOString() });
    }
    client = new CopilotClientClass(token);
    await client.ensureToken();
  }

  let tool = null;
  if (config.toolProvider || config.toolModel) {
    const selected = resolveProvider(config.toolProvider || config.provider);
    if (!selected) throw new Error(`Unknown tool provider "${config.toolProvider}"`);
    const model = config.toolModel || selected.defaultModel || config.model;
    const base = config.toolApiBase || selected.apiBase;
    if (base) {
      const key = config.toolApiKey || selected.apiKey || (selected.keyConfig && config[selected.keyConfig]) || '';
      tool = { client: new CompatibleClientClass({ apiBase: base, apiKey: key, model, contextWindow: config.contextWindow, ...providerClientOptions(selected, config) }), model };
    } else if (client instanceof CopilotClientClass) {
      tool = { client, model };
    } else {
      const token = resolveToken();
      if (!token) throw new Error('The tool model needs a GitHub login');
      const toolClient = new CopilotClientClass(token);
      await toolClient.ensureToken();
      tool = { client: toolClient, model };
    }
  }

  const models = await client.models();
  const picked = pickModel(models, config.model, config.tools);
  config.contextWindow = modelContextWindow({ ...config, client, model: picked.id, models });
  if (tool) {
    const toolModels = tool.client === client ? models : await tool.client.models();
    tool.contextWindow = modelContextWindow({ client: tool.client, model: tool.model, models: toolModels, contextWindow: config.contextWindow });
  }
  return { client, tool, models, model: picked.id, provider, picked };
}
