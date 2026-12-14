import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';
import { DesktopSettingsStore, applyDesktopSettings } from '../../desktop/electron/settings.mjs';
import { CHATGPT_BROWSER_PROVIDER } from '../../src/integrations/chatgpt-browser/protocol.mjs';
import { CHATGPT_BROWSER_MODES } from '../../desktop/shared/chatgpt-browser.mjs';
import { NATIVE_TUNNEL_SECRET_PREFIX } from '../../src/integrations/chatgpt-browser/native-tunnel.mjs';
import { ChatGptRuntime } from '../../src/integrations/chatgpt-browser/runtime.mjs';
import { BrowserOperationStore } from '../../src/integrations/chatgpt-browser/operation-store.mjs';
import { BrowserDelivery } from '../../src/integrations/chatgpt-browser/delivery.mjs';
import { DesktopChatGptBrowser } from '../../desktop/electron/chatgpt-browser.mjs';
import { createCompanionBridge } from '../../services/chatgpt-bridge/server.mjs';
import { CHATGPT_ORIGIN, COMPANION_VERSION, MODEL_MODES, OPENING_FRAGMENT_KEY, browserWire, conversationFromUrl } from '../../services/chatgpt-bridge/config.mjs';
import { SUBAGENT_CONTROL_TOOL, SUBAGENT_PARENT_TARGET, SUBAGENT_SEND_ACTION } from '../../src/core/subagents/registry.mjs';
import { ToolHost } from '../../src/core/tool-host.mjs';
import { McpClient } from '../../src/integrations/mcp-client.mjs';
import { fileURLToPath } from 'node:url';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { SecureStore } from '../../desktop/electron/secure-store.mjs';
import { PersistentToolReceipts } from '../../src/integrations/chatgpt-browser/tool-receipts.mjs';

function fixture(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-desktop-chatgpt-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const events = [], calls = { api: 0, browser: 0, agents: 0 };
  const browser = { kind: CHATGPT_BROWSER_PROVIDER, init: async () => {}, listModels: () => [], view: () => ({ status: 'ready', selectedModel: null }),
    send: async input => { calls.browser++; assert.equal(input.text, 'unique desktop question'); return { outcome: 'completed', text: 'unique browser answer' }; },
    cancel: async () => true, close: async () => {} };
  const engine = new DesktopEngine({ teammateFile: path.join(directory, 'teammates.json'), settingsFile: path.join(directory, 'settings.json'),
    channelsFile: path.join(directory, 'channels.json'), sessionsDir: path.join(directory, 'sessions'), projectsFile: path.join(directory, 'projects.json'),
    composioFile: path.join(directory, 'composio.json'), composioGrantsFile: path.join(directory, 'grants.json'), credentialFile: path.join(directory, 'vault.json'),
    browserFile: path.join(directory, 'browser.json'), config: { provider: CHATGPT_BROWSER_PROVIDER, apiBase: '', apiKey: '', model: '', tools: true },
    bootstrap: async () => { calls.api++; throw new Error('Browser mode must not bootstrap an API client'); },
    AgentClass: class { constructor() { calls.agents++; throw new Error('Browser mode must not construct an API Agent'); } },
    chatgptFactory: () => browser, mcp: { connectedIds: [], reconcile: async () => {}, closeAll: async () => {} },
    emit: event => events.push(event), ...overrides });
  t.after(() => engine.close());
  return { engine, browser, directory, events, calls };
}

test('automatic browser Send waits for its selected page and cancels a waiting Send without queuing', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-wait-browser-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}) });
  manager.mode = 'chrome'; manager.threadId = 'owner';
  let ready = false, sends = 0;
  manager.runtime = { view: () => ({ status: ready ? 'ready' : 'observing' }), send: async () => { sends++; return 'sent'; } };
  const waiting = manager.send({ threadId: 'owner', text: 'fixture' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sends, 0, 'page discovery must finish before attempting runtime Send');
  assert.equal(manager.view().replying,true,'the composer sees the pending browser startup');
  ready = true; assert.equal(await waiting, 'sent');
  assert.equal(manager.view().replying,false,'the pending indicator clears immediately after the turn settles');
  ready = false;
  const control = new AbortController();
  const cancelled = manager.send({ threadId: 'owner', text: 'fixture', signal: control.signal });
  control.abort(); await assert.rejects(cancelled, /abort|cancel/i); assert.equal(sends, 1);
});

test('built-in browser connects its owned page without a pairing URL or extension installation', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-owned-manager-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const conversationId = crypto.randomUUID(), tab = { id: 7, url: `https://chatgpt.com/c/${conversationId}` };
  let opens = 0;
  const api = { tabs: { get: async () => tab, query: async () => [tab] }, scripting: { executeScript: async request => [{ result:
    request.func?.name === 'readSelectedPage' ? { conversationId, accountReady: true, nativeAppTagsReady: true, models: [], requestIds: [] } : undefined }] } };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }),
    windowFactory: () => ({ api, open: async () => { opens++; return tab; }, close: async () => {} }) });
  t.after(() => manager.close());
  const result = await manager.start({ threadId: 'owner', mode: 'builtin' });
  assert.equal(result.state.mode, 'builtin'); assert.equal(result.state.status, 'ready');
  assert.equal(result.pairingUrl, undefined); assert.equal(manager.bridge.address, null);
  assert.equal(opens, 1);
  assert.equal(result.state.conversationId, conversationId);
});

test('owned ChatGPT ignores a blank home and follows a newly active existing chat', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-owned-chat-switch-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const firstChat = crypto.randomUUID(), nextChat = crypto.randomUUID(), managers = [];
  const createManager = () => {
    let tab = { id: 7, url: `${CHATGPT_ORIGIN}/` };
    const opened = [];
    const api = { tabs: { get: async () => tab, query: async () => [tab] }, scripting: { executeScript: async request => [{ result:
      request.func?.name === 'readSelectedPage' ? { conversationId: conversationFromUrl(tab.url), accountReady: true, nativeAppTagsReady: true, models: [], requestIds: [] } : undefined }] } };
    const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
      getContext: threadId => ({ threadId, workspacePath: directory }), windowFactory: () => ({ api,
        open: async ({ url }) => { opened.push(url); tab = { ...tab, url }; return tab; }, close: async () => {} }) });
    managers.push(manager);
    return { manager, opened, setUrl: url => { tab = { ...tab, url }; } };
  };
  t.after(async () => { for (const manager of managers) await manager.close(); });
  const first = createManager(), owner = first.manager.browserOwner({ threadId: 'owner', workspacePath: directory });
  await first.manager.nativeSettings.run(state => { state.browser = { ...state.browser, chats: { [owner]: firstChat } }; }, true);
  await first.manager.start({ threadId: 'owner', mode: 'builtin' });
  assert.equal(first.opened[0], `${CHATGPT_ORIGIN}/c/${firstChat}`, 'the previously used chat opens on reconnect');

  first.setUrl(`${CHATGPT_ORIGIN}/`);
  await first.manager.pumpOwned();
  assert.equal(first.manager.bridge.view().binding.conversationId, firstChat, 'a blank home never replaces the selected existing chat');
  assert.equal(first.manager.bridge.view().binding.openingId, undefined, 'no blank opening is fabricated');
  first.setUrl(`${CHATGPT_ORIGIN}/c/${nextChat}`);
  await first.manager.pumpOwned();
  assert.equal(first.manager.bridge.view().binding.conversationId, nextChat, 'a newly active chat is adopted automatically');
  assert.equal(await first.manager.nativeSettings.run(state => state.browser.chats[owner]), nextChat);

  await first.manager.close();
  const restored = createManager();
  await restored.manager.start({ threadId: 'owner', mode: 'builtin' });
  assert.equal(restored.opened[0], `${CHATGPT_ORIGIN}/c/${nextChat}`, 'the latest chat is recovered without choosing it again');
});

