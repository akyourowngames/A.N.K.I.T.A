import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserOperationStore } from '../../src/integrations/chatgpt-browser/operation-store.mjs';
import { APP_TAG_REJECTION_CODE } from '../../src/integrations/chatgpt-browser/app-mentions.mjs';
import { ChatGptRuntime } from '../../src/integrations/chatgpt-browser/runtime.mjs';
import { BRIDGE_READY_STATUS } from '../../services/chatgpt-bridge/config.mjs';
import { CHATGPT_PROFILE_DIRECTORY } from '../../desktop/shared/chatgpt-browser.mjs';
import { DesktopChatGptBrowser } from '../../desktop/electron/chatgpt-browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const binding = { leaseId: 'lease', epoch: 'epoch', tabId: 3, conversationId: crypto.randomUUID(),
  browserId: 'browser', threadId: 'teammate', workspacePath: 'workspace' };
const receipt = { conversationId: binding.conversationId, userMessageId: crypto.randomUUID(), turnId: crypto.randomUUID() };

function setup(t, savedName = 'ANKITA Core') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-app-name-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new BrowserOperationStore({ directory: path.join(root, CHATGPT_PROFILE_DIRECTORY) });
  fs.writeFileSync(path.join(root, CHATGPT_PROFILE_DIRECTORY, 'native-connections.json'), JSON.stringify({
    version: 1,
    tunnels: { core: { tunnelId: `tunnel_${'a'.repeat(32)}`, desired: true } },
    apps: { appNames: { core: savedName }, autoMention: true },
    browser: { mode: 'chrome', identities: {} },
  }));
  const browser = new DesktopChatGptBrowser({ directory: root, resourceRoot: ROOT, nativeArtifact: {},
    getContext: id => ({ threadId: id, workspacePath: root }) });
  return { root, store, browser, stateFile: path.join(root, CHATGPT_PROFILE_DIRECTORY, 'native-connections.json') };
}

async function rememberAccepted(store) {
  const row = { id: crypto.randomUUID(), binding, kind: 'send', text: 'A previously accepted question', appNames: ['ANKITA Proof'] };
  await store.queue(row); await store.claim(row.id, binding);
  await store.dispatch(row.id, binding, { baselineUserIds: [], appMentions: [{ name: 'ANKITA Proof', path: 'app://asdk_app_proof' }] });
  await store.accept(row.id, binding, receipt);
}

test('the last app name ChatGPT accepted is adopted instead of the generated Core default', async t => {
  const { store, browser, stateFile } = setup(t);
  await rememberAccepted(store);
  const preferences = await browser.readNativePreferences();
  assert.equal(preferences.appNames.core, 'ANKITA Proof');
  assert.equal(browser.appPreferences.appNames.core, 'ANKITA Proof');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.apps.appNames.core, 'ANKITA Proof');
  assert.equal(state.apps.nameSource, 'history');
});

test('a name the owner saved is never replaced by older history', async t => {
  const { store, browser } = setup(t, 'ANKITA Proof');
  await rememberAccepted(store);
  assert.equal((await browser.readNativePreferences()).appNames.core, 'ANKITA Proof');
  await browser.saveAppPreferences({ appNames: { core: 'ANKITA Research' }, autoMention: true });
  assert.equal((await browser.readNativePreferences()).appNames.core, 'ANKITA Research',
    'an explicit non-default owner choice survives later reads');
});

test('a saved Core default adopts the proven name even when an earlier save marked it user', async t => {
  const { store, browser, stateFile } = setup(t);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  state.apps.nameSource = 'user';
  fs.writeFileSync(stateFile, JSON.stringify(state));
  await rememberAccepted(store);
  assert.equal((await browser.readNativePreferences()).appNames.core, 'ANKITA Proof');
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).apps.nameSource, 'history');
});

