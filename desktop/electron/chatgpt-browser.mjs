import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { createCompanionBridge } from '../../services/chatgpt-bridge/server.mjs';
import { GATEWAY_TOKEN_BYTES, LEGACY_NATIVE_TOOL_SURFACES, NATIVE_TOOL_SURFACES } from '../../src/integrations/chatgpt-browser/protocol.mjs';
import { MODEL_MODES, MAX_REQUEST_IDS, BRIDGE_READY_STATUS, BRIDGE_SECRET_NAME, browserWire, conversationFromUrl, openingFromUrl, OPENING_FRAGMENT_KEY, OBSERVATION_MAX_AGE_MS, SEND_READY_POLL_MS, CONVERSATION_PATTERN } from '../../services/chatgpt-bridge/config.mjs';
import { pumpBoundBrowser } from '../chatgpt-companion/background.mjs';
import { ChatGptWindow } from './chatgpt-window.mjs';
import { SignInTransfer, importSessionCookies } from './chatgpt-sign-in.mjs';
import { openChromeSession } from './chatgpt-chrome-launch.mjs';
import { BrowserOperationStore, sameOperationBinding } from '../../src/integrations/chatgpt-browser/operation-store.mjs';
import { PersistentToolReceipts } from '../../src/integrations/chatgpt-browser/tool-receipts.mjs';
import { createToolGateway } from '../../src/integrations/chatgpt-browser/tool-gateway.mjs';
import { DurableProfileState } from '../../src/integrations/chatgpt-browser/durable-profile.mjs';
import { NativeTunnel, nativeTunnelArtifact, NATIVE_TUNNEL_ID_PATTERN, NATIVE_TUNNEL_SECRET_PREFIX, NATIVE_TUNNEL_RESOURCE_DIRECTORY } from '../../src/integrations/chatgpt-browser/native-tunnel.mjs';
import { BrowserDelivery } from '../../src/integrations/chatgpt-browser/delivery.mjs';
import { ChatGptRuntime } from '../../src/integrations/chatgpt-browser/runtime.mjs';
import { verifyCompanionResources } from './chatgpt-resources.mjs';
import { validateMentionNames, APP_MENTION_PATH_PATTERN, APP_TAG_REJECTION_CODE, RETRYABLE_APP_TAG_REASONS } from '../../src/integrations/chatgpt-browser/app-mentions.mjs';
import { connectorScope, provenConnectorApps, MAX_CONNECTOR_SCOPES } from '../../src/integrations/chatgpt-browser/connector-identity.mjs';
import { CHILD_RULES, presetFor, SUBAGENT_DEFAULTS, SUBAGENT_EVENT, SUBAGENT_MESSAGE_BYTES, SUBAGENT_PARENT_TARGET, SUBAGENT_SEND_ACTION, SUBAGENT_STATUS, SUBAGENT_TYPES, SUMMARY_MAX_BYTES } from '../../src/core/subagents/registry.mjs';
import { readChatList } from '../chatgpt-companion/chat-list.mjs';
import { CHATGPT_BROWSER_PROVIDER, CHATGPT_CONNECTION_CHANGED, CHATGPT_PROFILE_DIRECTORY, CHATGPT_SETUP_MESSAGE, CHATGPT_NATIVE_SURFACES, CHATGPT_BROWSER_MODES } from '../shared/chatgpt-browser.mjs';

const COMPANION_RESOURCE_DIRECTORY = 'desktop/chatgpt-companion'; // Bundled resource contract; caller supplies its discovered root.
const INSPECTION_HOST = Symbol('nativeDiscoveryHost'); // Schema observation never shares a workflow's execution counters.
const NATIVE_PREFERENCES_FILE = 'native-connections.json'; // Profile-local tunnel IDs/intent only; key bytes live in SecureStore.
const NATIVE_PREFERENCES_VERSION = 1; // Unsupported native setup state fails closed.
const LEGACY_NATIVE_SURFACES = Object.keys(LEGACY_NATIVE_TOOL_SURFACES); // Older per-tool-group IDs accepted only while migrating saved setup.
const NATIVE_SURFACE_MIGRATION_ORDER = Object.freeze([NATIVE_TOOL_SURFACES.core, ...LEGACY_NATIVE_SURFACES]); // Keep an active Core tunnel first; otherwise keep the prior full-tool connection.
const LEGACY_NATIVE_APP_NAMES = Object.freeze({ [NATIVE_TOOL_SURFACES.core]: 'ANKITA Core', [LEGACY_NATIVE_TOOL_SURFACES.plugins]: 'ANKITA Plugins',
  [LEGACY_NATIVE_TOOL_SURFACES.desktop]: 'ANKITA Desktop' }); // Previous generated names become the single Core default.