test('ChatGPT Browser delegation sends a bounded task to a fresh chat and restores the parent binding', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-browser-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const parent = { leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(), browserId: crypto.randomUUID(), tabId: 7,
    conversationId: crypto.randomUUID(), threadId: 'worker-parent', workspacePath: directory };
  let selected = parent, workerPrompt = '';
  const childTab = { id: 8, url: 'https://chatgpt.com/#ankita-opening=worker-opening' };
  const events = [], bridgeCalls = [];
  const bridge = {
    view: () => ({ binding: selected, status: 'ready' }),
    registerWorkerOpening: async (_owner, openingId) => bridgeCalls.push(['register', openingId]),
    reportTabs: async ({ tabs }) => bridgeCalls.push(['tabs', tabs.map(tab => tab.id)]),
    activateWorker: async (_owner, input) => {
      selected = { ...parent, epoch: crypto.randomUUID(), tabId: input.tabId, conversationId: null, openingId: input.openingId };
      bridgeCalls.push(['activate', input.workerId]); return selected;
    },
    restoreWorker: async () => { selected = parent; bridgeCalls.push(['restore']); },
    releaseWorkerOpening: async () => bridgeCalls.push(['release']),
    close: async () => {},
  };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), emit: event => events.push(event) });
  t.after(() => manager.close());
  manager.mode = 'builtin'; manager.threadId = parent.threadId; manager.workspacePath = directory; manager.managedBrowserId = parent.browserId;
  manager.ownedTabId = parent.tabId; manager.gateway = { close: async () => {} }; manager.gatewayBinding = parent; manager.bridge = bridge;
  manager.ownedWindow = { open: async () => childTab, close: async () => {}, api: { tabs: { get: async id => id === parent.tabId ? { id, url: `https://chatgpt.com/c/${parent.conversationId}` } : childTab } } };
  manager.pumpOwned = async () => {};
  manager.readNativePreferences = async () => manager.appPreferences;
  manager.runtime = { closed: false, close: async () => {}, send: async input => { workerPrompt = input.text; input.onProgress?.({ text: 'Reading the task' }); return { text: 'Worker finished with cited findings.' }; } };
  const raw = await manager.runSubagent(parent, { subagent_type: 'explore', description: 'Research the issue', prompt: 'Find evidence and report it.' }, { callId: 'parent-call' });
  const receipt = JSON.parse(raw);
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.result, 'Worker finished with cited findings.');
  assert.match(workerPrompt, /You are an exploration sub-agent/);
  assert.match(workerPrompt, /Find evidence and report it\./);
  assert.deepEqual(bridgeCalls.map(call => call[0]), ['register', 'tabs', 'activate', 'restore']);
  assert.equal(selected, parent);
  assert.equal(manager.ownedTabId, parent.tabId);
  assert.deepEqual(events.map(event => event.type), ['subagent-start', 'subagent-delta', 'subagent-end']);
});

test('a failed worker reports its actual reason to the parent panel', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-browser-worker-failure-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const parent = { leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(), browserId: crypto.randomUUID(), tabId: 7,
    conversationId: crypto.randomUUID(), threadId: 'worker-parent', workspacePath: directory };
  let selected = parent;
  const childTab = { id: 8, url: 'https://chatgpt.com/#ankita-opening=worker-opening' };
  const events = [];
  const bridge = {
    view: () => ({ binding: selected, status: 'ready' }),
    registerWorkerOpening: async () => {}, reportTabs: async () => {},
    activateWorker: async (_owner, input) => { selected = { ...parent, epoch: crypto.randomUUID(), tabId: input.tabId, conversationId: null, openingId: input.openingId }; return selected; },
    restoreWorker: async () => { selected = parent; }, releaseWorkerOpening: async () => {}, close: async () => {},
  };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), emit: event => events.push(event) });
  t.after(() => manager.close());
  manager.mode = 'builtin'; manager.threadId = parent.threadId; manager.workspacePath = directory; manager.managedBrowserId = parent.browserId;
  manager.ownedTabId = parent.tabId; manager.gateway = { close: async () => {} }; manager.gatewayBinding = parent; manager.bridge = bridge;
  manager.ownedWindow = { open: async () => childTab, close: async () => {}, api: { tabs: { get: async id => id === parent.tabId ? { id, url: `https://chatgpt.com/c/${parent.conversationId}` } : childTab } } };
  manager.pumpOwned = async () => {}; manager.readNativePreferences = async () => manager.appPreferences;
  manager.runtime = { closed: false, close: async () => {}, send: async () => { throw new Error('The ChatGPT connection was closed'); } };
  const receipt = JSON.parse(await manager.runSubagent(parent, { subagent_type: 'explore', description: 'Research the issue', prompt: 'Find evidence.' }, { callId: 'parent-call' }));
  assert.equal(receipt.status, 'failed');
  assert.match(receipt.result, /ChatGPT connection was closed/);
  assert.match(receipt.summary, /ChatGPT connection was closed/);
  assert.equal(events.at(-1).type, 'subagent-end');
  assert.match(events.at(-1).summary, /ChatGPT connection was closed/);
});

test('Chrome companion delegation opens a reported worker tab and restores the original chat', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-chrome-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const parent = { leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(), browserId: crypto.randomUUID(), tabId: 17,
    conversationId: crypto.randomUUID(), threadId: 'chrome-worker-parent', workspacePath: directory };
  let selected = parent, requested = null, workerPrompt = '';
  const events = [], bridgeCalls = [];
  const bridge = {
    view: () => ({ binding: selected, status: 'ready' }),
    registerWorkerOpening: async (_owner, openingId) => bridgeCalls.push(['register', openingId]),
    requestWorkerTarget: async (_owner, input) => { requested = input; bridgeCalls.push(['target', input.workerId]); },
    listTabs: async () => requested ? [{ id: 18, browserId: parent.browserId, openingId: requested.openingId, conversationId: null }] : [],
    activateWorker: async (_owner, input) => {
      assert.equal(input.tabId, 18);
      selected = { ...parent, epoch: crypto.randomUUID(), tabId: input.tabId, conversationId: null, openingId: input.openingId };
      bridgeCalls.push(['activate', input.workerId]); return selected;
    },
    restoreWorker: async (_owner, workerId) => { selected = parent; bridgeCalls.push(['restore', workerId]); },
    releaseWorkerOpening: async () => bridgeCalls.push(['release']),
    close: async () => {},
  };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), emit: event => events.push(event) });
  t.after(() => manager.close());
  manager.mode = 'chrome'; manager.threadId = parent.threadId; manager.workspacePath = directory;
  manager.ownedTabId = parent.tabId; manager.gateway = { close: async () => {} }; manager.gatewayBinding = parent; manager.bridge = bridge;
  manager.pumpOwned = async () => { throw new Error('Chrome workers are driven by the companion poller'); };
  manager.readNativePreferences = async () => manager.appPreferences;
  manager.runtime = { closed: false, close: async () => {}, send: async input => { workerPrompt = input.text; input.onProgress?.({ text: 'Reading in Chrome' }); return { text: 'Chrome worker finished.' }; } };

  assert.equal(manager.canRunSubagents(parent), true);
  const receipt = JSON.parse(await manager.runSubagent(parent, { subagent_type: 'explore', description: 'Check Chrome path', prompt: 'Inspect the requested issue.' }, { callId: 'chrome-parent-call' }));
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.result, 'Chrome worker finished.');
  assert.match(workerPrompt, /Inspect the requested issue\./);
  assert.deepEqual(bridgeCalls.map(call => call[0]), ['register', 'target', 'activate', 'restore']);
  assert.equal(selected, parent);
  assert.equal(manager.ownedTabId, parent.tabId, 'Chrome handoff does not overwrite ANKITA-owned tab state');
  assert.deepEqual(events.map(event => event.type), ['subagent-start', 'subagent-delta', 'subagent-end']);
});

