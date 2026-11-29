import http from 'node:http';
import fs from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { localhostHostValidation } from '@modelcontextprotocol/node';
import { RequestOwners, sameBinding } from '../../src/integrations/chatgpt-browser/request-owners.mjs';
import { CHATGPT_COMPANION_UPDATE_MESSAGE } from '../../desktop/shared/chatgpt-browser.mjs';
import { SIGN_IN_ERRORS } from '../../desktop/chatgpt-companion/sign-in.mjs';
import { JSON_CONTENT_TYPE, HTTP_STATUS, LOCAL_HTTP_PROTOCOL, BEARER_PREFIX, BROWSER_BINDING_FIELDS, BROWSER_BLOCK_REASONS, BROWSER_TRANSPORT_NOTICE } from '../../src/integrations/chatgpt-browser/protocol.mjs';
import { COMPANION_VERSION, BRIDGE_HOST, BRIDGE_PORT, BRIDGE_MAX_BODY_BYTES, BRIDGE_SECRET_NAME, OBSERVATION_MAX_AGE_MS,
  MAX_TABS, MAX_MODELS, MAX_REQUEST_IDS, MAX_ID_CHARS, ROUTES, EXTENSION_ID_PATTERN, PAGE_UNAVAILABLE_STATUS, BRIDGE_READY_STATUS, BRIDGE_OBSERVING_STATUS,
  MODEL_MODES, OBSERVATION_REASONS, BRIDGE_DISCOVERY_PORTS, BRIDGE_APP_ID, CHATGPT_ORIGIN, OPENING_FRAGMENT_KEY, WORKER_TARGET_FIELD, CHAT_LIST_NONCE_FIELD, OPEN_CHAT_URL_FIELD, MAX_CHAT_LIST, conversationFromUrl, openingFromUrl, CONVERSATION_PATTERN } from './config.mjs';

const POST = 'POST'; const GET = 'GET'; const EXTENSION_ORIGIN_PREFIX = 'chrome-extension://';
const AUTH_PREFIX = BEARER_PREFIX; const NO_CACHE = 'no-store';
const OWNER_BINDING_UNAVAILABLE_MESSAGE = 'Request owner browser binding is unavailable'; // Shared refusal for absent/blocked page authority; a transient freshness gap waits instead.
const WORKER_OPENING_UNAVAILABLE_MESSAGE = 'Worker chat opening is unavailable';
const CHAT_SELECTION_REQUIRED_MESSAGE = 'Choose an existing ChatGPT chat in Settings before connecting';
const WORKER_TAB_OWNERSHIP_MESSAGE = 'Worker chat does not own this teammate and workspace';
const WORKER_BINDING_LOST_MESSAGE = 'Worker chat no longer owns the selected browser binding';
const PARENT_REQUEST_OWNERSHIP_LOST_MESSAGE = 'Parent chat request ownership was lost';
const buildWorkerTargetUrl = openingId => {
  const target = new URL(CHATGPT_ORIGIN);
  target.hash = new URLSearchParams({ [OPENING_FRAGMENT_KEY]: openingId }).toString();
  return target.href;
};
const statusError = (message, status = HTTP_STATUS.badRequest) => Object.assign(new Error(message), { status });
const opaque = value => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const chatGptTab = url => { try { return new URL(url).origin === CHATGPT_ORIGIN; } catch { return false; } }; // Handoff inventory accepts a regular new-chat tab, without treating it as a model binding.
const chatGptHome = url => { try { const page = new URL(url); return page.origin === CHATGPT_ORIGIN && page.pathname === '/'; } catch { return false; } }; // A plain home tab is eligible for a host-assigned opening identity.
const equals = (a, b) => { const aa = Buffer.from(a); const bb = Buffer.from(b); return aa.length === bb.length && timingSafeEqual(aa, bb); };
const reply = (res, status, value) => { res.writeHead(status, { 'Content-Type': JSON_CONTENT_TYPE, 'Cache-Control': NO_CACHE }); res.end(JSON.stringify(value)); };
async function body(req) {
  const chunks = []; let size = 0;
  if (Number(req.headers['content-length']) > BRIDGE_MAX_BODY_BYTES) throw statusError('Body too large', HTTP_STATUS.payloadTooLarge);
  for await (const chunk of req) { size += chunk.length; if (size > BRIDGE_MAX_BODY_BYTES) throw statusError('Body too large', HTTP_STATUS.payloadTooLarge); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw statusError('Invalid JSON'); }
}