const SESSION_VERSION = 1; // Encrypted pairing custody; unknown formats require a fresh explicit connection.
const NATIVE_SETUP_CHANGED_MESSAGE = 'Native connection changed or stopped during setup'; // Shared late-setup refusal; Stop must not launch a helper after an asynchronous credential operation.
const BROWSER_WORKER_UNAVAILABLE_MESSAGE = 'ChatGPT workers need a ready ANKITA ChatGPT connection and native tools.';
const BROWSER_WORKER_BACKGROUND_MESSAGE = 'ChatGPT workers must finish in their own chat before the parent can continue.';
const BROWSER_WORKER_PROMPT_LABEL = 'Worker task';
const BROWSER_WORKER_FAILED_MESSAGE = 'The ChatGPT worker could not finish. Check its separate chat before retrying.';
const BROWSER_WORKER_INVALID_MESSAGE = 'A valid worker type and nonempty prompt are required.';
const BROWSER_WORKER_MESSAGE_UNAVAILABLE = 'Only an active worker can send a message to its parent.';
const CHAT_PICKER_NOT_READY_MESSAGE = 'Connect Chrome before selecting a ChatGPT chat.';
const CHAT_PICKER_INVALID_MESSAGE = 'Choose a ChatGPT chat that is still open in Chrome.';
const CHAT_SELECTION_MESSAGE = 'Choose an existing ChatGPT chat in Settings → Providers before sending.';
const BROWSER_WORKER_PARENT_TARGET = SUBAGENT_PARENT_TARGET;
const BROWSER_WORKER_MESSAGE_DELIVERED = 'Message delivered to the parent activity panel.';
const BROWSER_WORKER_RESULT_BYTES = SUBAGENT_DEFAULTS.resultBytes;
const BROWSER_WORKER_SUMMARY_BYTES = SUMMARY_MAX_BYTES;
const BROWSER_WORKER_ACCEPTED_TYPES = new Set(SUBAGENT_TYPES);
const BROWSER_WORKER_SUCCESS_STATUS = SUBAGENT_STATUS.completed;
const BROWSER_WORKER_FAILURE_STATUS = SUBAGENT_STATUS.failed;
const BROWSER_WORKER_REJECTED_STATUS = SUBAGENT_STATUS.rejected;
const BROWSER_WORKER_CANCELLED_STATUS = SUBAGENT_STATUS.cancelled;
const BROWSER_WORKER_PROMPT_SEPARATOR = '\n\n';
const BROWSER_WORKER_MODES = new Set([CHATGPT_BROWSER_MODES.builtin, CHATGPT_BROWSER_MODES.chrome]);
const capUtf8 = (value, limit) => {
  let result = '', bytes = 0;
  for (const character of String(value ?? '')) {
    const size = Buffer.byteLength(character);
    if (bytes + size > limit) break;
    result += character; bytes += size;
  }
  return result;
};
const INVALID_APP_SETTINGS_MESSAGE = 'Invalid ChatGPT app settings'; // Shared persisted/IPC validation failure, without echoing owner input.
const APP_NAME_SOURCE = Object.freeze({ user: 'user', history: 'history', default: 'default' }); // Persisted provenance for the selected ChatGPT app name.
const INVALID_AUTO_MENTION_MESSAGE = 'Invalid automatic app setting'; // Malformed saved toggle must not silently opt into app tags.
const ACTIVE_APP_SETTINGS_MESSAGE = 'Wait for the current reply before changing included apps'; // A dispatched reply retains its original app selection.
const BROWSER_SETUP_CHANGED_MESSAGE = 'The ChatGPT connection was closed or changed during setup'; // Late asynchronous window/bridge setup must not revive a disconnected owner.
/** Desktop owns credentials/workspace; companion owns only its explicitly selected browser tab. */
export class DesktopChatGptBrowser {
  constructor({ directory, resourceRoot, companionPath, getContext, toolHostForBinding, secureStore, nativeResourceRoot, nativeArtifact,
    windowFactory = options => new ChatGptWindow(options),
    nativeTunnelFactory = options => new NativeTunnel(options), onCancelTools = async () => {}, history = value => value, emit = () => {} } = {}) {
    if (!directory || !resourceRoot || !getContext) throw new TypeError('Browser connection requires discovered profile/resources and host context');
    this.kind = CHATGPT_BROWSER_PROVIDER; this.directory = path.join(directory, CHATGPT_PROFILE_DIRECTORY);
    this.extensionPath = companionPath ?? path.join(resourceRoot, COMPANION_RESOURCE_DIRECTORY); this.getContext = getContext; this.history = history; this.emit = emit;
    this.toolHostForBinding = toolHostForBinding; this.nativeHosts = new Map(); this.gateway = null; this.gatewayBinding = null;
    this.onCancelTools = onCancelTools;
    this.secureStore = secureStore; this.nativeTunnelFactory = nativeTunnelFactory; this.nativeTunnels = new Map(); this.nativePreferences = {}; this.savedNativeKeys = new Set();
    this.nativeStarting = new Map(); // Reserve IDs before gateway/key awaits so simultaneous connection cards cannot race.
    this.appPreferences = { appNames: Object.fromEntries(CHATGPT_NATIVE_SURFACES.map(surface => [surface.id, surface.name])), autoMention: true };
    this.historicalName = null; this.historicalNameLooked = false; // One process-local read of evidence that this account accepted an app tag.
    this.appTagNotice = null;
    this.ownedChats = []; // Visible ChatGPT sidebar chats read directly from the owned window.
    this.nativeArtifact = nativeArtifact ?? nativeTunnelArtifact({ resourceRoot: nativeResourceRoot ?? path.join(resourceRoot, 'desktop', NATIVE_TUNNEL_RESOURCE_DIRECTORY) });
    this.nativeSettings = new DurableProfileState({ directory: this.directory, filename: NATIVE_PREFERENCES_FILE,
      initial: () => ({ version: NATIVE_PREFERENCES_VERSION, tunnels: {} }) });
    this.nativePreferencesMigrated = false;
    this.runtime = null; this.bridge = null;
    this.mode = CHATGPT_BROWSER_MODES.legacy; this.windowFactory = windowFactory;
    this.connectorApps = {}; this.savedChats = new Map();
    this.waitingSends = new Map(); this.connectionVersion = 0; this.signInSequence = 0;
    this.activeBrowserWorker = null;
  }
  async init() {
    if (this.initialized) return this;
    this.initialized = true;
    const preferences = await this.readNativePreferences(); this.mode = preferences.browserMode ?? CHATGPT_BROWSER_MODES.legacy;
    if (this.mode === CHATGPT_BROWSER_MODES.builtin) return this; // Saved sign-in does not authorize a browser/action launch on app startup.
    if (this.savedNativeKeys.has(BRIDGE_SECRET_NAME)) {
      try {
        const saved = await this.secureStore.withSecret(BRIDGE_SECRET_NAME, value => JSON.parse(value));
        if (saved?.version !== SESSION_VERSION || typeof saved.key !== 'string' || !saved.key) throw new Error('Unsupported saved pairing');
        if (saved.connection?.desired) {
          let recoveredChat = saved.connection.binding?.conversationId ?? null;
          try { recoveredChat ??= this.savedChats.get(this.browserOwner(this.getContext(saved.threadId))) ?? null; } catch { /* removed teammate/workspace */ }
          // Never reopen a blank opening automatically. A main conversation is
          // always an existing chat the owner selected.
          if (recoveredChat) {
            const connection = saved.connection.binding?.conversationId ? saved.connection : { ...saved.connection, binding: null };
            await this.openCompanion({ threadId: saved.threadId, key: saved.key, connection, autoConnect: this.mode === CHATGPT_BROWSER_MODES.chrome,
              targetUrl: `${browserWire.chatgptOrigin}/c/${recoveredChat}` });
          }
        }
      } catch (error) { this.recoveryIssue = error.code === 'EADDRINUSE' ? 'port-unavailable' : 'saved-connection-unavailable'; }
    }
    return this; // Recovery opens only its remembered loopback reader; never Chrome, a helper or an action transport.
  }
  async acceptedAppName() {
    try { return (await new BrowserOperationStore({ directory: this.directory }).historicalAppNames())[0] ?? null; }
    catch { return null; }
  }
  async readNativePreferences() {
    const current = await this.nativeSettings.run(state => ({ apps: state.apps }));
    const currentName = current.apps?.appNames?.[NATIVE_TOOL_SURFACES.core];
    if (!this.historicalNameLooked && (!currentName || currentName === LEGACY_NATIVE_APP_NAMES[NATIVE_TOOL_SURFACES.core])) {
      this.historicalNameLooked = true;
      this.historicalName = await this.acceptedAppName();
    }
    let adoptedNameForWrite = false;
    const loaded = await this.nativeSettings.run(state => {
      if (state.version !== NATIVE_PREFERENCES_VERSION || !state.tunnels || typeof state.tunnels !== 'object' || Array.isArray(state.tunnels) ||
          Object.entries(state.tunnels).some(([surface, value]) => ![...Object.keys(NATIVE_TOOL_SURFACES), ...LEGACY_NATIVE_SURFACES].includes(surface) ||
            !NATIVE_TUNNEL_ID_PATTERN.test(value?.tunnelId) || typeof value?.desired !== 'boolean')) throw new Error('Native connection settings are corrupt or unsupported');
      const apps = state.apps ?? {};
      const supportedAppNames = [...Object.keys(NATIVE_TOOL_SURFACES), ...LEGACY_NATIVE_SURFACES];
      if (typeof apps !== 'object' || Array.isArray(apps)) throw new Error(INVALID_APP_SETTINGS_MESSAGE);
      if (apps.appNames && (typeof apps.appNames !== 'object' || Array.isArray(apps.appNames) || Object.keys(apps.appNames).some(id => !supportedAppNames.includes(id)))) throw new Error(INVALID_APP_SETTINGS_MESSAGE);
      if (apps.legacyKeySurface !== undefined && !LEGACY_NATIVE_SURFACES.includes(apps.legacyKeySurface)) throw new Error(INVALID_APP_SETTINGS_MESSAGE);
      const sourceSurface = NATIVE_SURFACE_MIGRATION_ORDER.find(surface => state.tunnels[surface]?.desired) ??
        NATIVE_SURFACE_MIGRATION_ORDER.find(surface => state.tunnels[surface]) ??
        NATIVE_SURFACE_MIGRATION_ORDER.find(surface => apps.appNames?.[surface]);
      const selectedTunnel = sourceSurface ? state.tunnels[sourceSurface] : null;
      const appNameSurface = sourceSurface ?? NATIVE_SURFACE_MIGRATION_ORDER.find(surface => apps.appNames?.[surface]);
      const configuredName = appNameSurface ? apps.appNames?.[appNameSurface] : null;
      const explicitName = configuredName && configuredName !== LEGACY_NATIVE_APP_NAMES[appNameSurface] ? configuredName : null;
      // A generated Core default is not a useful explicit choice: if this account
      // already accepted another app name, use that proven name. Any other saved
      // name is the owner's choice and is never replaced.
      const savedDefaultName = !explicitName || configuredName === CHATGPT_NATIVE_SURFACES[0].name;
      const adoptedName = savedDefaultName && this.historicalName && this.historicalName !== CHATGPT_NATIVE_SURFACES[0].name ? this.historicalName : null;
      adoptedNameForWrite = Boolean(adoptedName);
      const coreName = adoptedName || explicitName || CHATGPT_NATIVE_SURFACES[0].name;
      const nameSource = adoptedName ? APP_NAME_SOURCE.history : apps.nameSource ?? (explicitName ? APP_NAME_SOURCE.user : APP_NAME_SOURCE.default);
      const appNames = { [NATIVE_TOOL_SURFACES.core]: coreName };
      validateMentionNames(Object.values(appNames));
      if (apps.autoMention !== undefined && typeof apps.autoMention !== 'boolean') throw new Error(INVALID_AUTO_MENTION_MESSAGE);
      this.appPreferences = { appNames, autoMention: apps.autoMention !== false };
      state.tunnels = selectedTunnel ? { [NATIVE_TOOL_SURFACES.core]: selectedTunnel } : {};
      state.apps = { ...apps, appNames, nameSource,
        ...(selectedTunnel && sourceSurface !== NATIVE_TOOL_SURFACES.core ? { legacyKeySurface: sourceSurface } : {}) };
      if (state.browser?.identities && typeof state.browser.identities === 'object' && !Array.isArray(state.browser.identities)) {
        for (const [key, rows] of Object.entries(state.browser.identities)) state.browser.identities[key] =
          Array.isArray(rows) ? rows.filter(row => row?.surface === sourceSurface && row.tunnelId === selectedTunnel?.tunnelId)
            .map(row => ({ ...row, surface: NATIVE_TOOL_SURFACES.core })) : [];
      }
      return { tunnels: state.tunnels, sourceSurface, secretSource: state.apps.legacyKeySurface ?? sourceSurface };
    }, !this.nativePreferencesMigrated || adoptedNameForWrite || current.apps?.nameSource === undefined);
    this.nativePreferencesMigrated = true;
    const preferences = loaded.tunnels;
    this.nativePreferences = preferences;
    let secretNames = await this.secureStore?.listSecrets?.() ?? [];
    if (loaded.secretSource && loaded.secretSource !== NATIVE_TOOL_SURFACES.core &&
        secretNames.some(item => item.name === NATIVE_TUNNEL_SECRET_PREFIX + loaded.secretSource) &&
        !secretNames.some(item => item.name === NATIVE_TUNNEL_SECRET_PREFIX + NATIVE_TOOL_SURFACES.core)) {
      await this.secureStore.withSecret(NATIVE_TUNNEL_SECRET_PREFIX + loaded.secretSource,
        secret => this.secureStore.saveSecret(NATIVE_TUNNEL_SECRET_PREFIX + NATIVE_TOOL_SURFACES.core, secret));
      secretNames = await this.secureStore.listSecrets();
    }
    if (loaded.secretSource && loaded.secretSource !== NATIVE_TOOL_SURFACES.core &&
        (secretNames.some(item => item.name === NATIVE_TUNNEL_SECRET_PREFIX + NATIVE_TOOL_SURFACES.core) ||
          !secretNames.some(item => item.name === NATIVE_TUNNEL_SECRET_PREFIX + loaded.secretSource))) {
      await this.nativeSettings.run(state => { if (state.apps?.legacyKeySurface === loaded.secretSource) delete state.apps.legacyKeySurface; }, true);
    }
    this.savedNativeKeys = new Set(secretNames.map(item => item.name));
    const browser = await this.nativeSettings.run(state => state.browser ?? {});
    this.connectorApps = browser.identities && typeof browser.identities === 'object' && !Array.isArray(browser.identities) ? browser.identities : {};
    this.savedChats = new Map(browser.chats && typeof browser.chats === 'object' && !Array.isArray(browser.chats) ? Object.entries(browser.chats) : []);
    return { tunnels: Object.fromEntries(Object.entries(preferences).map(([surface, value]) => [surface, value.tunnelId])),
      savedKeys: CHATGPT_NATIVE_SURFACES.filter(item => this.savedNativeKeys.has(NATIVE_TUNNEL_SECRET_PREFIX + item.id)).map(item => item.id),
      browserMode: browser.mode, ...this.appPreferences };
  }
  async saveAppPreferences({ appNames, autoMention } = {}) {
    if (this.runtime?.pending.size) throw new Error(ACTIVE_APP_SETTINGS_MESSAGE);
    if (!appNames || typeof appNames !== 'object' || Array.isArray(appNames) || Object.keys(appNames).some(id => !CHATGPT_NATIVE_SURFACES.some(surface => surface.id === id)) || typeof autoMention !== 'boolean') throw new Error(INVALID_APP_SETTINGS_MESSAGE);
    const names = Object.fromEntries(CHATGPT_NATIVE_SURFACES.map(surface => [surface.id, appNames[surface.id] ?? surface.name]));
    validateMentionNames(Object.values(names));
    const changedNames = JSON.stringify(names) !== JSON.stringify(this.appPreferences.appNames);
    await this.nativeSettings.run(state => { state.apps = { appNames: names, autoMention, nameSource: APP_NAME_SOURCE.user }; if (changedNames && state.browser) state.browser.identities = {}; }, true);
    const result = await this.readNativePreferences(); this.changed(); return result;
  }
  listModels() { return this.runtime?.listModels() ?? []; }
  getProvenApps(binding) {
    const rows = this.connectorApps[connectorScope(binding)];
    return (Array.isArray(rows) ? rows.slice(0, CHATGPT_NATIVE_SURFACES.length) : []).filter(app =>
      CHATGPT_NATIVE_SURFACES.some(surface => surface.id === app?.surface) && APP_MENTION_PATH_PATTERN.test(app?.path) &&
      app.tunnelId === this.nativePreferences[app.surface]?.tunnelId && app.name === this.appPreferences.appNames[app.surface])
      .map(app => ({ name: this.appPreferences.appNames[app.surface], path: app.path }));
  }
  async learnConnectorApps(binding, sightings) {
    if (!sightings?.length || !binding.conversationId) return;
    const receipts = (await new PersistentToolReceipts({ directory: this.directory }).list(binding)).filter(row =>
      !this.nativePreferences[row.owner?.surface]?.identitySince || row.startedAt >= this.nativePreferences[row.owner.surface].identitySince);
    const proven = provenConnectorApps(sightings, receipts).map(app => ({ ...app, tunnelId: this.nativePreferences[app.surface]?.tunnelId })), key = connectorScope(binding);
    if (!proven.length) return;
    const current = Array.isArray(this.connectorApps[key]) ? this.connectorApps[key] : [];
    const next = [...current.filter(old => !proven.some(app => app.surface === old.surface)), ...proven];
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    await this.nativeSettings.run(state => {
      state.browser ??= {}; state.browser.identities ??= {};
      if (!state.browser.identities[key] && Object.keys(state.browser.identities).length >= MAX_CONNECTOR_SCOPES) return;
      state.browser.identities[key] = next;
    }, true);
    await this.readNativePreferences();
  }
  view() {
    const view = this.runtime?.view() ?? this.bridge?.view();
    const tabs = this.mode === CHATGPT_BROWSER_MODES.chrome ? (this.bridge?.listTabs() ?? []).map(tab => ({
      id: tab.id, title: tab.title, homeTab: tab.homeTab, bound: tab.bound, conversationId: tab.conversationId ?? null,
    })) : [];
    const observedNativeAppName = view?.binding ? this.connectorApps[connectorScope(view.binding)]?.find(app =>
      app?.surface === NATIVE_TOOL_SURFACES.core && app?.tunnelId === this.nativePreferences[NATIVE_TOOL_SURFACES.core]?.tunnelId)?.name ?? null : null;
    const nativeTools = CHATGPT_NATIVE_SURFACES.map(surface => ({ id: surface.id,
      status: this.nativeTunnels.get(surface.id)?.view().status ?? 'setup-required',
      configured: Boolean(this.nativePreferences[surface.id]), hasSavedKey: this.savedNativeKeys.has(NATIVE_TUNNEL_SECRET_PREFIX + surface.id),
      available: Boolean(this.nativeArtifact?.binary && fs.existsSync(this.nativeArtifact.binary)) }));
    return view ? { status: view.status, mode: this.mode, replying: Boolean(this.runtime?.pending?.size || this.waitingSends.size), recoveryIssue: this.recoveryIssue ?? null, accountReady: view.accountReady, nativeAppTagsReady: view.nativeAppTagsReady, selectedModel: view.selectedModel, modelMode: view.modelMode, nativeTools,
      conversationId: view.binding?.conversationId ?? null, threadId: view.binding?.threadId ?? this.threadId, workspacePath: view.binding?.workspacePath ?? this.workspacePath,
      tabs, chats: this.mode === CHATGPT_BROWSER_MODES.builtin ? this.ownedChats : view.chats ?? [], observedNativeAppName, observationReason: view.observationReason, blockedReason: view.blockedReason, remoteStop: view.remoteStop, appTagNotice: this.appTagNotice ?? null, recoverable: this.runtime?.recoverable ?? [] } : { status: 'setup-required', mode: this.mode, selectedModel: null, threadId: null, conversationId: null, tabs, chats: [], observedNativeAppName: null, nativeTools, recoveryIssue: this.recoveryIssue ?? null, appTagNotice: this.appTagNotice ?? null };
  }
  changed() {
    const state = this.view(), signature = JSON.stringify(state);
    if (signature === this.lastView) return;
    this.lastView = signature; this.emit({ type: CHATGPT_CONNECTION_CHANGED, state });
  }
  async start({ threadId, mode = CHATGPT_BROWSER_MODES.legacy, signal } = {}) {
    if (this.openingAttempt) throw new Error('ChatGPT is already opening; wait for that window.');
    const control = new AbortController();
    const attempt = { cancelled: false, threadId, control, signal: signal ? AbortSignal.any([signal, control.signal]) : control.signal }; this.openingAttempt = attempt;
    try { return await this.startConnection({ threadId, mode }, attempt); }
    catch (error) { if (attempt.cancelled || attempt.signal.aborted) await this.close(); throw error; }
    finally { if (this.openingAttempt === attempt) this.openingAttempt = null; }
  }
  async startConnection({ threadId, mode }, attempt) {
    const assertSetup = () => { if (attempt.cancelled || attempt.signal.aborted) throw new Error(BROWSER_SETUP_CHANGED_MESSAGE); };
    assertSetup();
    if (this.runtime?.pending.size) throw new Error('Wait for the browser reply before changing its connection');
    if (this.bridge?.view().binding && !await this.runtime.delivery.canReplaceBinding(this.bridge.view().binding)) throw new Error('Resume the saved browser reply or confirm Stop before switching browser or teammate');
    const context = this.getContext(threadId);
    if (!context?.workspacePath || context.threadId !== threadId) throw new Error('Select a teammate and workspace for this browser conversation');
    verifyCompanionResources(this.extensionPath);
    if (!Object.values(CHATGPT_BROWSER_MODES).includes(mode)) throw new Error('Choose In ANKITA or In Chrome');
    await this.close({ keepWindows: true, transition: attempt }); assertSetup(); this.mode = mode; this.managedBrowserId = undefined; this.ownedChats = [];
    const key = randomBytes(GATEWAY_TOKEN_BYTES).toString('base64url');
    if (mode === CHATGPT_BROWSER_MODES.builtin) {
      const owner = this.browserOwner(context);
      const profile = await this.nativeSettings.run(state => ({ session: state.browser?.sessions?.[owner], conversationId: state.browser?.chats?.[owner] }));
      assertSetup();
      const connection = profile.session?.desired ? profile.session : undefined;
      const managedBrowserId = connection?.pairing?.browserId ?? randomUUID();
      const saved = connection?.binding?.conversationId ?? profile.conversationId;
      await this.openCompanion({ threadId, key, managedBrowserId,
        connection: connection && !connection.binding?.conversationId ? { ...connection, binding: null } : connection,
        targetUrl: saved ? `${browserWire.chatgptOrigin}/c/${saved}` : undefined });
      assertSetup();
      this.ownedWindow ??= this.windowFactory({ companionPath: this.extensionPath, onChange: () => { void this.pumpOwned(); } });
      const tab = await this.ownedWindow.open({ owner, tabId: connection?.binding?.tabId,
        url: saved ? `${browserWire.chatgptOrigin}/c/${saved}` : `${browserWire.chatgptOrigin}/`, reveal: true });
      assertSetup();
      this.ownedTabId = tab.id; this.managedBrowserId = managedBrowserId;
      this.ownedOpeningId = null; this.returnedOpening = false;
      await this.nativeSettings.run(state => { state.browser = { ...state.browser, mode }; }, true);
      await this.pumpOwned(); assertSetup(); return { state: this.view() };
    }
    const owner = this.browserOwner(context), saved = await this.nativeSettings.run(state => state.browser?.chats?.[owner]);
    assertSetup();
    // A main conversation must be an existing chat chosen by the owner. Do not
    // automatically turn a blank ChatGPT home into an ANKITA conversation.
    const targetUrl = saved ? `${browserWire.chatgptOrigin}/c/${saved}` : undefined;
    await this.openCompanion({ threadId, key, autoConnect: mode === CHATGPT_BROWSER_MODES.chrome, targetUrl }); this.recoveryIssue = null;
    assertSetup();
    if (mode === CHATGPT_BROWSER_MODES.chrome) {
      await this.nativeSettings.run(state => { state.browser = { ...state.browser, mode }; }, true);
      assertSetup();
      if (!this.bridge?.listTabs().length) await openChromeSession(targetUrl ?? `${browserWire.chatgptOrigin}/`, { signal: attempt.signal });
      assertSetup();
      return { state: this.view(), extensionPath: this.extensionPath };
    }
    return { pairingUrl: `${this.bridge.address}/#${key}`, extensionPath: this.extensionPath, state: this.view() }; // Owner-only setup return; never an event/log/settings value.
  }
  browserOwner(context) { return createHash('sha256').update(JSON.stringify([context.threadId, fs.realpathSync(context.workspacePath)])).digest('hex'); }
  gatewayOwnsBinding(binding) {
    return Boolean(binding && this.gatewayBinding && binding.leaseId === this.gatewayBinding.leaseId &&
      (sameOperationBinding(binding, this.gatewayBinding) || sameOperationBinding(binding, this.activeBrowserWorker?.binding)));
  }
  canRunSubagents(binding) {
    const modeReady = this.mode === CHATGPT_BROWSER_MODES.builtin ? Boolean(this.ownedWindow)
      : this.mode === CHATGPT_BROWSER_MODES.chrome && !this.managedBrowserId;
    return BROWSER_WORKER_MODES.has(this.mode) && Boolean(modeReady && this.bridge && this.runtime && this.gateway && !this.activeBrowserWorker &&
      this.bridge.view().status === BRIDGE_READY_STATUS && sameOperationBinding(binding, this.bridge.view().binding));
  }
  async runSubagent(parentBinding, args, callContext = {}) {
    const workerId = randomUUID(), parentCallId = callContext.callId ?? null;
    const type = String(args?.subagent_type ?? ''), preset = presetFor(type);
    const description = this.history(String(args?.description ?? type).trim());
    const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : '';
    const startedAt = Date.now(), toolsUsed = new Set();
    const receipt = (status, result, summary = result) => JSON.stringify({
      subagentId: workerId, parentCallId, subagentType: type, description,
      status, summary: capUtf8(summary, BROWSER_WORKER_SUMMARY_BYTES), result: capUtf8(result, BROWSER_WORKER_RESULT_BYTES),
      toolsUsed: [...toolsUsed], usage: null, durationMs: Date.now() - startedAt, transcript: null, depth: 1,
    });
    if (!preset || !BROWSER_WORKER_ACCEPTED_TYPES.has(type) || !prompt) return receipt(BROWSER_WORKER_REJECTED_STATUS, BROWSER_WORKER_INVALID_MESSAGE);
    if (args?.background === true) return receipt(BROWSER_WORKER_REJECTED_STATUS, BROWSER_WORKER_BACKGROUND_MESSAGE);
    if (!this.canRunSubagents(parentBinding)) return receipt(BROWSER_WORKER_REJECTED_STATUS, BROWSER_WORKER_UNAVAILABLE_MESSAGE);

    const bridge = this.bridge, runtime = this.runtime, window = this.ownedWindow, threadId = parentBinding.threadId;
    const ownedMode = this.mode === CHATGPT_BROWSER_MODES.builtin;
    const parentTabId = this.ownedTabId, parentOpeningId = this.ownedOpeningId, parentReturnedOpening = this.returnedOpening;
    const context = this.getContext(threadId), openingId = randomUUID();
    const owner = `${this.browserOwner(context)}:${workerId}`;
    const worker = { id: workerId, subagentId: workerId, binding: null, parent: parentBinding, parentCallId,
      subagentType: type, type, description, toolsUsed };
    this.activeBrowserWorker = worker;
    this.emit({ type: SUBAGENT_EVENT.start, threadId, subagentId: workerId, parentCallId, subagentType: type, description,
      prompt: this.history(prompt), depth: 1 });
    let resultText = '', status = BROWSER_WORKER_SUCCESS_STATUS, failure = null, childTab = null;
    try {
      await bridge.registerWorkerOpening(parentBinding, openingId);
      if (ownedMode) {
        childTab = await window.open({ owner, url: `${browserWire.chatgptOrigin}/#${OPENING_FRAGMENT_KEY}=${openingId}`, reveal: false });
        const tabs = await Promise.all([window.api.tabs.get(parentBinding.tabId), window.api.tabs.get(childTab.id)]);
        await bridge.reportTabs({ browserId: this.managedBrowserId, tabs });
        worker.binding = await bridge.activateWorker(parentBinding, { workerId, openingId, tabId: childTab.id,
          threadId, workspacePath: parentBinding.workspacePath });
        this.ownedTabId = childTab.id; this.ownedOpeningId = openingId; this.returnedOpening = true;
        await this.ownedPump;
        void this.pumpOwned();
      } else {
        await bridge.requestWorkerTarget(parentBinding, { workerId, openingId });
        const openingDeadline = Date.now() + OBSERVATION_MAX_AGE_MS;
        while (!childTab) {
          callContext.signal?.throwIfAborted();
          if (runtime !== this.runtime || runtime.closed || bridge !== this.bridge) throw new Error(BROWSER_SETUP_CHANGED_MESSAGE);
          childTab = (await bridge.listTabs()).find(tab => tab.browserId === parentBinding.browserId &&
            tab.openingId === openingId && tab.conversationId === null);
          if (childTab) break;
          if (Date.now() >= openingDeadline) throw new Error(CHATGPT_SETUP_MESSAGE);
          await pause(SEND_READY_POLL_MS, undefined, { signal: callContext.signal });
        }
        worker.binding = await bridge.activateWorker(parentBinding, { workerId, openingId, tabId: childTab.id,
          threadId, workspacePath: parentBinding.workspacePath });
      }
      const deadline = Date.now() + OBSERVATION_MAX_AGE_MS;
      while (bridge.view().status !== BRIDGE_READY_STATUS || !sameOperationBinding(bridge.view().binding, worker.binding)) {
        callContext.signal?.throwIfAborted();
        if (runtime !== this.runtime || runtime.closed || bridge !== this.bridge) throw new Error(BROWSER_SETUP_CHANGED_MESSAGE);
        if (Date.now() >= deadline) throw new Error(CHATGPT_SETUP_MESSAGE);
        await pause(SEND_READY_POLL_MS, undefined, { signal: callContext.signal });
      }
      await this.readNativePreferences();
      const appNames = this.appPreferences.autoMention ? CHATGPT_NATIVE_SURFACES
        .filter(surface => this.nativePreferences[surface.id]?.desired)
        .map(surface => this.appPreferences.appNames[surface.id]) : [];
      const workerMessage = [preset.systemPrompt, CHILD_RULES, `${BROWSER_WORKER_PROMPT_LABEL}: ${description}`, prompt].join(BROWSER_WORKER_PROMPT_SEPARATOR);
      const answer = await runtime.send({ threadId, text: workerMessage, appNames, signal: callContext.signal,
        onProgress: update => this.emit({ type: SUBAGENT_EVENT.delta, threadId, subagentId: workerId, parentCallId, text: this.history(update.text ?? '') }),
        onQueued: async () => { if (ownedMode) { await this.ownedPump; void this.pumpOwned(); } } });
      resultText = this.history(answer.text ?? '');
    } catch (error) {
      failure = error;
      status = callContext.signal?.aborted ? BROWSER_WORKER_CANCELLED_STATUS : BROWSER_WORKER_FAILURE_STATUS;
      resultText = callContext.signal?.aborted || error?.message
        ? this.history(String(error?.message ?? BROWSER_WORKER_FAILED_MESSAGE))
        : BROWSER_WORKER_FAILED_MESSAGE;
    } finally {
      try {
        if (worker.binding && bridge === this.bridge) await bridge.restoreWorker(parentBinding, workerId);
        else if (bridge === this.bridge) await bridge.releaseWorkerOpening(parentBinding, openingId);
        if (ownedMode) { this.ownedTabId = parentTabId; this.ownedOpeningId = parentOpeningId; this.returnedOpening = parentReturnedOpening; }
        if (this.activeBrowserWorker === worker) this.activeBrowserWorker = null;
        if (ownedMode && bridge === this.bridge) { await this.ownedPump; void this.pumpOwned(); }
      } catch (error) {
        failure ??= error; status = BROWSER_WORKER_FAILURE_STATUS;
        resultText = BROWSER_WORKER_FAILED_MESSAGE;
        this.recoveryIssue = 'owned-browser-unavailable';
        if (this.activeBrowserWorker === worker) this.activeBrowserWorker = null;
      }
    }
    const summary = this.history(resultText || failure?.message || BROWSER_WORKER_FAILED_MESSAGE);
    this.emit({ type: SUBAGENT_EVENT.end, threadId, subagentId: workerId, parentCallId, subagentType: type, description,
      status, summary: capUtf8(summary, BROWSER_WORKER_SUMMARY_BYTES), durationMs: Date.now() - startedAt, transcript: null,
      toolsUsed: [...toolsUsed], depth: 1 });
    return receipt(status, resultText || summary, summary);
  }
  browserWorkerControl(worker, args = {}) {
    if (this.activeBrowserWorker !== worker || args.action !== SUBAGENT_SEND_ACTION ||
        args.subagent_id !== BROWSER_WORKER_PARENT_TARGET || typeof args.message !== 'string' ||
        Buffer.byteLength(args.message) > SUBAGENT_MESSAGE_BYTES)
      return BROWSER_WORKER_MESSAGE_UNAVAILABLE;
    const message = this.history(args.message.trim());
    if (!message) return BROWSER_WORKER_MESSAGE_UNAVAILABLE;
    this.emit({ type: SUBAGENT_EVENT.message, threadId: worker.parent.threadId, subagentId: worker.subagentId,
      parentCallId: worker.parentCallId, messageId: randomUUID(), from: worker.subagentId, to: BROWSER_WORKER_PARENT_TARGET,
      message, createdAt: new Date().toISOString() });
    return BROWSER_WORKER_MESSAGE_DELIVERED;
  }
  async show() {
    if (this.mode === CHATGPT_BROWSER_MODES.builtin && this.threadId) return this.ownedWindow?.open({ owner: this.browserOwner(this.getContext(this.threadId)), reveal: true });
    this.bridge?.requestShow(); return this.view();
  }
  async selectChat(tabId) {
    if (this.mode !== CHATGPT_BROWSER_MODES.chrome || !this.bridge) throw new Error(CHAT_PICKER_NOT_READY_MESSAGE);
    const selected = this.bridge.listTabs().find(tab => tab.id === tabId);
    const context = this.getContext(this.threadId);
    if (!selected || !context?.workspacePath || context.threadId !== this.threadId) throw new Error(CHAT_PICKER_INVALID_MESSAGE);
    await this.bridge.bind({ browserId: selected.browserId, tabId: selected.id, conversationId: selected.conversationId,
      ...(selected.openingId ? { openingId: selected.openingId } : {}), threadId: context.threadId, workspacePath: fs.realpathSync(context.workspacePath) });
    this.changed();
    return this.view();
  }
  async refreshChats() {
    if (this.mode === CHATGPT_BROWSER_MODES.builtin) {
      if (!this.ownedWindow || !this.ownedTabId) throw new Error(CHAT_PICKER_NOT_READY_MESSAGE);
      const readings = await this.ownedWindow.api.scripting.executeScript({ target: { tabId: this.ownedTabId }, func: readChatList, args: [browserWire] });
      this.ownedChats = Array.isArray(readings[0]?.result) ? readings[0].result.slice(0, browserWire.maxChats) : [];
      this.changed(); return this.view();
    }
    if (!this.bridge?.requestChatList?.()) throw new Error(CHAT_PICKER_NOT_READY_MESSAGE);
    return this.view();
  }
  async openChat(conversationId) {
    if (typeof conversationId !== 'string' || !CONVERSATION_PATTERN.test('/c/' + conversationId)) throw new Error(CHAT_PICKER_INVALID_MESSAGE);
    if (this.mode === CHATGPT_BROWSER_MODES.builtin) {
      const context = this.threadId && this.getContext(this.threadId);
      if (!this.ownedWindow || !context?.workspacePath) throw new Error(CHAT_PICKER_NOT_READY_MESSAGE);
      this.ownedOpeningId = null;
      await this.ownedWindow.open({ owner: this.browserOwner(context), url: `${browserWire.chatgptOrigin}/c/${conversationId}`, reveal: true });
      await this.pumpOwned();
      return this.view();
    }
    if (!this.bridge?.requestOpenChat?.(conversationId)) throw new Error(CHAT_PICKER_INVALID_MESSAGE);
    return this.view();
  }
  startSignInTransfer() {
    this.signInStarting ??= this.openSignInTransfer().finally(() => { this.signInStarting = null; });
    return this.signInStarting;
  }
  async openSignInTransfer() {
    const version = this.connectionVersion, sequence = this.signInSequence, window = this.ownedWindow, tabId = this.ownedTabId;
    const current = () => version === this.connectionVersion && sequence === this.signInSequence && window === this.ownedWindow && !window?.closed && !this.runtime?.pending.size;
    if (this.mode !== CHATGPT_BROWSER_MODES.builtin || !this.ownedWindow || !this.ownedTabId) throw Error('Open ChatGPT in ANKITA first.');
    const binding = this.bridge.view().binding;
    if (this.runtime?.pending.size || (binding && !await this.runtime.delivery.canReplaceBinding(binding))) throw Error('Finish or stop the current reply before bringing your Chrome sign-in.');
    if (!current()) throw Error(BROWSER_SETUP_CHANGED_MESSAGE);
    this.signInTransfer ??= new SignInTransfer(); this.signInTransfer.cancel();
    await this.signInBridge?.close(); this.signInBridge = null;
    if (!current()) throw Error(BROWSER_SETUP_CHANGED_MESSAGE);
    this.signInTransfer.begin(current, async (cookies, owns) => {
      await this.nativeSettings.run(state => { if (owns() && state.browser) state.browser.identities = {}; }, true);
      if (!owns()) throw Error(BROWSER_SETUP_CHANGED_MESSAGE);
      this.connectorApps = {};
      const transaction = await importSessionCookies(window.sessionForTab(tabId), cookies, owns, () => !window.closed);
      const selected = this.bridge.view().binding;
      const destination = selected?.conversationId ? `${browserWire.chatgptOrigin}/c/${selected.conversationId}`
        : this.ownedOpeningId ? `${browserWire.chatgptOrigin}/#${OPENING_FRAGMENT_KEY}=${this.ownedOpeningId}` : `${browserWire.chatgptOrigin}/`;
      return { ...transaction, commit: () => {
        if (current()) void window.open({ owner: this.browserOwner(this.getContext(this.threadId)), url: destination, reveal: true }).catch(() => { this.recoveryIssue = 'owned-browser-unavailable'; this.changed(); });
        void this.pumpOwned();
      } };
    });
    const hostId = await this.nativeSettings.run(state => { state.browser ??= {}; state.browser.hostId ??= randomUUID(); return state.browser.hostId; }, true);
    if (!current()) { this.signInTransfer.cancel(); throw Error(BROWSER_SETUP_CHANGED_MESSAGE); }
    const key = randomBytes(GATEWAY_TOKEN_BYTES).toString('base64url');
    const transport = await createCompanionBridge({ config: { workspacePath: this.workspacePath, threadId: this.threadId, autoConnect: true, signInOnly: true, hostId },
      secrets: { withSecret: async (_name, use) => use(key) }, getSignInOffer: () => this.signInTransfer.pending(),
      acceptSignIn: (...args) => this.signInTransfer.accept(...args) });
    if (!current()) { this.signInTransfer.cancel(); await transport.close(); throw Error(BROWSER_SETUP_CHANGED_MESSAGE); }
    this.signInBridge = transport;
    return { waiting: true }; // No cookie, token or local capability leaves this owner action.
  }
  pumpOwned() {
    if (this.ownedPump) return this.ownedPump;
    this.ownedPump = this.runOwnedPump().finally(() => { this.ownedPump = null; });
    return this.ownedPump;
  }
  async runOwnedPump() {
    clearTimeout(this.ownedTimer);
    if (this.mode !== CHATGPT_BROWSER_MODES.builtin || !this.ownedWindow || !this.bridge || !this.ownedTabId) return;
    const bridge = this.bridge, version = this.connectionVersion, window = this.ownedWindow;
    const { threadId, workspacePath, managedBrowserId, ownedTabId } = this;
    const current = () => this.bridge === bridge && this.connectionVersion === version;
    try {
      let tab = await window.api.tabs.get(ownedTabId);
      const destination = new URL(tab.url);
      if (current() && !bridge.view().binding && this.ownedOpeningId && !this.returnedOpening && destination.origin === browserWire.chatgptOrigin && destination.pathname === '/' && !openingFromUrl(tab.url)) {
        this.returnedOpening = true;
        destination.hash = new URLSearchParams({ [OPENING_FRAGMENT_KEY]: this.ownedOpeningId }).toString();
        tab = await window.open({ owner: this.browserOwner(this.getContext(threadId)), url: destination.href }); // One owned home return after login; never retarget a known or unsettled conversation.
      }
      const conversationId = conversationFromUrl(tab.url), openingId = openingFromUrl(tab.url);
      if (!current()) return;
      const reported = await bridge.reportTabs({ browserId: managedBrowserId, activeTabId: tab.id, tabs: [tab] });
      if (!current()) return;
      if (reported.binding?.conversationId === null) this.ownedOpeningId = reported.binding.openingId;
      else if (reported.binding?.conversationId) this.ownedOpeningId = null;
      if ((conversationId || openingId) && !bridge.view().binding) {
        await bridge.bind({ browserId: managedBrowserId, tabId: tab.id, conversationId, openingId: conversationId ? undefined : openingId, threadId, workspacePath });
      }
      if (!current()) return;
      await pumpBoundBrowser(window.api, bridge, browserWire);
      if (current()) this.recoveryIssue = null;
    } catch { if (current()) this.recoveryIssue = 'owned-browser-unavailable'; }
    finally {
      this.changed();
      if (current()) { this.ownedTimer = setTimeout(() => { void this.pumpOwned(); }, browserWire.pollMs); this.ownedTimer.unref?.(); }
    }
  }
  async openCompanion({ threadId, key, connection, managedBrowserId, autoConnect = false, openingId, targetUrl } = {}) {
    const version = this.connectionVersion;
    const context = this.getContext(threadId);
    if (context?.threadId !== threadId || !context?.workspacePath) throw new Error('Saved pairing no longer owns this teammate');
    const store = new BrowserOperationStore({ directory: this.directory });
    let runtime;
    const delivery = new BrowserDelivery({ store, transform: this.history, onEvent: event => runtime?.deliveryEvent(event) });
    this.threadId = threadId; this.workspacePath = fs.realpathSync(context.workspacePath);
    const encrypted = await this.secureStore?.available?.();
    const pairingStore = encrypted ? { load: async () => connection,
      save: value => this.secureStore.saveSecret(BRIDGE_SECRET_NAME, JSON.stringify({ version: SESSION_VERSION, threadId, key, connection: value })) } : undefined;
    const owner = this.browserOwner(context);
    const hostId = autoConnect ? await this.nativeSettings.run(state => {
      state.browser ??= {}; state.browser.hostId ??= randomUUID(); return state.browser.hostId;
    }, true) : undefined; // Stable profile identity: an OS port alone cannot identify the intended local app.
    const ownedStore = { load: async () => connection, save: value => this.nativeSettings.run(state => {
      state.browser ??= {}; state.browser.sessions ??= {}; state.browser.sessions[owner] = value;
      if (value.binding?.conversationId) { state.browser.chats ??= {}; state.browser.chats[owner] = value.binding.conversationId; }
    }, true) };
    const bridge = await createCompanionBridge({ config: { workspacePath: this.workspacePath, threadId, modelMode: MODEL_MODES.current, autoConnect, openingId, targetUrl, hostId, allowBlankOpening: false },
      managedBrowserId, secrets: { withSecret: async (_, use) => use(key) }, store: managedBrowserId ? ownedStore : pairingStore, delivery,
      onChange: () => this.changed(),
      getAppIdentities: binding => this.getProvenApps(binding),
      onObservation: async value => {
        if (version !== this.connectionVersion) return;
        this.changed();
        const workerBinding = this.activeBrowserWorker && sameOperationBinding(value.binding, this.activeBrowserWorker.binding);
        if (!workerBinding && value.binding.conversationId && this.savedChats.get(owner) !== value.binding.conversationId) await this.nativeSettings.run(state => {
          state.browser ??= {}; state.browser.chats ??= {}; state.browser.chats[owner] = value.binding.conversationId;
          this.savedChats.set(owner, value.binding.conversationId);
        }, true);
        if (!workerBinding) await this.learnConnectorApps(value.binding, value.appSightings);
        if (version !== this.connectionVersion) return;
        if (this.gatewayBinding && !this.gatewayOwnsBinding(value.binding)) await this.closeNative();
        if (value.blockedReason) await this.closeNative(value.binding);
      } });
    if (version !== this.connectionVersion) { await bridge.close(); throw new Error(BROWSER_SETUP_CHANGED_MESSAGE); }
    this.bridge = bridge;
    this.runtime = runtime = new ChatGptRuntime({ bridge, delivery, store, history: this.history,
      onCancel: binding => this.closeNative(binding), onEvent: () => this.changed(),
      onReadyBinding: async () => {
        for (const [surface, preference] of Object.entries(this.nativePreferences))
          if (preference.desired && !this.nativeTunnels.has(surface)) await this.startNativeTools({ surface });
      } });
    if (connection?.binding) await this.runtime.restore();
    this.changed();
  }
  async send(input) {
    const control = new AbortController();
    if (this.waitingSends.has(input.threadId)) throw new Error('This teammate is already connecting to ChatGPT');
    this.waitingSends.set(input.threadId, control);
    const signal = input.signal ? AbortSignal.any([input.signal, control.signal]) : control.signal;
    try {
    if ([CHATGPT_BROWSER_MODES.builtin, CHATGPT_BROWSER_MODES.chrome].includes(this.mode) && this.threadId !== input.threadId) await this.start({ threadId: input.threadId, mode: this.mode, signal });
    if (!this.runtime) throw new Error(CHATGPT_SETUP_MESSAGE);
    const runtime = this.runtime, deadline = Date.now() + OBSERVATION_MAX_AGE_MS;
    if (this.mode !== CHATGPT_BROWSER_MODES.legacy) while (runtime.view().status !== BRIDGE_READY_STATUS) {
      signal.throwIfAborted();
      if (runtime !== this.runtime || runtime.closed) throw new Error('The ChatGPT connection was closed');
      const status = runtime.view();
      if (status.status === 'select-tab' && !status.binding) throw new Error(CHAT_SELECTION_MESSAGE);
      if (Date.now() >= deadline) throw new Error(CHAT_SELECTION_MESSAGE);
      await pause(SEND_READY_POLL_MS, undefined, { signal });
    }
    signal.throwIfAborted();
    await this.readNativePreferences();
    const appNames = this.appPreferences.autoMention && input.includeTools !== false ? CHATGPT_NATIVE_SURFACES.filter(surface => this.nativePreferences[surface.id]?.desired).map(surface => this.appPreferences.appNames[surface.id]) : [];
    const run = names => runtime.send({ ...input, signal, appNames: names, onQueued: async operation => { await input.onQueued?.(operation); void this.pumpOwned(); } });
    this.appTagNotice = null;
    try { return await run(appNames); }
    catch (error) {
      // Resolution happens before the native Send click. A name mismatch must not
      // block the answer; retry once without tags and tell the owner why.
      if (error?.code !== APP_TAG_REJECTION_CODE || !RETRYABLE_APP_TAG_REASONS.includes(error.reason) || !appNames.length || signal.aborted) throw error;
      this.appTagNotice = `ChatGPT does not list “${appNames.join('”, “')}”. This message was sent without app tags, so ANKITA tools may not be included. Set the exact installed app name in Settings → Providers.`;
      this.changed();
      try { return await run([]); }
      catch (fallbackError) { this.appTagNotice = null; throw fallbackError; }
    }
    } finally { if (this.waitingSends.get(input.threadId) === control) this.waitingSends.delete(input.threadId); this.changed(); }
  }
  resume(input) { if (!this.runtime) throw new Error(CHATGPT_SETUP_MESSAGE); return this.runtime.resume(input); }
  async operation(operationId) {
    const operation = await this.runtime?.store.get(operationId);
    if (!operation || !sameOperationBinding(operation.binding, this.bridge?.view().binding)) throw new Error('Saved browser reply belongs to another connection');
    return operation;
  }
  async handoffReceipts(threadId) {
    const binding = this.bridge?.view().binding;
    if (!binding || binding.threadId !== threadId || fs.realpathSync(this.getContext(threadId).workspacePath) !== binding.workspacePath) throw new Error('Handoff must use the selected teammate and workspace');
    const records = await new PersistentToolReceipts({ directory: this.directory }).list(binding);
    const completed = records.filter(row => row.phase === 'settled' && !row.result.isError).map(row => ({ name: row.owner.name,
      result: row.result.content.filter(part => part.type === 'text').map(part => part.text).join('\n') }));
    const unresolved = records.filter(row => row.phase !== 'settled' || row.result.isError).map(row => ({ id: row.id, name: row.owner.name, phase: row.result?.isError ? 'error-or-unconfirmed' : row.phase }));
    for (const row of await this.runtime.store.list(binding)) if (['claimed', 'dispatched', 'accepted', 'uncertain'].includes(row.outcome)) unresolved.push({ id: row.id, name: 'browser reply', phase: row.outcome });
    return { completed, unresolved };
  }
  async consume(operationId) { await this.runtime?.store.consume(operationId, this.bridge.view().binding); await this.runtime?.restore(); this.changed(); }
  async disconnect() {
    try { await this.runtime?.close(); } finally { await this.bridge?.disconnect(); await this.close(); this.changed(); }
  }
  cancel(id) {
    this.signInSequence++; this.signInTransfer?.cancel();
    const waiting = this.waitingSends.get(id);
    waiting?.abort(new Error('Browser reply cancelled by user'));
    if (this.openingAttempt?.threadId === id) { this.openingAttempt.cancelled = true; this.openingAttempt.control.abort(); }
    return this.runtime?.cancel(id) ?? Boolean(waiting);
  }
  async startNativeTools({ surface, tunnelId, apiKey } = {}) {
    if (this.runtime?.pending.size) throw new Error('Wait for the current reply before changing native connections');
    if (!CHATGPT_NATIVE_SURFACES.some(item => item.id === surface)) throw new Error('Choose a supported native tool connection');
    await this.readNativePreferences();
    const selectedId = String(tunnelId ?? this.nativePreferences[surface]?.tunnelId ?? '').trim();
    if (!NATIVE_TUNNEL_ID_PATTERN.test(selectedId)) throw new Error('Enter the dedicated tunnel ID for this connection');
    if (this.nativeStarting.has(surface)) throw new Error('This native connection is already being set up');
    if (!this.nativeArtifact?.binary || !fs.existsSync(this.nativeArtifact.binary)) throw new Error('The reviewed native tunnel helper is missing from this installation');
    if (!this.secureStore?.withSecret) throw new Error('Secure native credential storage is unavailable');
    const attempt = { tunnelId: selectedId, cancelled: false };
    this.nativeStarting.set(surface, attempt);
    let tunnel;
    try {
      const gateway = await this.startNativeGateway(), name = NATIVE_TUNNEL_SECRET_PREFIX + surface;
      const assertSetup = () => {
        if (attempt.cancelled || this.nativeStarting.get(surface) !== attempt || !this.gatewayBinding ||
            !this.gatewayOwnsBinding(this.bridge?.view().binding) || this.gateway !== gateway || this.runtime?.closed)
          throw new Error(NATIVE_SETUP_CHANGED_MESSAGE);
      };
      assertSetup();
      if (apiKey?.trim()) await this.secureStore.saveSecret(name, apiKey.trim());
      assertSetup();
      await this.nativeTunnels.get(surface)?.close(); assertSetup();
      tunnel = this.nativeTunnelFactory({ binary: this.nativeArtifact.binary, sha256: this.nativeArtifact.sha256,
        companionBinary: this.nativeArtifact.companionBinary, companionSha256: this.nativeArtifact.companionSha256,
        surface, tunnelId: selectedId, endpointUrl: gateway.urls[surface], onChange: () => this.changed() });
      this.nativeTunnels.set(surface, tunnel);
      const started = await this.secureStore.withSecret(name, value => { assertSetup(); return tunnel.start({ apiKey: value }); });
      assertSetup();
      if (started === null) throw new Error('Enter a restricted tunnel key in this connection card');
      await this.nativeSettings.run(state => {
        assertSetup(); const previous = state.tunnels[surface];
        if (previous?.tunnelId !== selectedId && state.browser?.identities) for (const [key, rows] of Object.entries(state.browser.identities))
          state.browser.identities[key] = Array.isArray(rows) ? rows.filter(app => app?.surface !== surface) : [];
        state.tunnels[surface] = { tunnelId: selectedId, desired: true,
          identitySince: previous?.tunnelId === selectedId ? previous.identitySince : Date.now() }; // Epoch milliseconds: old requests cannot re-teach an app ID after replacing its tunnel.
      }, true);
      await this.readNativePreferences(); assertSetup(); this.changed(); return this.view();
    } catch (error) {
      await tunnel?.close(); if (tunnel && this.nativeTunnels.get(surface) === tunnel) this.nativeTunnels.delete(surface);
      this.changed(); throw error;
    } finally { if (this.nativeStarting.get(surface) === attempt) this.nativeStarting.delete(surface); apiKey = ''; }
  }
  async stopNativeTools({ surface } = {}) {
    if (!CHATGPT_NATIVE_SURFACES.some(item => item.id === surface)) throw new Error('Choose a supported native tool connection');
    const attempt = this.nativeStarting.get(surface); if (attempt) attempt.cancelled = true;
    await this.nativeSettings.run(state => { if (state.tunnels[surface]) state.tunnels[surface].desired = false; }, true);
    await this.nativeTunnels.get(surface)?.close(); this.nativeTunnels.delete(surface); await this.readNativePreferences(); this.changed(); return this.view();
  }
  async startNativeGateway() {
    const view = this.bridge?.view(), binding = view?.binding;
    if (view?.status !== BRIDGE_READY_STATUS || !binding || !this.toolHostForBinding) throw new Error('Connect an owned ChatGPT conversation before enabling native tools');
    if (this.runtime?.closed || await this.runtime?.store.isStopped(binding)) throw new Error('This browser connection was stopped; explicitly send after Stop confirmation to renew it');
    if (this.gateway && this.gatewayOwnsBinding(binding)) return this.gateway;
    if (this.gatewayStarting) return this.gatewayStarting;
    this.gatewayStarting = this.openNativeGateway(binding).finally(() => { this.gatewayStarting = null; });
    return this.gatewayStarting;
  }
  async openNativeGateway(binding) {
    await this.closeNative(this.gatewayBinding, { cancelPending: false }); // Replace an old gateway without cancelling the setup that requested this one.
    if (this.bridge?.view().status !== BRIDGE_READY_STATUS || !sameOperationBinding(this.bridge?.view().binding, binding) ||
        this.runtime?.closed || await this.runtime?.store.isStopped(binding)) throw new Error('Native connection changed or stopped during setup');
    this.gatewayBinding = binding;
    const receipts = new PersistentToolReceipts({ directory: this.directory, transform: this.history });
    const hostForLease = (leaseId, owner, requestId) => {
      const current = this.bridge?.view(), target = owner ?? current?.binding;
      const worker = this.activeBrowserWorker && sameOperationBinding(target, this.activeBrowserWorker.binding) ? this.activeBrowserWorker : null;
      if (leaseId !== binding.leaseId || current?.status !== BRIDGE_READY_STATUS || !this.gatewayOwnsBinding(current.binding) ||
          !sameOperationBinding(this.gatewayBinding, binding) || (target && !sameOperationBinding(target, binding) && !worker) ||
          (owner && !sameOperationBinding(owner, current.binding))) throw new Error('Native tool connection no longer owns this conversation');
      const key = `${target?.epoch ?? binding.epoch}:${requestId ?? INSPECTION_HOST.description}`;
      if (!this.nativeHosts.has(key)) {
        if (this.nativeHosts.size >= MAX_REQUEST_IDS) throw new Error('Native tool workflow capacity reached');
        this.nativeHosts.set(key, this.toolHostForBinding(target, worker));
      }
      return this.nativeHosts.get(key);
    };
    try {
      const gateway = await createToolGateway({ leaseId: binding.leaseId, receipts, hostForLease,
        resolveRequestOwner: input => this.bridge.resolveRequestOwner(input) });
      if (!sameOperationBinding(this.gatewayBinding, binding) || !this.gatewayOwnsBinding(this.bridge?.view().binding) || this.runtime?.closed) {
        await gateway.close(); throw new Error('Native connection changed during gateway setup');
      }
      this.gateway = gateway;
      return this.gateway;
    } catch (error) { this.gatewayBinding = null; throw error; }
  }
  closeNative(owner = this.gatewayBinding, { cancelPending = true } = {}) {
    if (cancelPending) for (const attempt of this.nativeStarting.values()) attempt.cancelled = true;
    if (this.nativeClosing) return this.nativeClosing;
    const hosts = [...this.nativeHosts.values()], tunnels = [...this.nativeTunnels.values()], gateway = this.gateway;
    this.gatewayBinding = null;
    this.gateway = null; this.nativeHosts.clear(); this.nativeTunnels.clear();
    this.nativeClosing = (async () => {
      const cancellations = await Promise.allSettled([...hosts.map(host => host.cancel()), owner ? this.onCancelTools(owner) : undefined]);
      const transports = await Promise.allSettled([...tunnels.map(tunnel => tunnel.close()), gateway?.close()]);
      const failure = [...cancellations, ...transports].find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    })().finally(() => { this.nativeClosing = null; });
    return this.nativeClosing;
  }
  async close({ keepWindows = false, transition } = {}) {
    this.signInSequence++; this.signInTransfer?.cancel(); await this.signInStarting?.catch(() => {}); await this.signInBridge?.close(); this.signInBridge = null;
    if (this.openingAttempt && this.openingAttempt !== transition) this.openingAttempt.cancelled = true;
    clearTimeout(this.ownedTimer);
    if (!transition) for (const control of this.waitingSends.values()) control.abort(new Error('Browser connection closed'));
    let failure;
    try { await this.runtime?.close(); } catch (error) { failure = error; }
    this.connectionVersion++; clearTimeout(this.ownedTimer); this.ownedTabId = null;
    await this.ownedPump;
    try { await this.closeNative(); } catch (error) { failure ??= error; }
    try { await this.bridge?.close(); } catch (error) { failure ??= error; }
    this.runtime = null; this.bridge = null; this.activeBrowserWorker = null;
    if (!keepWindows) { await this.ownedWindow?.close(); this.ownedWindow = null; }
    if (failure) throw failure;
  }
}