test('Chrome worker handoff completes through the real bridge poll and tab-report contract', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-chrome-roundtrip-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const browserId = crypto.randomUUID(), conversationId = crypto.randomUUID(), threadId = 'chrome-roundtrip-parent';
  const bridge = await createCompanionBridge({ config: { workspacePath: directory, threadId, modelMode: MODEL_MODES.current },
    secrets: { withSecret: async (_name, use) => use('chrome-roundtrip-secret') } });
  await bridge.pair({ extensionId: 'a'.repeat(32), browserId, version: COMPANION_VERSION });
  const parentTab = { id: 27, url: `${CHATGPT_ORIGIN}/c/${conversationId}` };
  await bridge.reportTabs({ browserId, tabs: [parentTab] });
  const parent = await bridge.bind({ browserId, tabId: parentTab.id, conversationId, threadId, workspacePath: directory });
  const parentObservation = await bridge.poll();
  await bridge.observe({ binding: parent, nonce: parentObservation.nonce, snapshot: {
    accountReady: true, models: [], selectedModel: null, requestIds: [], conversationId,
  } });

  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: selectedThread => ({ threadId: selectedThread, workspacePath: directory }) });
  t.after(() => manager.close());
  manager.mode = 'chrome'; manager.threadId = threadId; manager.workspacePath = directory;
  manager.ownedTabId = parent.tabId; manager.bridge = bridge; manager.gateway = { close: async () => {} }; manager.gatewayBinding = parent;
  manager.readNativePreferences = async () => manager.appPreferences;
  manager.runtime = { closed: false, close: async () => {}, send: async () => ({ text: 'Bridge round trip completed.' }) };

  let running = true, reportedOpening = false, companionFailure;
  const companionLoop = (async () => {
    while (running) {
      try {
        const command = await bridge.poll();
        if (command[browserWire.workerTargetField] && !reportedOpening) {
          reportedOpening = true;
          await bridge.reportTabs({ browserId, tabs: [parentTab, { id: 28, url: command[browserWire.workerTargetField] }] });
        }
        if (command.binding) await bridge.observe({ binding: command.binding, nonce: command.nonce, snapshot: {
          accountReady: true, models: [], selectedModel: null, requestIds: [], conversationId: command.binding.conversationId,
        } });
      } catch (error) { companionFailure = error; break; }
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  })();
  try {
    const receipt = JSON.parse(await manager.runSubagent(parent, { subagent_type: 'explore', description: 'Verify Chrome bridge', prompt: 'Return the bridge result.' }));
    assert.equal(receipt.status, 'completed');
    assert.equal(receipt.result, 'Bridge round trip completed.');
    assert.equal(reportedOpening, true, 'the companion receives the worker URL from poll and reports its exact opening tab');
    assert.equal(bridge.view().binding.tabId, parent.tabId, 'the original Chrome tab is active again after the worker');
    assert.equal(companionFailure, undefined);
  } finally { running = false; await companionLoop; }
});

test('a blank owned home stays unselected until an existing chat is chosen', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-login-return-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let opens = 0, tab = { id: 7, url: 'https://chatgpt.com/' };
  const api = { tabs: { get: async () => tab }, scripting: { executeScript: async request => [{ result: request.func?.name === 'readSelectedPage'
    ? { conversationId: null, accountReady: true, nativeAppTagsReady: true, models: [], requestIds: [] } : undefined }] } };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: threadId => ({ threadId, workspacePath: directory }),
    windowFactory: () => ({ api, open: async input => { if (++opens > 1) tab = { ...tab, url: input.url }; return tab; }, close: async () => {} }) });
  t.after(() => manager.close());
  const result = await manager.start({ threadId: 'owner', mode: 'builtin' });
  assert.equal(result.state.status, 'select-tab'); assert.equal(result.state.conversationId, null); assert.equal(opens, 1);
  await manager.pumpOwned(); assert.equal(opens, 1, 'polling cannot invent or reload a blank chat');
  const before = new Set(process._getActiveHandles());
  t.after(async () => { for (const handle of process._getActiveHandles()) if (!before.has(handle) && handle.constructor?.name === 'Server' && handle.listening) await new Promise(resolve => handle.close(resolve)); });
  await Promise.all([manager.startSignInTransfer(), manager.startSignInTransfer()]);
  const listeners = () => [...new Set(process._getActiveHandles())].filter(handle => !before.has(handle) && handle.constructor?.name === 'Server' && handle.listening);
  assert.equal(listeners().length, 1, 'simultaneous clicks must share one handoff listener');
  const loginBridge = manager.signInBridge, profile = 'root-tab-profile';
  await loginBridge.pair({ browserId: profile, extensionId: 'a'.repeat(32), version: 1 });
  await loginBridge.reportTabs({ browserId: profile, tabs: [{ id: 9, url: 'https://chatgpt.com/' }, { id: 10, url: 'https://example.com/' }] });
  assert.deepEqual((await loginBridge.listTabs()).map(tab => tab.id), [9], 'the handoff can select an ordinary new ChatGPT tab');
  await assert.rejects(loginBridge.bind({ browserId: profile }), /only carries.*sign-in/);
  await manager.close(); assert.equal(listeners().length, 0);
});

test('closing during owned browser startup cannot revive its binding or publish a late window', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-owned-start-stop-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let entered, release;
  const reached = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), windowFactory: () => ({
      open: async () => { entered(); await gate; return { id: 1, url: 'https://chatgpt.com/' }; }, close: async () => {} }) });
  const starting = manager.start({ threadId: 'owner', mode: 'builtin' }); void starting.catch(() => {});
  await reached; await manager.close(); release();
  await assert.rejects(starting, /closed|changed|disconnect/i);
  assert.equal(manager.bridge, null); assert.equal(manager.ownedTabId, null);
});

test('Stop during an authored Send startup prevents a later browser open', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-owned-send-stop-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let entered, release, opens = 0;
  const reached = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), windowFactory: () => ({ open: async () => { opens++; return { id: 1 }; }, close: async () => {} }) });
  t.after(() => manager.close()); manager.mode = 'builtin';
  const run = manager.nativeSettings.run.bind(manager.nativeSettings); let first = true;
  manager.nativeSettings.run = async (...args) => { if (first) { first = false; entered(); await gate; } return run(...args); };
  const sending = manager.send({ threadId: 'owner', text: 'fixture' }); void sending.catch(() => {});
  await reached; await manager.cancel('owner'); release();
  await assert.rejects(sending, /cancel|closed|changed/i); assert.equal(opens, 0, 'Stop revokes pending startup before opening or navigating a browser');
});

test('native app names are prefilled, editable and restored without changing tunnel credentials', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-app-names-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let secretReads = 0;
  const make = () => new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}),
    secureStore: { listSecrets: async () => [], withSecret: async () => { secretReads++; } } });
  const manager = make();
  const defaults = await manager.readNativePreferences();
  assert.equal(defaults.appNames.core, 'ANKITA Core');
  assert.equal(defaults.autoMention, true);
  await manager.saveAppPreferences({ appNames: { ...defaults.appNames, core: 'ANKITA Proof' }, autoMention: false });
  const restored = await make().readNativePreferences();
  assert.equal(restored.appNames.core, 'ANKITA Proof');
  assert.equal(restored.autoMention, false);
  assert.deepEqual(restored.tunnels, {});
  assert.equal(secretReads, 0);
});

