import { HELPER_MESSAGE } from './protocol.mjs';
import { CONTROL_MESSAGES, CONTROL_STATUS_MS, CONTROL_REPAIR_MESSAGE } from './control-protocol.mjs';

export function initBrowserControls() {
const element = name => document.getElementById('browser-' + name);
const connection = element('connection'), pairing = element('pairing'), controls = element('controls'), status = element('status');

async function send(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...extra });
  if (result?.error) throw new Error(result.error);
  return result;
}

async function refresh() {
  try {
    const state = await send(CONTROL_MESSAGES.status);
    connection.textContent = state.needsPairing ? CONTROL_REPAIR_MESSAGE : state.connected ? 'Connected to ANKITA' :
      state.paused ? 'Connection paused' : state.paired && !state.control ? 'Page capture is paired. Add a browser-control code below to enable control.' :
        state.paired ? 'Waiting for ANKITA — reconnects automatically' : 'Not paired';
    pairing.hidden = state.paired && state.control;
    controls.hidden = !state.paired;
    element('resume').hidden = !state.paused;
    element('disconnect').hidden = state.paused;
  } catch {
    connection.textContent = 'Reopen this companion to check the browser connection.';
  }
}

for (const [name, type] of [['resume', CONTROL_MESSAGES.resume], ['disconnect', CONTROL_MESSAGES.disconnect], ['unpair', CONTROL_MESSAGES.unpair]]) {
  element(name).addEventListener('click', async () => {
    try { await send(type); status.textContent = ''; await refresh(); }
    catch (error) { status.textContent = error.message; }
  });
}

element('pair').addEventListener('click', async () => {
  const setup = element('setup');
  element('pair').disabled = true;
  status.textContent = 'Pairing…';
  try {
    await send(HELPER_MESSAGE.pair, { setup: setup.value });
    status.textContent = 'Paired. Drag a teammate onto a webpage to attach it.';
    setup.value = '';
    await refresh();
  } catch (error) { status.textContent = error.message; }
  finally { element('pair').disabled = false; }
});

void refresh();
const timer = setInterval(() => void refresh(), CONTROL_STATUS_MS);
window.addEventListener('unload', () => clearInterval(timer), { once: true });
}