/** External browser transport only. Host context/secret admission never comes from page messages. */
export async function createCompanionBridge({ config, secrets, store, onObservation, onChange, delivery, managedBrowserId, getAppIdentities = () => [], getSignInOffer, acceptSignIn } = {}) {
  if (!config?.workspacePath || !config?.threadId || !secrets?.withSecret) throw new TypeError('Bridge requires explicit workspace, thread and protected secret provider');
  const modelMode = config.modelMode ?? MODEL_MODES.explicit;
  const workspacePath = fs.realpathSync(config.workspacePath);
  if (!fs.statSync(workspacePath).isDirectory()) throw new Error('Proof workspace is not a directory');
  const ownerSets = new Map(); let owners = new RequestOwners(); const workerOpenings = new Set(); let activeWorker = null, workerTarget = null;
  const clearOwnerSets = () => { for (const value of ownerSets.values()) value.clear(); ownerSets.clear(); };
  const validateHost = localhostHostValidation();
  const restored = await store?.load?.();
  const hostId = opaque(config.hostId) ? config.hostId : opaque(restored?.hostId) ? restored.hostId : randomUUID(); // Stable app-profile identity accompanies discovery; ports are not identities.
  if (managedBrowserId !== undefined && !opaque(managedBrowserId)) throw new TypeError('Invalid owned browser identity');
  let pairing = managedBrowserId ? { browserId: managedBrowserId, transport: 'owned' } : restored?.pairing ?? null, tabs = [], binding = restored?.binding ? Object.freeze({ ...restored.binding }) : null, nonce = null, observation = null, observedAt = null;
  let lastActiveTabId = null, activeTabReported = false, reportedActiveTabId = null;
  let selectedTabUnavailable = false; // Current tab inventory can revoke page authority without discarding unsettled Send custody.
  let showRequested = false; // One explicit host Show click; never an automatic focus change during background polling.
  let chatList = [], chatListNonce = null, chatListAt = 0; // Visible sidebar chats reported by the extension, never a private history fetch.
  let openChatRequest = null; // One exact existing conversation the owner chose; cleared once it becomes the binding.
  let disconnected = restored?.desired === false;
  let port = BRIDGE_PORT;
  if (restored?.address) {
    const address = new URL(restored.address);
    if (address.protocol !== LOCAL_HTTP_PROTOCOL || address.hostname !== BRIDGE_HOST || address.pathname !== '/' || address.hash || address.search || address.username || address.password || !address.port) throw new Error('Invalid restored bridge address');
    port = Number(address.port);
  }
  if (pairing && ((!managedBrowserId && !EXTENSION_ID_PATTERN.test(pairing.extensionId)) || !opaque(pairing.browserId))) throw new Error('Invalid restored companion identity');
  if (binding) {
    if (!pairing || binding.browserId !== pairing.browserId || binding.threadId !== config.threadId || binding.workspacePath !== workspacePath ||
        !Number.isSafeInteger(binding.tabId) || BROWSER_BINDING_FIELDS.filter(key => key !== 'tabId' && key !== 'workspacePath').some(key => !opaque(binding[key]) && !(key === 'conversationId' && binding.conversationId === null && opaque(binding.openingId)))) throw new Error('Invalid restored browser binding');
    owners.bind(binding); ownerSets.set(binding.epoch, owners); await delivery?.recover(binding);
  }
  const persist = () => store?.save?.({ desired: !disconnected, pairing, binding, address: bridge.address, hostId });
  let bindingAdmissions = Promise.resolve();
  const admitBinding = action => {
    // Selection changes and durable Send admission share custody even across asynchronous journal reads.
    const task = bindingAdmissions.catch(() => {}).then(action);
    bindingAdmissions = task; return task;
  };
  const replaceBinding = async input => {
    binding = Object.freeze({ leaseId: randomUUID(), epoch: randomUUID(), browserId: pairing.browserId, tabId: input.tabId,
      conversationId: input.conversationId, ...(input.openingId ? { openingId: input.openingId } : {}), threadId: config.threadId, workspacePath });
    observation = null; observedAt = null; nonce = null; clearOwnerSets(); owners = new RequestOwners(); owners.bind(binding); ownerSets.set(binding.epoch, owners);
    selectedTabUnavailable = false;
    await persist(); return { ...binding };
  };
  const requireSettledBinding = async () => {
    const current = binding;
    if (current && delivery && !await delivery.canReplaceBinding(current))
      throw statusError('Resume the unresolved reply or confirm Stop before changing the selected chat', HTTP_STATUS.conflict);
    if (!sameBinding(current, binding) && current !== binding) throw statusError('Selected browser binding changed', HTTP_STATUS.conflict);
  };
  const adoptOpening = (owner, operationId, receipt) => admitBinding(async () => {
    if (disconnected || closing || !sameBinding(owner, binding) || !binding.openingId) return false;
    if (binding.conversationId !== null) return binding.conversationId === receipt?.conversationId;
    const operation = await delivery?.store?.get(operationId);
    if (!operation?.dispatchedAt || !sameBinding(operation.binding, binding) || typeof receipt?.conversationId !== 'string' || !CONVERSATION_PATTERN.test('/c/' + receipt.conversationId) ||
        !opaque(receipt.userMessageId) || !opaque(receipt.turnId) || operation.baselineUserIds?.includes(receipt.userMessageId)) return false;
    binding = Object.freeze({ ...binding, conversationId: receipt.conversationId });
    owners.bind(binding, { preserve: true }); if (!activeWorker) await persist(); return true;
  });
  const adoptOpeningConversation = (owner, conversationId) => admitBinding(async () => {
    if (disconnected || closing || !sameBinding(owner, binding) || !binding.openingId) return false;
    if (binding.conversationId !== null) return binding.conversationId === conversationId;
    if (!opaque(conversationId) || !CONVERSATION_PATTERN.test('/c/' + conversationId)) return false;
    const pending = await delivery?.readback(binding);
    if (!pending?.dispatchedAt) return false; // Only an owned, already-clicked Send may advance a blank opening.
    binding = Object.freeze({ ...binding, conversationId });
    owners.bind(binding, { preserve: true }); if (!activeWorker) await persist(); return true;
  });
  const active = new Set(); let closing = false, server;
  const view = () => {
    const fresh = observedAt !== null && Date.now() - observedAt <= OBSERVATION_MAX_AGE_MS;
    const accountReady = fresh && observation?.accountReady === true;
    const matches = observation?.models?.filter(model => model.id === observation.selectedModel && model.available &&
      (!observation.selectedEffort || model.effort === observation.selectedEffort)) ?? [];
    const selected = matches.length === 1 ? matches[0] : null;
    return { status: disconnected || closing ? 'disconnected' : !pairing ? 'pairing-required' : !binding || selectedTabUnavailable ? 'select-tab' : !fresh ? BRIDGE_OBSERVING_STATUS : observation?.blockedReason ? 'blocked' : !accountReady ? PAGE_UNAVAILABLE_STATUS : !selected && modelMode !== MODEL_MODES.current ? 'model-unavailable' : BRIDGE_READY_STATUS,
      binding: binding && { ...binding }, accountReady: Boolean(accountReady), selectedModel: fresh ? observation?.selectedModel ?? null : null,
      models: fresh ? observation?.models ?? [] : [], nativeAppTagsReady: fresh && observation?.nativeAppTagsReady === true,
      modelMode, blockedReason: fresh ? observation?.blockedReason ?? null : null, observationReason: fresh ? observation?.observationReason ?? null : null, observedAt,
      chats: chatList.map(chat => ({ ...chat })), chatListAt: chatListAt || null,
      ...(getSignInOffer ? { signInOffer: disconnected || closing ? null : getSignInOffer() } : {}) };
  };
  const bridge = {
    address: null, view,
    requestShow() { if (!disconnected && !closing) showRequested = true; },
    requestChatList() {
      if (disconnected || closing || !pairing) return false;
      chatListNonce = randomUUID(); onChange?.(); return true;
    },
    requestOpenChat(conversationId) {
      if (disconnected || closing || !pairing || !opaque(conversationId) || !CONVERSATION_PATTERN.test('/c/' + conversationId)) return false;
      openChatRequest = { conversationId, at: Date.now() }; onChange?.(); return true;
    },
    async reportChats(input) {
      return admitBinding(async () => {
        if (!pairing || input?.browserId !== pairing.browserId || disconnected || input?.nonce !== chatListNonce) return false;
        if (!Array.isArray(input.chats) || input.chats.length > MAX_CHAT_LIST) return false;
        const rows = input.chats.map(chat => ({
          id: chat?.id,
          title: typeof chat?.title === 'string' ? chat.title.replace(/\s+/g, ' ').trim().slice(0, MAX_ID_CHARS) : '',
        })).filter(chat => opaque(chat.id) && chat.title && CONVERSATION_PATTERN.test('/c/' + chat.id) && chat.title.length <= MAX_ID_CHARS);
        chatList = rows.filter((chat, index) => rows.findIndex(item => item.id === chat.id) === index);
        chatListNonce = null; chatListAt = Date.now(); onChange?.(); return true;
      });
    },
    async pair(input) {
      if (managedBrowserId) throw statusError('Owned browser uses internal admission', HTTP_STATUS.forbidden);
      if (disconnected || closing) throw statusError('Explicitly disconnected; host must authorize a new connection', HTTP_STATUS.conflict);
      if (input?.version !== COMPANION_VERSION) throw statusError('Companion version mismatch', HTTP_STATUS.conflict);
      if (!EXTENSION_ID_PATTERN.test(input.extensionId) || !opaque(input.browserId)) throw statusError('Invalid companion identity');
      if (pairing && (pairing.extensionId !== input.extensionId || pairing.browserId !== input.browserId)) throw statusError('Another companion already owns this bridge', HTTP_STATUS.conflict);
      pairing = { extensionId: input.extensionId, browserId: input.browserId };
      await persist();
      onChange?.();
      return { version: COMPANION_VERSION, status: view().status };
    },
    async reportTabs(input) {
      return admitBinding(async () => {
      if (!pairing || input.browserId !== pairing.browserId || disconnected) throw statusError('Wrong paired browser', HTTP_STATUS.forbidden);
      if (!Array.isArray(input.tabs) || input.tabs.length > MAX_TABS) throw statusError('Invalid tab list');
      tabs = input.tabs.map(tab => ({ id: tab.id, conversationId: conversationFromUrl(tab.url), openingId: openingFromUrl(tab.url), homeTab: chatGptHome(tab.url), title: typeof tab.title === 'string' ? tab.title.slice(0, MAX_ID_CHARS) : '',
        ...(config.signInOnly ? { signInTab: chatGptTab(tab.url) } : {}) }))
        .filter(tab => Number.isSafeInteger(tab.id) && (tab.signInTab || tab.conversationId || (!config.signInOnly && tab.homeTab) || (tab.openingId && (tab.openingId === config.openingId || workerOpenings.has(tab.openingId)))));
      reportedActiveTabId = Number.isSafeInteger(input.activeTabId) && tabs.some(tab => tab.id === input.activeTabId) ? input.activeTabId : null;
      if (reportedActiveTabId !== null && !activeTabReported) {
        lastActiveTabId = reportedActiveTabId; activeTabReported = true;
      }
      const activeChanged = reportedActiveTabId !== null && activeTabReported && reportedActiveTabId !== lastActiveTabId;
      const currentTab = binding && tabs.find(tab => tab.id === binding.tabId);
      const openingAdvanced = Boolean(binding?.conversationId === null && binding.openingId && currentTab?.conversationId);
      const currentMatches = Boolean(currentTab && (currentTab.conversationId === binding.conversationId ||
        (binding.conversationId === null && binding.openingId && (currentTab.openingId === binding.openingId || currentTab.homeTab))));
      const activeTab = reportedActiveTabId === null ? null : tabs.find(tab => tab.id === reportedActiveTabId);
      const followActive = Boolean(binding && !config.signInOnly && !activeWorker && activeTab &&
        (openingAdvanced || !currentMatches || (activeChanged && activeTab.id !== binding.tabId)));
      if (binding && followActive) {
        const canReplace = !delivery || await delivery.canReplaceBinding(binding);
        if (canReplace) {
          if (!activeTab.conversationId && config.allowBlankOpening === false) {
            selectedTabUnavailable = false; // A blank home is not an ANKITA chat; keep the last selected existing conversation.
          } else {
            const next = activeTab.conversationId ? { tabId: activeTab.id, conversationId: activeTab.conversationId } :
              { tabId: activeTab.id, conversationId: null, openingId: activeTab.openingId ?? randomUUID() };
            binding = await replaceBinding(next);
            lastActiveTabId = reportedActiveTabId;
          }
        } else if (!openingAdvanced && !currentMatches) {
          selectedTabUnavailable = true; nonce = null; observedAt = null;
          owners.observe(binding, []); // Wake waiters to revoke freshness; retain exact ownership for return to this same page.
          await delivery.block(binding, 'transport');
        } else selectedTabUnavailable = false; // Keep the exact old receipt readable until the active chat can be safely changed.
        await persist();
      } else if (binding && !currentMatches) {
        if (delivery && !await delivery.canReplaceBinding(binding)) {
          selectedTabUnavailable = true; nonce = null; observedAt = null;
          owners.observe(binding, []); // Wake waiters to revoke freshness; retain exact ownership for return to this same page.
          await delivery.block(binding, 'transport');
        } else { clearOwnerSets(); activeWorker = null; workerTarget = null; workerOpenings.clear(); binding = null; nonce = null; observation = null; observedAt = null; }
        await persist();
      } else {
        selectedTabUnavailable = false;
        if (binding && activeTab?.id === binding.tabId) lastActiveTabId = reportedActiveTabId;
      }
      onChange?.();
      return { status: view().status, binding: binding && { ...binding } };
      });
    },
    listTabs() { return tabs.map(tab => ({ ...tab, browserId: pairing.browserId, bound: binding?.tabId === tab.id })); },
    async bind(input) {
      if (config.signInOnly) throw statusError('This connection only carries an explicit sign-in transfer', HTTP_STATUS.forbidden);
      return admitBinding(async () => {
      if (!pairing || disconnected || input.browserId !== pairing.browserId) throw statusError('Browser is not paired', HTTP_STATUS.forbidden);
      if (input.threadId !== config.threadId || fs.realpathSync(input.workspacePath) !== workspacePath) throw statusError('Host workspace/thread cannot be replaced', HTTP_STATUS.forbidden);
       const selected = tabs.find(tab => tab.id === input.tabId && (input.conversationId ? tab.conversationId === input.conversationId :
         input.openingId ? input.openingId === config.openingId && opaque(input.openingId) && tab.openingId === input.openingId : tab.homeTab));
       if (!selected) throw statusError('Selected tab does not own the conversation', HTTP_STATUS.forbidden);
      // Repeating Observe on the same selection preserves its pending reply and exact native owners.
       const conversationId = input.conversationId ?? null;
       if (selected.homeTab && conversationId === null && !input.openingId && config.allowBlankOpening === false) throw statusError(CHAT_SELECTION_REQUIRED_MESSAGE, HTTP_STATUS.forbidden);
       if (binding?.tabId === input.tabId && binding.conversationId === conversationId) return { ...binding };
      await requireSettledBinding();
       const openingId = selected.homeTab && conversationId === null ? input.openingId ?? randomUUID() : input.openingId;
       const result = await replaceBinding({ ...input, conversationId, ...(openingId ? { openingId } : {}) });
       if (reportedActiveTabId === input.tabId) lastActiveTabId = reportedActiveTabId;
       onChange?.();
       return result;
      });
    },
    async registerWorkerOpening(owner, openingId) {
      return admitBinding(async () => {
        if (config.signInOnly || disconnected || !sameBinding(owner, binding) || !opaque(openingId) || workerOpenings.has(openingId) || workerOpenings.size >= MAX_REQUEST_IDS)
          throw statusError(WORKER_OPENING_UNAVAILABLE_MESSAGE, HTTP_STATUS.forbidden);
        workerOpenings.add(openingId); return true;
      });
    },
    async releaseWorkerOpening(owner, openingId) {
      return admitBinding(async () => {
        if (!sameBinding(owner, binding) || activeWorker?.child.openingId === openingId) return false;
        if (workerTarget?.openingId === openingId) workerTarget = null;
        return workerOpenings.delete(openingId);
      });
    },
    async requestWorkerTarget(owner, input) {
      return admitBinding(async () => {
        if (config.signInOnly || disconnected || activeWorker || workerTarget || !sameBinding(owner, binding) ||
            !opaque(input?.workerId) || !opaque(input?.openingId) || !workerOpenings.has(input.openingId))
          throw statusError(WORKER_OPENING_UNAVAILABLE_MESSAGE, HTTP_STATUS.forbidden);
        workerTarget = { workerId: input.workerId, openingId: input.openingId, parent: binding };
        return buildWorkerTargetUrl(input.openingId);
      });
    },
    async activateWorker(owner, input) {
      return admitBinding(async () => {
        if (config.signInOnly || disconnected || activeWorker || !sameBinding(owner, binding) ||
            input?.threadId !== config.threadId || input?.workspacePath !== workspacePath || !opaque(input?.workerId) ||
            !opaque(input?.openingId) || !workerOpenings.has(input.openingId) || !Number.isSafeInteger(input?.tabId) || input.tabId === binding.tabId ||
            (workerTarget && (workerTarget.workerId !== input.workerId || workerTarget.openingId !== input.openingId)) ||
            !tabs.some(tab => tab.id === input.tabId && tab.openingId === input.openingId && tab.conversationId === null))
          throw statusError(WORKER_TAB_OWNERSHIP_MESSAGE, HTTP_STATUS.forbidden);
        const parent = binding;
        binding = Object.freeze({ leaseId: parent.leaseId, epoch: randomUUID(), browserId: parent.browserId, tabId: input.tabId,
          conversationId: null, openingId: input.openingId, threadId: config.threadId, workspacePath });
        activeWorker = { workerId: input.workerId, parent, child: binding }; workerTarget = null;
        owners = new RequestOwners(); owners.bind(binding); ownerSets.set(binding.epoch, owners);
        observation = null; observedAt = null; nonce = null; selectedTabUnavailable = false;
        return { ...binding };
      });
    },
    async restoreWorker(owner, workerId) {
      return admitBinding(async () => {
        if (!activeWorker || activeWorker.workerId !== workerId || !sameBinding(owner, activeWorker.parent) || !sameBinding(binding, activeWorker.child))
          throw statusError(WORKER_BINDING_LOST_MESSAGE, HTTP_STATUS.conflict);
        const childOpeningId = activeWorker.child.openingId, childOwners = ownerSets.get(activeWorker.child.epoch);
        childOwners?.clear(); ownerSets.delete(activeWorker.child.epoch);
        binding = activeWorker.parent; activeWorker = null; workerTarget = null; workerOpenings.delete(childOpeningId);
        owners = ownerSets.get(binding.epoch);
        if (!owners) throw statusError(PARENT_REQUEST_OWNERSHIP_LOST_MESSAGE, HTTP_STATUS.conflict);
        observation = null; observedAt = null; nonce = null; selectedTabUnavailable = false;
        return { ...binding };
      });
    },
    async renewBinding(owner) {
      return admitBinding(async () => {
      if (!sameBinding(owner, binding) || view().status !== BRIDGE_READY_STATUS) throw new Error('Fresh selected browser binding is required for renewal');
      await requireSettledBinding();
      return replaceBinding(binding); // Host-only: an explicit new Send after settled Stop starts fresh custody.
      });
    },
    async poll() {
      if (!pairing || disconnected || selectedTabUnavailable) return { binding: null };
      if (openChatRequest && binding?.conversationId === openChatRequest.conversationId) openChatRequest = null;
      if (openChatRequest && Date.now() - openChatRequest.at > OBSERVATION_MAX_AGE_MS) openChatRequest = null;
      const selection = {
        ...(chatListNonce ? { [CHAT_LIST_NONCE_FIELD]: chatListNonce } : {}),
        ...(openChatRequest ? { [OPEN_CHAT_URL_FIELD]: `${CHATGPT_ORIGIN}/c/${openChatRequest.conversationId}` } : {}),
      };
      if (!binding) return { binding: null, ...(config.targetUrl ? { targetUrl: config.targetUrl } : {}), ...selection };
      const current = binding;
      const claimed = delivery && view().status === BRIDGE_READY_STATUS ? await delivery.poll(current) : null;
      const watched = delivery ? await delivery.readback(current) : null;
      const operation = claimed && { ...claimed, binding: { ...current } }, readback = watched && { ...watched, binding: { ...current } };
      const stopOperation = delivery ? await delivery.pollStop(current) : null;
      const stopReadback = delivery ? await delivery.stopReadback(current) : null;
      if (!sameBinding(current, binding) || disconnected) return { binding: null };
      const showTabId = showRequested ? binding.tabId : undefined; showRequested = false;
      nonce = randomUUID();
      const workerTargetUrl = workerTarget && sameBinding(workerTarget.parent, binding) ? buildWorkerTargetUrl(workerTarget.openingId) : undefined;
      return { binding: { ...binding }, nonce, operation, readback, stopOperation, stopReadback,
        ...selection,
        ...(workerTargetUrl ? { [WORKER_TARGET_FIELD]: workerTargetUrl } : {}), ...(showTabId !== undefined ? { showTabId } : {}), appIdentities: await getAppIdentities(binding) };
    },
    async observe(input) {
      if (disconnected || selectedTabUnavailable || !sameBinding(input?.binding, binding) || !nonce || input.nonce !== nonce) return false;
      const value = input.snapshot; nonce = null;
      if (!value) return false;
      if (!Array.isArray(value.models) || value.models.length > MAX_MODELS || !Array.isArray(value.requestIds) || value.requestIds.length > MAX_REQUEST_IDS) return false;
      const models = value.models.map(model => ({ id: opaque(model?.id) ? model.id : null, label: opaque(model?.label) ? model.label : null,
        available: model?.available === true, ...(opaque(model?.effort) ? { effort: model.effort } : {}) }));
      if (models.some(model => !model.id || !model.label)) return false;
      let adopted = false;
      if (binding.conversationId === null && binding.openingId && value.conversationId) {
        if (value.delivery?.receipt?.conversationId === value.conversationId) {
          if (!await adoptOpening(input.binding, value.delivery.operationId, value.delivery.receipt)) return false;
          adopted = true; // Durable identity precedes user receipt acceptance; original operation arguments stay immutable.
        } else if (value.openingActive === true) {
          if (!await adoptOpeningConversation(input.binding, value.conversationId)) return false;
          adopted = true; // The owned blank chat advanced before its user row became readable; keep observing the same tab.
        } else return false;
      }
      if (value.conversationId !== binding.conversationId) return false;
      const firstObservation = !observation;
      observation = { accountReady: value.accountReady === true, nativeAppTagsReady: value.nativeAppTagsReady === true, selectedModel: opaque(value.selectedModel) ? value.selectedModel : null,
        appSightings: Array.isArray(value.appSightings) ? value.appSightings.slice(0, MAX_REQUEST_IDS).filter(item => opaque(item?.requestId) && opaque(item.appId) && opaque(item.appName) && opaque(item.toolName))
          .map(({ requestId, appId, appName, toolName }) => ({ requestId, appId, appName, toolName })) : [],
        selectedEffort: opaque(value.selectedEffort) ? value.selectedEffort : null, models,
        requestIdCount: value.requestIds.length,
        requestEvidence: { observerReady: value.requestEvidence?.observerReady === true,
          streamIds: Number.isSafeInteger(value.requestEvidence?.streamIds) && value.requestEvidence.streamIds >= 0 && value.requestEvidence.streamIds <= MAX_REQUEST_IDS ? value.requestEvidence.streamIds : 0,
          domIds: Number.isSafeInteger(value.requestEvidence?.domIds) && value.requestEvidence.domIds >= 0 && value.requestEvidence.domIds <= MAX_REQUEST_IDS ? value.requestEvidence.domIds : 0 },
        observationReason: Object.values(OBSERVATION_REASONS).includes(value.observationReason) ? value.observationReason : null,
        blockedReason: BROWSER_BLOCK_REASONS.includes(value.blockedReason) ? value.blockedReason : null };
      observedAt = Date.now();
      if (firstObservation && !adopted) owners.prime(value.requestIds); else owners.observe(binding, value.requestIds); // First opening requests are current work, rather than historical chat baseline.
      await onObservation?.({ binding: { ...binding }, ...observation, modelMode, observedAt });
      if (observation.blockedReason && observation.blockedReason !== BROWSER_TRANSPORT_NOTICE) { await delivery?.block(binding, observation.blockedReason); return true; }
      if (delivery && value.delivery) {
        // A connection warning cannot erase the exact already-sent question/final.
        // view() is still blocked and onObservation has paused native transports.
        await delivery.receipt(value.delivery.operationId, binding, value.delivery.receipt);
        if (value.delivery.progress && !observation.blockedReason) await delivery.progress(value.delivery.operationId, binding, value.delivery.progress);
        if (value.delivery.answer) await delivery.observe(value.delivery.operationId, binding, value.delivery.answer);
      }
      if (observation.blockedReason) await delivery?.block(binding, observation.blockedReason);
      return true;
    },
    async authorize(input) {
      if (!delivery || disconnected || !sameBinding(input?.binding, binding)) return { allowed: false };
      const current = view();
      if (input.kind === 'stop') {
        // A fresh stream warning pauses new work, but cannot prevent an explicit,
        // exactly witnessed Stop of the generation already in this same page.
        if (current.status !== BRIDGE_READY_STATUS && !(current.status === 'blocked' && current.blockedReason === BROWSER_TRANSPORT_NOTICE)) return { allowed: false };
        return { allowed: await delivery.authorizeStop(input.operationId, binding, input.witness) };
      }
      if (current.status !== BRIDGE_READY_STATUS) return { allowed: false };
      if (!Array.isArray(input.witness?.baselineUserIds)) return { allowed: false };
      return { allowed: await delivery.authorize(input.operationId, binding, input.witness) };
    },
    async acknowledge(input) {
      if (!delivery || disconnected || !sameBinding(input?.binding, binding)) throw statusError('Browser receipt binding is unavailable', HTTP_STATUS.forbidden);
      if (input.kind === 'stop') return { accepted: await delivery.observeStop(input.operationId, binding, { receipt: input.receipt, confirmed: input.confirmed }) };
      if (input.failure === true) return { failed: Boolean(await delivery.fail(input.operationId, binding, input.reason)) };
      if (binding.conversationId === null && !await adoptOpening(input.binding, input.operationId, input.receipt)) throw statusError('Opening receipt is unavailable', HTTP_STATUS.conflict);
      return { accepted: await delivery.receipt(input.operationId, binding, input.receipt) };
    },
    async resolveRequestOwner(input) {
      const original = binding, status = view().status;
      if (!observation || ![BRIDGE_READY_STATUS, BRIDGE_OBSERVING_STATUS].includes(status)) throw new Error(OWNER_BINDING_UNAVAILABLE_MESSAGE);
      return owners.resolve({ ...input, ready: owner => {
        if (!sameBinding(original, binding) || !sameBinding(owner, binding)) throw new Error('Request owner browser binding changed');
        const current = view().status;
        if (current === BRIDGE_OBSERVING_STATUS) return false; // The existing bounded owner wait can absorb a refresh gap; stale evidence never admits execution.
        if (current !== BRIDGE_READY_STATUS) throw new Error(OWNER_BINDING_UNAVAILABLE_MESSAGE);
        return true;
      } });
    },
    async disconnect() {
      return admitBinding(async () => {
      disconnected = true; clearOwnerSets(); activeWorker = null; workerTarget = null; workerOpenings.clear(); binding = null; nonce = null; observation = null; observedAt = null;
      await persist(); onChange?.(); return { status: 'disconnected' };
      });
    },
    async enqueue(operation) {
      return admitBinding(async () => {
      if (disconnected || closing || selectedTabUnavailable || !sameBinding(operation?.binding, binding)) throw new Error('Operation does not own the current browser binding');
      if (operation.appNames?.length && !view().nativeAppTagsReady) throw new Error(CHATGPT_COMPANION_UPDATE_MESSAGE);
      if (operation.kind === 'send' && delivery) return delivery.enqueue(operation);
      if (operation.kind !== 'models') throw new Error('Only bound read-only model observations are enabled at this milestone');
      return { id: randomUUID() };
      });
    },
    async close() { closing = true; clearOwnerSets(); activeWorker = null; workerTarget = null; workerOpenings.clear(); await Promise.allSettled([...active]); if (server?.listening) await new Promise(resolve => server.close(resolve)); },
  };
  async function handle(req, res) {
    if (!validateHost(req, res)) return;
    if (closing) throw statusError('Bridge is closing', HTTP_STATUS.unavailable);
    const route = new URL(req.url, bridge.address).pathname;
    if (config.autoConnect && [ROUTES.hello, ROUTES.provision].includes(route)) {
      const origin = req.headers.origin ?? (EXTENSION_ID_PATTERN.test(req.headers['x-ankita-extension']) ? EXTENSION_ORIGIN_PREFIX + req.headers['x-ankita-extension'] : null);
      if (typeof origin !== 'string' || !origin.startsWith(EXTENSION_ORIGIN_PREFIX) || !EXTENSION_ID_PATTERN.test(origin.slice(EXTENSION_ORIGIN_PREFIX.length))) throw statusError('Companion extension origin required', HTTP_STATUS.forbidden);
      if (route === ROUTES.hello && req.method === GET) return reply(res, HTTP_STATUS.ok, { app: BRIDGE_APP_ID, version: COMPANION_VERSION, hostId, disconnected });
      if (route === ROUTES.provision && req.method === POST) {
        const input = await body(req);
        if (origin !== EXTENSION_ORIGIN_PREFIX + input.extensionId) throw statusError('Companion origin does not match', HTTP_STATUS.forbidden);
        if (input.hostId !== hostId) throw statusError('Selected ANKITA profile changed during discovery', HTTP_STATUS.conflict);
        await bridge.pair(input);
        const key = await secrets.withSecret(BRIDGE_SECRET_NAME, value => value);
        return reply(res, HTTP_STATUS.ok, { version: COMPANION_VERSION, hostId, key });
      }
      throw statusError('Unknown companion route', HTTP_STATUS.notFound);
    }
    const token = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith(AUTH_PREFIX) ? req.headers.authorization.slice(AUTH_PREFIX.length) : '';
    const authorized = await secrets.withSecret(BRIDGE_SECRET_NAME, secret => typeof secret === 'string' && token && equals(token, secret));
    if (!authorized) throw statusError('Companion authorization required', HTTP_STATUS.unauthorized);
    const input = req.method === POST ? await body(req) : {};
    const extensionId = pairing?.extensionId ?? input.extensionId;
    const origin = req.headers.origin;
    if (origin && (!EXTENSION_ID_PATTERN.test(extensionId) || origin !== EXTENSION_ORIGIN_PREFIX + extensionId)) throw statusError('Origin is not the paired extension', HTTP_STATUS.forbidden);
    if (route === ROUTES.pair && req.method === POST) return reply(res, HTTP_STATUS.ok, await bridge.pair(input));
    if (!pairing || disconnected) throw statusError('Companion is disconnected or unpaired', HTTP_STATUS.conflict);
    if (route === ROUTES.signIn && req.method === POST) {
      if (!config.signInOnly || !acceptSignIn) throw statusError('No sign-in transfer is waiting', HTTP_STATUS.forbidden);
      try { await acceptSignIn(input.id, pairing.browserId, input.cookies, () => !closing && !disconnected); }
      catch (error) { throw statusError(Object.values(SIGN_IN_ERRORS).includes(error.message) ? error.message : SIGN_IN_ERRORS.failed, HTTP_STATUS.conflict); }
      return reply(res, HTTP_STATUS.ok, { imported: true });
    }
    if (route === ROUTES.status && req.method === GET) return reply(res, HTTP_STATUS.ok, view());
    if (route === ROUTES.tabs && req.method === POST) { await bridge.reportTabs(input); return reply(res, HTTP_STATUS.ok, await bridge.listTabs()); }
    if (route === ROUTES.chats && req.method === POST) return reply(res, HTTP_STATUS.ok, { accepted: await bridge.reportChats(input) });
    if (route === ROUTES.bind && req.method === POST) return reply(res, HTTP_STATUS.ok, await bridge.bind({ ...input, threadId: config.threadId, workspacePath }));
    if (route === ROUTES.poll && req.method === GET) return reply(res, HTTP_STATUS.ok, await bridge.poll());
    if (route === ROUTES.observe && req.method === POST) return reply(res, HTTP_STATUS.ok, { accepted: await bridge.observe(input) });
    if (route === ROUTES.authorize && req.method === POST) return reply(res, HTTP_STATUS.ok, await bridge.authorize(input));
    if (route === ROUTES.receipt && req.method === POST) return reply(res, HTTP_STATUS.ok, await bridge.acknowledge(input));
    if (route === ROUTES.disconnect && req.method === POST) return reply(res, HTTP_STATUS.ok, await bridge.disconnect());
    throw statusError('Unknown companion route', HTTP_STATUS.notFound);
  }
  if (managedBrowserId) { await persist(); return bridge; }
  server = http.createServer((req, res) => {
    const task = handle(req, res).catch(error => { if (!res.headersSent) reply(res, error.status ?? HTTP_STATUS.badRequest, { error: error.message }); else res.end(); });
    active.add(task); task.finally(() => active.delete(task));
  });
  const candidates = config.autoConnect && !restored?.address ? config.discoveryPorts ?? BRIDGE_DISCOVERY_PORTS : [port];
  for (const candidate of candidates) {
    try {
      await new Promise((resolve, reject) => {
        const failed = error => { server.off('listening', ready); reject(error); };
        const ready = () => { server.off('error', failed); resolve(); };
        server.once('error', failed); server.once('listening', ready); server.listen(candidate, BRIDGE_HOST);
      });
      break;
    } catch (error) { if (error.code !== 'EADDRINUSE' || candidate === candidates.at(-1)) throw error; }
  }
  bridge.address = `${LOCAL_HTTP_PROTOCOL}//${BRIDGE_HOST}:${server.address().port}`;
  try { await persist(); } catch (error) { await bridge.close(); throw error; }
  return bridge;
}