test('a served native result cannot rename Core to the discovered legacy app alias', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-proven-app-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}) });
  const binding = { leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(), browserId: crypto.randomUUID(), tabId: 1,
    threadId: 'owner', workspacePath: directory, conversationId: crypto.randomUUID() };
  const receipts = new PersistentToolReceipts({ directory: manager.directory });
  const proof = await receipts.begin('fixture-native-call', 'a'.repeat(64), { binding, surface: 'core', requestId: 'served-request', name: 'read_file' });
  await receipts.settle(proof.id, { content: [{ type: 'text', text: 'fixture native result' }], isError: false });
  assert.equal(typeof manager.learnConnectorApps, 'function');
  await manager.learnConnectorApps(binding, [{ requestId: 'served-request', appId: 'asdk_app_actual_proof', appName: 'ANKITA Proof', toolName: 'read_file' }]);
  assert.equal((await manager.readNativePreferences()).appNames.core, 'ANKITA Core');
  assert.deepEqual(manager.getProvenApps(binding), [], 'a Proof app must not be advertised as the Core app');
  assert.deepEqual(manager.getProvenApps({ ...binding, browserId: 'other-account-profile' }), []);
  await manager.learnConnectorApps(binding, [{ requestId: 'served-request', appId: 'asdk_app_actual_core', appName: 'ANKITA Core', toolName: 'read_file' }]);
  assert.deepEqual(manager.getProvenApps(binding), [{ name: 'ANKITA Core', path: 'app://asdk_app_actual_core' }]);
  await manager.nativeSettings.run(state => { state.tunnels.core = { tunnelId: 'tunnel_' + 'c'.repeat(32), desired: false }; }, true);
  await manager.readNativePreferences();
  assert.deepEqual(manager.getProvenApps(binding), [], 'a different tunnel cannot inherit a remembered app ID');
  manager.connectorApps[Object.keys(manager.connectorApps)[0]] = { invalid: true };
  assert.deepEqual(manager.getProvenApps(binding), [], 'malformed optional cache data cannot break the connection');
  const preferences = await manager.readNativePreferences();
  await manager.saveAppPreferences({ appNames: { ...preferences.appNames, core: 'My other Core' }, autoMention: true });
  assert.deepEqual(manager.getProvenApps(binding), [], 'an explicit app-name change invalidates learned selection');
});

test('a previously learned Proof label is preserved while explicit aliases remain supported', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-core-name-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tunnelId = 'tunnel_' + 'd'.repeat(32);
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}) });
  await manager.nativeSettings.run(state => {
    state.tunnels.core = { tunnelId, desired: false };
    state.apps = { appNames: { core: 'ANKITA Proof' }, autoMention: true };
    state.browser = { identities: { owner: [{ surface: 'core', tunnelId, name: 'ANKITA Proof', path: 'app://asdk_app_legacy_proof' }] } };
  }, true);
  const preferences = await manager.readNativePreferences();
  assert.equal(preferences.appNames.core, 'ANKITA Proof');
  const migrated = await manager.nativeSettings.run(state => state.apps.appNames.core);
  assert.equal(migrated, 'ANKITA Proof', 'the installed name persists after the settings view closes');
});

test('Chrome chat choices appear in ANKITA and bind through the selected teammate', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-settings-chat-picker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const owner = 'settings-owner', browserId = crypto.randomUUID();
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }) });
  manager.mode = CHATGPT_BROWSER_MODES.chrome; manager.threadId = owner; manager.workspacePath = directory;
  const bridge = await createCompanionBridge({ config: { workspacePath: directory, threadId: owner, modelMode: MODEL_MODES.current },
    secrets: { withSecret: async (_name, use) => use('picker-test-secret') }, onChange: () => manager.changed() });
  manager.bridge = bridge;
  t.after(() => bridge.close());
  await bridge.pair({ extensionId: 'b'.repeat(32), version: COMPANION_VERSION, browserId });
  await bridge.reportTabs({ browserId, activeTabId: 71, tabs: [
    { id: 71, url: `${CHATGPT_ORIGIN}/c/${crypto.randomUUID()}`, title: 'Current chat' },
    { id: 72, url: `${CHATGPT_ORIGIN}/c/${crypto.randomUUID()}`, title: 'Another chat' },
  ] });
  assert.deepEqual(manager.view().tabs.map(tab => tab.title), ['Current chat', 'Another chat']);
  const selected = await manager.selectChat(72);
  assert.equal(bridge.view().binding.tabId, 72);
  assert.equal(selected.tabs.find(tab => tab.id === 72).bound, true);
  assert.equal(selected.status, 'observing');
});

test('one Core app is included automatically and respects tools-off and saved app aliases', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-auto-apps-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}) });
  await manager.nativeSettings.run(state => { state.tunnels = {
    core: { tunnelId: 'tunnel_' + 'a'.repeat(32), desired: true },
    desktop: { tunnelId: 'tunnel_' + 'b'.repeat(32), desired: true },
    plugins: { tunnelId: 'tunnel_' + 'c'.repeat(32), desired: false },
  }; }, true);
  const defaults = await manager.readNativePreferences();
  await manager.saveAppPreferences({ appNames: { ...defaults.appNames, core: 'ANKITA Proof' }, autoMention: true });
  manager.runtime = { pending: new Map(), view: () => ({ status: 'ready' }), send: async input => input };
  const input = { threadId: 'test-owner', text: 'a normal message without plugin names' };
  assert.deepEqual((await manager.send(input)).appNames, ['ANKITA Proof']);
  assert.deepEqual((await manager.send({ ...input, includeTools: false })).appNames, []);
  await manager.stopNativeTools({ surface: 'core' });
  assert.deepEqual((await manager.send(input)).appNames, []);
  await manager.saveAppPreferences({ appNames: defaults.appNames, autoMention: false });
  assert.deepEqual((await manager.send(input)).appNames, []);
});

test('saved Plugins tunnel and key migrate to the single Core connection', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tunnelId = 'tunnel_' + 'e'.repeat(32), savedSecrets = new Map([[NATIVE_TUNNEL_SECRET_PREFIX + 'plugins', 'restricted tunnel secret']]);
  let failSecretRead = true;
  const secureStore = {
    listSecrets: async () => [...savedSecrets.keys()].map(name => ({ name })),
    withSecret: async (name, callback) => {
      if (failSecretRead) { failSecretRead = false; throw new Error('temporary secure storage failure'); }
      return callback(savedSecrets.get(name));
    },
    saveSecret: async (name, value) => { savedSecrets.set(name, value); },
  };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}), secureStore });
  await manager.nativeSettings.run(state => {
    state.tunnels.plugins = { tunnelId, desired: true, identitySince: 123 };
    state.apps = { appNames: { plugins: 'ANKITA Plugins' }, autoMention: true };
    state.browser = { identities: { owner: [{ surface: 'plugins', tunnelId, name: 'Proof', path: 'app://proof' }] } };
  }, true);
  await assert.rejects(manager.readNativePreferences(), /temporary secure storage failure/);
  const preferences = await manager.readNativePreferences();
  assert.deepEqual(preferences.tunnels, { core: tunnelId });
  assert.deepEqual(preferences.savedKeys, ['core']);
  assert.equal(preferences.appNames.core, 'ANKITA Core');
  assert.equal(savedSecrets.get(NATIVE_TUNNEL_SECRET_PREFIX + 'core'), 'restricted tunnel secret');
  const migrated = await manager.nativeSettings.run(state => ({ tunnels: state.tunnels, apps: state.apps, identities: state.browser.identities.owner }));
  assert.deepEqual(Object.keys(migrated.tunnels), ['core']);
  assert.equal(migrated.identities[0].surface, 'core');
});

