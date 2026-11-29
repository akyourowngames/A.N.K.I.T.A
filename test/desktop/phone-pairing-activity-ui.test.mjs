import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../desktop/renderer/', import.meta.url));
const ROUTE = '/phone-activity-fixture';
const FINGERPRINT = `${'AB:'.repeat(31)}CD`;
const now = new Date();
const snapshot = {
  state: 'ready', error: null, address: 'https://192.168.1.20:8443/v1/ankita-companion', browserUrl: null,
  name: 'Studio desktop', port: 8443, fingerprint: FINGERPRINT, addresses: ['192.168.1.20'], preferredAddress: null, running: true,
  invitation: null,
  pending: [{ requestId: 'request-fixture', deviceName: 'Krish phone', platform: 'android', createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 60_000).toISOString() }],
  devices: [{
    id: 'device-fixture', name: 'Krish phone', platform: 'android', teammateId: 'chief', teammateName: 'Chief',
    createdAt: now.toISOString(), lastSeenAt: now.toISOString(), online: true, activeRun: null,
    activity: {
      watching: [{ sessionId: 'chief', lastPollAt: now.toISOString() }],
      lastPollAt: now.toISOString(), lastActionAt: now.toISOString(),
      counters: { messages: 3, approvals: 1, stops: 0, reads: 12 },
    },
  }],
  teammates: [{ id: 'chief', name: 'Chief' }, { id: 'research', name: 'Research desk' }],
  activity: [{ at: now.toISOString(), deviceId: 'device-fixture', deviceName: 'Krish phone', action: 'message', sessionId: 'chief', outcome: 'ok' }],
  push: { enabled: true, registered: 1 },
};

test('phone settings show watched sessions, counters and the audit log without secrets', async t => {
  const vite = await createServer({ configFile: false, root: ROOT, server: { middlewareMode: true }, appType: 'custom' });
  const server = http.createServer(async (request, response) => {
    if (request.url !== ROUTE) return vite.middlewares(request, response);
    response.setHeader('Content-Type', 'text/html');
    response.end(await vite.transformIndexHtml(ROUTE, `<!doctype html><html data-theme="graphite"><body><main class="desktop-workbench"><div id="root"></div></main><script type="module">
      import React from 'react';import{createRoot}from'react-dom/client';import{PhonePairingSettings}from'/src/components/PhonePairingSettings.tsx';import'/src/styles.css';import'/src/workbench.css';
      const snapshot=${JSON.stringify(snapshot)};
      window.ankita={onEvent:()=>()=>{},invoke:async(action)=>snapshot};
      createRoot(document.getElementById('root')).render(React.createElement(PhonePairingSettings));
    </script></body></html>`));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await vite.close(); });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${ROUTE}`);
  await page.getByText('Krish phone', { exact: true }).first().waitFor();
  await page.getByText('Activity', { exact: true }).first().waitFor();
  for (const text of ['3 messages', '1 approvals', '0 stops', '12 reads']) await page.getByText(text, { exact: true }).first().waitFor();
  await page.getByText('Watching Chief', { exact: true }).waitFor();
  await page.getByText(/Sent a message/).waitFor();
  await page.getByText('This phone will be able to read and message every teammate on this computer, and answer any approval.', { exact: true }).waitFor();
  assert.equal((await page.locator('.phone-activity').first().innerText()).includes('AB:'), false, 'the activity panel does not repeat credentials');
  for (const width of [1280, 620, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no overflow at ${width}`);
  }
  assert.deepEqual(errors, []);
  console.log('PHONE_ACTIVITY_UI_OK: watched sessions, counters, action log, disclosure copy and 1280/620/390 layout.');
});