test('the runtime marks only a rejected app tag as safe to retry', async () => {
  const runtime = new ChatGptRuntime({
    bridge: { view: () => ({ binding, status: BRIDGE_READY_STATUS }) },
    delivery: { enqueue: async () => {} },
    store: { get: async () => null, list: async () => [] },
  });
  const completion = new Promise((_, reject) => { runtime.pending.set('operation', { id: 'operation', binding, reject }); });
  await runtime.deliveryEvent({ type: 'rejected', operationId: 'operation', binding, reason: 'app-not-found' });
  const error = await completion.catch(cause => cause);
  assert.equal(error?.code, APP_TAG_REJECTION_CODE);
  assert.equal(error?.reason, 'app-not-found');
});

test('a dispatched message with no native receipt becomes uncertain instead of thinking forever', async () => {
  let enqueuedId = null, uncertainId = null;
  const runtime = new ChatGptRuntime({
    bridge: { view: () => ({ binding, status: BRIDGE_READY_STATUS }), enqueue: async input => { enqueuedId = input.id; return { id: input.id }; } },
    delivery: { enqueue: async () => ({ id: 'unused' }) },
    store: { get: async () => null, list: async () => [], isStopped: async () => false, uncertain: async id => { uncertainId = id; return true; } },
    acceptTimeoutMs: 20,
  });
  await assert.rejects(runtime.send({ threadId: binding.threadId, text: 'No receipt question' }), /did not confirm that your message was received/);
  assert.equal(uncertainId, enqueuedId, 'the dispatched operation is marked uncertain');
  assert.equal(runtime.pending.size, 0);
});

test('a rejected Send reports the fixed companion reason to the worker panel', async () => {
  const runtime = new ChatGptRuntime({
    bridge: { view: () => ({ binding, status: BRIDGE_READY_STATUS }) },
    delivery: { enqueue: async () => {} },
    store: { get: async () => null, list: async () => [] },
  });
  const completion = new Promise((_, reject) => { runtime.pending.set('operation', { id: 'operation', binding, reject }); });
  await runtime.deliveryEvent({ type: 'rejected', operationId: 'operation', binding, reason: 'control-pending' });
  const error = await completion.catch(cause => cause);
  assert.match(error.message, /Send button/i);
  assert.equal(error.reason, 'control-pending');
});

test('a missing app tag retries without tags before any Send, but an unconfirmed tag never retries', async t => {
  const { browser } = setup(t);
  browser.mode = 'chrome'; browser.threadId = binding.threadId;
  browser.readNativePreferences = async () => {};
  browser.appPreferences = { appNames: { core: 'ANKITA Core' }, autoMention: true };
  browser.nativePreferences = { core: { desired: true } };
  const names = [];
  browser.runtime = { pending: new Map(), view: () => ({ status: BRIDGE_READY_STATUS, binding }), send: async input => {
    names.push(input.appNames);
    if (names.length === 1) {
      const error = new Error('An included app was not found in ChatGPT.');
      error.code = APP_TAG_REJECTION_CODE; error.reason = 'app-not-found'; throw error;
    }
    return { outcome: 'completed', text: 'Answer without app tags', operationId: crypto.randomUUID() };
  } };
  const answer = await browser.send({ threadId: binding.threadId, text: 'Question', includeTools: true });
  assert.equal(answer.text, 'Answer without app tags');
  assert.deepEqual(names, [['ANKITA Core'], []]);
  assert.match(browser.appTagNotice, /sent without app tags/);

  names.length = 0;
  browser.runtime.send = async input => {
    names.push(input.appNames);
    const error = new Error('ChatGPT did not accept the app tags.');
    error.code = APP_TAG_REJECTION_CODE; error.reason = 'app-tag-unconfirmed'; throw error;
  };
  await assert.rejects(browser.send({ threadId: binding.threadId, text: 'Question', includeTools: true }), /app tags/);
  assert.deepEqual(names, [['ANKITA Core']], 'an attempted tag cannot be resent automatically');
});