test('keyless desktop browser provider uses runtime Send with no API bootstrap or Agent and one turn end', async t => {
  const { engine, calls, events } = fixture(t);
  await engine.init(); assert.equal(calls.api, 0);
  const teammate = engine.createTeammate({ name: 'Browser teammate' });
  await engine.send(teammate.id, 'unique desktop question'); await engine.waitForTurn(teammate.id);
  assert.deepEqual(calls, { api: 0, browser: 1, agents: 0 });
  assert.equal(events.filter(event => event.type === 'turn-end').length, 1);
  assert.equal(events.filter(event => event.type === 'assistant-delta').map(event => event.text).join(''), 'unique browser answer');
  assert.equal(engine.loadThread(teammate.id).at(-1).content, 'unique browser answer');
  assert.deepEqual(engine.listModels(), [], 'unknown current model must not create a fabricated catalog');
});

test('desktop settings select browser mode without retaining an old API endpoint or key', t => {
  const { directory } = fixture(t);
  const store = new DesktopSettingsStore(path.join(directory, 'provider-settings.json'));
  store.update({ provider: CHATGPT_BROWSER_PROVIDER });
  const config = applyDesktopSettings({ provider: 'custom', apiBase: 'https://old-api.invalid/v1', apiKey: 'old-secret', model: 'old-model' }, store.data);
  assert.equal(config.provider, CHATGPT_BROWSER_PROVIDER); assert.equal(config.apiBase, ''); assert.equal(config.apiKey, '');
});

test('provider changes wait for an unsettled browser reply and browser usage does not invent token counts', async t => {
  let release;
  const { engine, browser, events } = fixture(t);
  browser.send = async () => new Promise(resolve => { release = resolve; });
  await engine.init(); const teammate = engine.createTeammate({ name: 'Held browser reply' });
  await engine.send(teammate.id, 'held question');
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(engine.saveDesktopSettings({ provider: 'custom' }), /active|finish|reply/i);
  release({ outcome: 'completed', text: 'held answer' }); await engine.waitForTurn(teammate.id);
  assert.equal(events.some(event => event.type === 'usage' && (event.prompt_tokens !== undefined || event.completion_tokens !== undefined || event.estimated_cost !== undefined)), false);
});

test('API provider still constructs its Agent and preserves existing delta and turn events', async t => {
  let sends = 0;
  class ApiAgent {
    constructor(options) { Object.assign(this, options); this.messages = []; this.state = {}; this.cwd = process.cwd(); }
    async send(text, callbacks) {
      sends++; this.messages.push({ role: 'user', content: text }); callbacks.onMessageStart(); callbacks.onDelta('API answer'); callbacks.onMessageEnd();
      this.messages.push({ role: 'assistant', content: 'API answer' }); return 'API answer';
    }
    cancel() { return false; }
  }
  const { engine, events, calls } = fixture(t, { config: { provider: 'custom', apiBase: 'https://fixture-api.invalid/v1', apiKey: 'fixture-key', tools: true },
    bootstrap: async () => ({ client: {}, model: 'fixture-api-model', models: [{ id: 'fixture-api-model', tools: true }], provider: { name: 'custom' } }), AgentClass: ApiAgent });
  await engine.init(); const teammate = engine.createTeammate({ name: 'API teammate' });
  await engine.send(teammate.id, 'API question'); await engine.waitForTurn(teammate.id);
  assert.equal(sends, 1); assert.equal(calls.browser, 0);
  assert.equal(events.filter(event => event.type === 'assistant-delta').map(event => event.text).join(''), 'API answer');
  assert.equal(events.filter(event => event.type === 'turn-end').length, 1);
});

test('explicit browser resume imports its exact saved receipt once without sending a question or constructing an Agent', async t => {
  const { engine, browser, calls, events } = fixture(t);
  await engine.init(); const teammate = engine.createTeammate({ name: 'Resume teammate' });
  const operation = { id: 'saved-owned-operation', text: 'saved question', outcome: 'completed', completion: { text: 'saved native answer' } };
  let resumed = 0, consumed = 0;
  browser.operation = async () => operation;
  browser.resume = async input => { resumed++; assert.equal(input.operationId, operation.id); return { outcome: 'completed', operationId: operation.id, text: operation.completion.text }; };
  browser.consume = async () => consumed++;
  await engine.resumeBrowser(teammate.id, operation.id); await engine.waitForTurn(teammate.id);
  await engine.resumeBrowser(teammate.id, operation.id); await engine.waitForTurn(teammate.id);
  const history = engine.loadThread(teammate.id);
  assert.equal(history.filter(row => row.role === 'user' && row.content === operation.text).length, 1);
  assert.equal(history.filter(row => row.role === 'assistant' && row.content === operation.completion.text).length, 1);
  assert.equal(resumed, 1); assert.equal(consumed, 2);
  assert.deepEqual(calls, { api: 0, browser: 0, agents: 0 });
  assert.equal(events.filter(event => event.type === 'turn-end').length, 1);
});

test('runtime forwards only an owned public reply and settles from the durable final receipt', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-runtime-progress-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binding = { leaseId: 'runtime-lease', epoch: 'runtime-epoch', tabId: 1, browserId: 'runtime-browser', conversationId: crypto.randomUUID(), threadId: 'runtime-thread', workspacePath: directory };
  const store = new BrowserOperationStore({ directory }); let runtime;
  const delivery = new BrowserDelivery({ store, onEvent: event => runtime.deliveryEvent(event) });
  runtime = new ChatGptRuntime({ store, delivery, bridge: { view: () => ({ status: 'ready', binding, models: [], selectedModel: null }) } });
  const progress = [];
  const sending = runtime.send({ threadId: binding.threadId, text: 'unique runtime question', onProgress: answer => progress.push(answer.text) });
  await new Promise(resolve => setImmediate(resolve));
  const operation = await delivery.poll(binding); await delivery.authorize(operation.id, binding, { baselineUserIds: [] });
  const receipt = { conversationId: binding.conversationId, userMessageId: crypto.randomUUID(), turnId: crypto.randomUUID() };
  await delivery.receipt(operation.id, binding, receipt);
  const answer = { ...receipt, assistantMessageId: crypto.randomUUID(), role: 'assistant', channel: 'final', end_turn: false, status: 'in_progress', text: 'public partial' };
  await delivery.progress(operation.id, binding, { ...answer, channel: 'analysis', text: 'private analysis' });
  await delivery.progress(operation.id, binding, { ...answer, userMessageId: 'foreign user' });
  await delivery.progress(operation.id, binding, answer);
  assert.deepEqual(progress, ['public partial']);
  await delivery.observe(operation.id, binding, { ...answer, text: 'public final', end_turn: true, status: 'finished_successfully' });
  assert.equal((await sending).text, 'public final');
  assert.equal((await store.get(operation.id)).outcome, 'completed');
});

test('desktop native ToolHost retains the bound workspace and publishes real tool cards without an API Agent', async t => {
  const { engine, events, calls } = fixture(t);
  await engine.init(); const teammate = engine.createTeammate({ name: 'Native tool teammate' });
  const context = engine.browserContext(teammate.id);
  // The live teammate grant an "Always" answer records; global auto-approve is retired.
  engine.browserAutomaticThreads = new Set([teammate.id]);
  const host = engine.toolHostForBrowser({ ...context, leaseId: 'native-test-lease' });
  const result = await host.execute({ id: 'native-write', name: 'write_file', arguments: { path: 'native.txt', content: 'bound native bytes', cwd: os.tmpdir() } }, { surface: 'core' });
  assert.equal(result.isError, false);
  assert.equal(fs.readFileSync(path.join(context.workspacePath, 'native.txt'), 'utf8'), 'bound native bytes');
  assert.equal(calls.agents, 0); assert.equal(calls.api, 0);
  assert.equal(events.filter(event => event.type === 'tool-call' && event.callId === 'native-write').length, 1);
  assert.equal(events.filter(event => event.type === 'tool-result' && event.callId === 'native-write').length, 1);
  assert.ok(engine.loadThread(teammate.id).some(message => message.role === 'tool' && message.name === 'write_file'));
});

test('ready Chrome Browser publishes its worker launcher through ANKITA Core', async t => {
  const { engine } = fixture(t);
  await engine.init();
  const teammate = engine.createTeammate({ name: 'Chrome plugin worker teammate' });
  const binding = { ...engine.browserContext(teammate.id), leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(),
    browserId: crypto.randomUUID(), tabId: 1, conversationId: crypto.randomUUID() };
  let launched = 0;
  engine.chatgptBrowser = {
    canRunSubagents: selected => selected.epoch === binding.epoch,
    runSubagent: async (_selected, args) => { launched++; return `Worker completed ${args.description}.`; },
    close: async () => {},
  };
  const host = engine.toolHostForBrowser(binding);
  const pluginTools = new Set(host.specs('core').map(tool => tool.name));
  for (const name of ['write_file', 'run_command', 'browser', 'phone', 'mcp_manage', 'composio', 'delegate_task']) {
    assert.ok(pluginTools.has(name), `The owned ChatGPT Core connection must publish ${name}`);
  }
  assert.equal(pluginTools.has('subagent_control'), false, 'the parent receives the blocking worker result instead of unsupported controls');
  const result = await host.execute({ id: 'chrome-plugin-delegate', name: 'delegate_task', arguments: {
    subagent_type: 'explore', description: 'the Chrome plugin worker', prompt: 'Research this task in a fresh chat.',
  } }, { surface: 'core' });
  assert.match(result.content[0].text, /Worker completed the Chrome plugin worker/);
  assert.equal(launched, 1);
});

test('ChatGPT child tools can send progress only to their parent', async t => {
  const { engine } = fixture(t);
  await engine.init();
  const teammate = engine.createTeammate({ name: 'Parent-only control teammate' });
  const binding = { ...engine.browserContext(teammate.id), leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(),
    browserId: crypto.randomUUID(), tabId: 1, conversationId: crypto.randomUUID() };
  const worker = { subagentId: crypto.randomUUID(), parentCallId: 'parent-control-call', subagentType: 'explore' };
  let delivered;
  engine.chatgptBrowser = {
    browserWorkerControl: async (_worker, args) => {
      if (args.action !== SUBAGENT_SEND_ACTION || args.subagent_id !== SUBAGENT_PARENT_TARGET) return 'Only an active worker can send a message to its parent.';
      delivered = args;
      return 'Message delivered to the parent activity panel.';
    },
    close: async () => {},
  };

  const host = engine.toolHostForBrowser(binding, worker);
  const workerTools = new Set(host.specs('core').map(tool => tool.name));
  assert.ok(workerTools.has('read_file'));
  assert.equal(workerTools.has('write_file'), false, 'read-only worker presets still constrain the full Plugins surface');
  assert.equal(workerTools.has('delegate_task'), false, 'browser workers still cannot delegate recursively');
  const control = host.specs('core').find(tool => tool.name === SUBAGENT_CONTROL_TOOL);
  assert.ok(control);
  assert.deepEqual(control.inputSchema.properties.action.enum, [SUBAGENT_SEND_ACTION]);
  assert.equal(control.inputSchema.properties.subagent_id.const, SUBAGENT_PARENT_TARGET);
  assert.ok(control.inputSchema.required.includes('message'));
  assert.match(control.description, /progress.*parent/i);

  const result = await host.execute({ id: 'worker-progress', name: SUBAGENT_CONTROL_TOOL, arguments: {
    action: SUBAGENT_SEND_ACTION, subagent_id: SUBAGENT_PARENT_TARGET, message: 'Found a useful lead.',
  } }, { surface: 'core' });
  assert.equal(result.content[0].text, 'Message delivered to the parent activity panel.');
  assert.deepEqual(delivered, { action: SUBAGENT_SEND_ACTION, subagent_id: SUBAGENT_PARENT_TARGET, message: 'Found a useful lead.' });
  const unsupported = await host.execute({ id: 'worker-list', name: SUBAGENT_CONTROL_TOOL, arguments: { action: 'list' } }, { surface: 'core' });
  assert.match(unsupported.content[0].text, /only an active worker can send a message to its parent/i);
});

test('ChatGPT worker tool receipts stay in the worker panel and send file changes to review', async t => {
  const { engine, events } = fixture(t);
  await engine.init(); const teammate = engine.createTeammate({ name: 'Worker review teammate' });
  const binding = { ...engine.browserContext(teammate.id), leaseId: crypto.randomUUID(), epoch: crypto.randomUUID(),
    browserId: crypto.randomUUID(), tabId: 1, conversationId: crypto.randomUUID() };
  const worker = { subagentId: crypto.randomUUID(), parentCallId: 'parent-call', toolsUsed: new Set() };
  const call = { id: 'worker-write', name: 'write_file', arguments: { path: 'worker-created.txt', content: 'created by a separate ChatGPT chat' } };
  engine.browserWorkerToolEvent(binding, worker, { type: 'tool-call', call });
  fs.writeFileSync(path.join(binding.workspacePath, call.arguments.path), call.arguments.content);
  engine.browserWorkerToolEvent(binding, worker, { type: 'tool-result', call, result: { isError: false, content: [{ type: 'text', text: 'File written.' }] } });
  assert.ok(worker.toolsUsed.has('write_file'));
  assert.ok(engine.reviewChanges.get(teammate.id)?.has(path.join(binding.workspacePath, call.arguments.path)));
  assert.deepEqual(events.filter(event => event.type.startsWith('subagent-tool-')).map(event => event.type), ['subagent-tool-call', 'subagent-tool-result']);
  assert.ok(events.some(event => event.type === 'workspace-changed'));
  assert.deepEqual(engine.loadThread(teammate.id), [], 'worker calls must not be appended as if the parent ChatGPT said them');
});

test('Always allow applies to later native hosts for that teammate without granting another teammate approval', async t => {
  const { engine, events } = fixture(t);
  await engine.init(); engine.config.autoApprove = false;
  const teammate = engine.createTeammate({ name: 'Always browser teammate' });
  const owner = engine.browserContext(teammate.id);
  const first = engine.toolHostForBrowser({ ...owner, leaseId: 'first-approval-lease' }).execute({ id: 'first-approved-write', name: 'write_file', arguments: { path: 'first-allowed.txt', content: 'first approved bytes' } }, { surface: 'core' });
  for (let attempt = 0; attempt < 20 && !engine.listApprovals().length; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(engine.listApprovals().length, 1);
  assert.equal(engine.respondApproval(engine.listApprovals()[0].requestId, 'always'), true);
  assert.equal((await first).isError, false);
  let completed;
  const second = engine.toolHostForBrowser({ ...owner, leaseId: 'renewed-approval-lease' }).execute({ id: 'later-native-write', name: 'write_file', arguments: { path: 'later-allowed.txt', content: 'later automatic bytes' } }, { surface: 'core' }).then(result => (completed = result));
  for (let attempt = 0; attempt < 20 && !completed && !engine.listApprovals().length; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(engine.listApprovals().length, 0, 'Always must apply beyond the currently approved call and old lease');
  assert.equal((await second).isError, false);
  assert.equal(fs.readFileSync(path.join(owner.workspacePath, 'later-allowed.txt'), 'utf8'), 'later automatic bytes');
  const other = engine.createTeammate({ name: 'Separate approval teammate' });
  const otherContext = engine.browserContext(other.id);
  const separate = engine.toolHostForBrowser({ ...otherContext, leaseId: 'separate-approval-lease' }).execute({ id: 'separate-native-write', name: 'write_file', arguments: { path: 'other-denied.txt', content: 'never written' } }, { surface: 'core' });
  for (let attempt = 0; attempt < 20 && !engine.listApprovals().length; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(engine.listApprovals().length, 1);
  engine.respondApproval(engine.listApprovals()[0].requestId, 'no');
  assert.equal((await separate).isError, true);
  assert.equal(fs.existsSync(path.join(otherContext.workspacePath, 'other-denied.txt')), false);
  assert.equal(events.filter(event => event.type === 'approval-request').length, 2);
  assert.equal(engine.config.autoApprove, false, 'a teammate grant is not a global policy change');
});

test('clearing a browser conversation removes cached messages and its old checklist from later tool results', async t => {
  const { engine } = fixture(t);
  await engine.init(); const teammate = engine.createTeammate({ name: 'Clear browser teammate' });
  await engine.send(teammate.id, 'unique desktop question'); await engine.waitForTurn(teammate.id);
  const owner = { ...engine.browserContext(teammate.id), leaseId: 'clear-native-lease' };
  const host = engine.toolHostForBrowser(owner);
  assert.equal((await host.execute({ id: 'old-checklist-call', name: 'write_todos', arguments: { todos: [{ id: 'old-checklist', content: 'Old private checklist', status: 'pending' }] } }, { surface: 'core' })).isError, false);
  assert.ok(engine.loadThread(teammate.id).some(row => row.role === 'assistant' && row.content === 'unique browser answer'));
  engine.clearThread(teammate.id);
  assert.deepEqual(engine.loadThread(teammate.id), [], 'Clear must remove both saved and live browser history');
  const later = await host.execute({ id: 'later-directory-call', name: 'list_dir', arguments: { path: '.' } }, { surface: 'core' });
  assert.equal(later.isError, false);
  assert.equal(engine.loadThread(teammate.id).some(row => row.name === 'write_todos'), false, 'a later native result must not restore the cleared checklist');
  assert.equal(engine.loadThread(teammate.id).some(row => row.content === 'unique browser answer'), false);
});

test('bound desktop native gateway performs real write/edit/readback and command with exact ownership and no API client', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-desktop-native-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const state = { activatedTools: new Set() }, threadId = 'fixture-thread', conversationId = crypto.randomUUID(), browserId = 'fixture-browser';
  const secrets = new Map(); let helperStarts = 0;
  const secureStore = { saveSecret: async (name, value) => secrets.set(name, value), listSecrets: async () => [...secrets.keys()].map(name => ({ name })),
    withSecret: async (name, use) => secrets.has(name) ? use(secrets.get(name)) : null };
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), secureStore,
    nativeArtifact: { binary: fileURLToPath(import.meta.url), sha256: 'a'.repeat(64) }, nativeTunnelFactory: options => ({
      view: () => ({ surface: options.surface, status: 'connecting' }), start: async ({ apiKey }) => { helperStarts++; assert.equal(apiKey, 'fixture-restricted-key'); }, close: async () => {} }),
    getContext: id => ({ threadId: id, workspacePath: directory }), toolHostForBinding: binding => new ToolHost({ context: {
      cwd: binding.workspacePath, workspacePath: binding.workspacePath, threadId: binding.threadId, state,
      autoApprove: true, allowedTools: new Set(['read_file', 'write_file', 'edit_file', 'run_command', 'job_status', 'job_wait']) } }) });
  t.after(() => manager.close());
  await manager.start({ threadId });
  await manager.bridge.pair({ version: 1, extensionId: 'a'.repeat(32), browserId });
  await manager.bridge.reportTabs({ browserId, tabs: [{ id: 1, url: `https://chatgpt.com/c/${conversationId}` }] });
  const binding = await manager.bridge.bind({ browserId, tabId: 1, conversationId, threadId, workspacePath: directory });
  for (const requestIds of [[], ['fixture-native-request']]) {
    const command = await manager.bridge.poll();
    await manager.bridge.observe({ binding, nonce: command.nonce, snapshot: { conversationId, accountReady: true, models: [], selectedModel: null, requestIds } });
  }
  await manager.startNativeTools({ surface: 'core', tunnelId: 'tunnel_' + 'a'.repeat(32), apiKey: 'fixture-restricted-key' });
  assert.equal(helperStarts, 1);
  assert.equal(JSON.stringify(manager.view()).includes('fixture-restricted-key'), false);
  const gateway = await manager.startNativeGateway();
  const client = new McpClient({ transport: 'http', url: gateway.url, headers: { 'x-request-id': 'fixture-native-request/hop' } });
  t.after(() => client.close());
  await client.connect();
  assert.equal((await client.callTool('write_file', { path: 'native.txt', content: 'before native edit' })).isError, false);
  assert.equal((await client.callTool('edit_file', { path: 'native.txt', old_string: 'before', new_string: 'after' })).isError, false);
  assert.match((await client.callTool('read_file', { path: 'native.txt' })).raw.content[0].text, /after native edit/);
  const marker = 'native-command-' + crypto.randomUUID();
  const quote = text => process.platform === 'win32' ? "'" + text.replaceAll("'", "''") + "'" : "'" + text.replaceAll("'", "'\\''") + "'";
  // Pass the marker through the environment: PowerShell 5.1 drops nested double quotes passed to native commands.
  const command = (process.platform === 'win32' ? '& ' : '') + quote(process.execPath) + ' -e ' + quote('process.stdout.write(process.env.ANKITA_NATIVE_MARKER)');
  const executed = await client.callTool('run_command', { command, env: { ANKITA_NATIVE_MARKER: marker }, yield_ms: 10000 });
  assert.equal(executed.isError, false);
  const job = [...state.jobs.values()].at(-1);
  if (!job.done) await new Promise((resolve, reject) => { job.child.once('close', resolve); job.child.once('error', reject); });
  assert.equal(job.done, true); assert.equal(job.code, 0); assert.ok(job.out.toString().includes(marker));
  const stale = await manager.bridge.disconnect(); assert.equal(stale.status, 'disconnected');
  await assert.rejects(client.callTool('write_file', { path: 'late.txt', content: 'never' }));
  assert.equal(fs.existsSync(path.join(directory, 'late.txt')), false);
  console.log('NATIVE_LOCAL_ACTION_PROOF', JSON.stringify({ realHttpMcp: true, exactOwnership: true, writeEditReadback: true, commandDone: job.done, exitCode: job.code, hostedChatGpt: false }));
});

test('disconnect during secure native setup cannot start a late helper or revive its connection', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-setup-stop-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let entered, release, starts = 0;
  const saving = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const secureStore = { listSecrets: async () => [], saveSecret: async () => { entered(); await gate; }, withSecret: async (_, use) => use('private-key') };
  const threadId = 'setup-thread', conversationId = crypto.randomUUID(), browserId = 'setup-browser';
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), secureStore,
    nativeArtifact: { binary: fileURLToPath(import.meta.url), sha256: 'a'.repeat(64) },
    toolHostForBinding: () => ({ specs: () => [], cancel: async () => {} }), getContext: id => ({ threadId: id, workspacePath: directory }),
    nativeTunnelFactory: () => ({ view: () => ({ status: 'connecting' }), start: async () => { starts++; }, close: async () => {} }) });
  t.after(() => manager.close());
  await manager.start({ threadId });
  await manager.bridge.pair({ version: 1, extensionId: 'a'.repeat(32), browserId });
  await manager.bridge.reportTabs({ browserId, tabs: [{ id: 1, url: `https://chatgpt.com/c/${conversationId}` }] });
  const binding = await manager.bridge.bind({ browserId, tabId: 1, conversationId, threadId, workspacePath: directory });
  const command = await manager.bridge.poll();
  await manager.bridge.observe({ binding, nonce: command.nonce, snapshot: { conversationId, accountReady: true, models: [], selectedModel: null, requestIds: [] } });
  const starting = manager.startNativeTools({ surface: 'core', tunnelId: 'tunnel_' + 'a'.repeat(32), apiKey: 'private-key' });
  void starting.catch(() => {});
  await saving; await manager.close(); release();
  await assert.rejects(starting, /changed|connection|setup/i);
  assert.equal(starts, 0);
});

test('native shutdown still closes owned transports when a local cancellation reports an error', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-close-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let helpersClosed = 0, gatewaysClosed = 0;
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}) });
  manager.nativeHosts.set('failed-native', { cancel: async () => { throw new Error('Owned job termination unconfirmed'); } });
  manager.nativeTunnels.set('core', { close: async () => { helpersClosed++; } });
  manager.gateway = { close: async () => { gatewaysClosed++; } };
  await assert.rejects(manager.closeNative(), /termination unconfirmed/);
  assert.equal(helpersClosed, 1); assert.equal(gatewaysClosed, 1);
});

test('a stopped browser binding cannot enable a late native helper even while its selected page remains ready', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-stopped-native-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binary = path.join(directory, 'publisher-fixture.exe'); fs.writeFileSync(binary, 'fixture');
  let starts = 0;
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)),
    getContext: threadId => ({ threadId, workspacePath: directory }), nativeArtifact: { binary }, toolHostForBinding: () => ({ specs: () => [], cancel: async () => {} }),
    secureStore: { listSecrets: async () => [], saveSecret: async () => {}, withSecret: async (_, use) => use('fixture-key') },
    nativeTunnelFactory: () => ({ start: async () => { starts++; }, close: async () => {}, view: () => ({ status: 'connected' }) }) });
  await manager.init(); await manager.start({ threadId: 'stopped-owner' }); t.after(() => manager.close());
  const browserId = 'stopped-browser', conversationId = crypto.randomUUID();
  await manager.bridge.pair({ version: 1, extensionId: 'a'.repeat(32), browserId });
  await manager.bridge.reportTabs({ browserId, tabs: [{ id: 1, url: `https://chatgpt.com/c/${conversationId}` }] });
  const binding = await manager.bridge.bind({ browserId, tabId: 1, conversationId, threadId: 'stopped-owner', workspacePath: directory });
  const poll = await manager.bridge.poll(); await manager.bridge.observe({ binding, nonce: poll.nonce, snapshot: { conversationId, accountReady: true, models: [], selectedModel: null, requestIds: [] } });
  await manager.cancel(binding.threadId);
  await assert.rejects(manager.startNativeTools({ surface: 'core', tunnelId: 'tunnel_' + 'a'.repeat(32), apiKey: 'fixture-key' }), /stop|cancel/i);
  assert.equal(starts, 0);
});

test('native setup rejects removed tool-group connections before saving a key or starting a helper', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-collision-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let saved = 0, starts = 0;
  const binary = path.join(directory, 'fixture-native.exe'); fs.writeFileSync(binary, 'fixture');
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}), nativeArtifact: { binary },
    nativeTunnelFactory: () => { starts++; }, secureStore: { listSecrets: async () => [], saveSecret: async () => { saved++; }, withSecret: async () => {} } });
  const tunnelId = 'tunnel_' + 'a'.repeat(32);
  await manager.nativeSettings.run(state => { state.tunnels.core = { tunnelId, desired: true }; }, true);
  await assert.rejects(manager.startNativeTools({ surface: 'desktop', tunnelId, apiKey: 'fixture-key' }), /supported native tool connection/i);
  assert.equal(starts, 0); assert.equal(saved, 0);
});

test('concurrent native setup reserves its tunnel before any credential or gateway await', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-native-reservation-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binary = path.join(directory, 'fixture-native.exe'); fs.writeFileSync(binary, 'fixture');
  let entered, release, saved = 0;
  const reached = new Promise(resolve => { entered = resolve; }), blocked = new Promise(resolve => { release = resolve; });
  const manager = new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), getContext: () => ({}), nativeArtifact: { binary },
    secureStore: { listSecrets: async () => [], saveSecret: async () => { saved++; }, withSecret: async () => {} } });
  manager.startNativeGateway = async () => { entered(); await blocked; throw new Error('Fixture gateway closed'); };
  const tunnelId = 'tunnel_' + 'b'.repeat(32);
  const first = manager.startNativeTools({ surface: 'core', tunnelId, apiKey: 'fixture-key' });
  void first.catch(() => {}); await reached;
  // Timeout bounds a broken implementation that lets the competing setup enter the blocked gateway.
  const competing = manager.startNativeTools({ surface: 'core', tunnelId, apiKey: 'other-key' });
  void competing.catch(() => {});
  const timeout = setTimeout(release, 100);
  try { await assert.rejects(competing, /already being set up/i); }
  finally { clearTimeout(timeout); release(); }
  await assert.rejects(first, /Fixture gateway closed/); assert.equal(saved, 0);
});

test('encrypted desktop pairing restores the same companion with observation only and explicit disconnect stays disconnected', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-browser-restart-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(32), vaultFile = path.join(directory, 'vault.json');
  const secureStore = new SecureStore({ file: vaultFile, safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async () => { throw new Error('fixture encryption configured below'); },
    decryptStringAsync: async () => { throw new Error('fixture encryption configured below'); },
  } });
  secureStore.safeStorage.encryptStringAsync = async text => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv), bytes = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
  };
  secureStore.safeStorage.decryptStringAsync = async bytes => {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28));
    return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString() };
  };
  const threadId = 'encrypted-restart-thread', browserId = 'encrypted-restart-browser', conversationId = crypto.randomUUID();
  let launches = 0;
  const make = () => new DesktopChatGptBrowser({ directory, resourceRoot: fileURLToPath(new URL('../../', import.meta.url)), secureStore,
    nativeTunnelFactory: () => { launches++; throw new Error('Restart must not start an action transport'); }, getContext: id => ({ threadId: id, workspacePath: directory }) });
  let manager = make(); await manager.init(); const setup = await manager.start({ threadId });
  await manager.bridge.pair({ version: 1, extensionId: 'a'.repeat(32), browserId });
  await manager.bridge.reportTabs({ browserId, tabs: [{ id: 1, url: `https://chatgpt.com/c/${conversationId}` }] });
  const binding = await manager.bridge.bind({ browserId, tabId: 1, conversationId, threadId, workspacePath: directory });
  await manager.close();
  assert.equal(fs.existsSync(vaultFile), true);
  const disk = fs.readFileSync(vaultFile, 'utf8');
  assert.equal(disk.includes(setup.pairingUrl.split('#')[1]), false); assert.equal(disk.includes(conversationId), false); assert.equal(disk.includes(browserId), false);
  manager = make(); await manager.init();
  assert.equal(manager.bridge.address, setup.pairingUrl.split('/#')[0]); assert.deepEqual(manager.bridge.view().binding, binding);
  assert.equal(manager.view().status, 'observing'); assert.equal(launches, 0);
  await manager.disconnect();
  manager = make(); await manager.init(); assert.equal(manager.bridge, null); assert.equal(launches, 0); await manager.close();
});
