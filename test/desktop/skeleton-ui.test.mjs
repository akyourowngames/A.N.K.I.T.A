import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

// Skeleton contract: while data is pending, a page shows shimmering placeholders
// and never the empty-text fallbacks. Resolving the data swaps one for the other.
const ROOT = fileURLToPath(new URL('../../desktop/renderer/', import.meta.url));
const WAIT_MS = 5000; // Milliseconds for bounded browser assertions.
const VIEWPORTS = [{ width: 320, height: 720 }, { width: 390, height: 780 }, { width: 1280, height: 900 }];

function html(body) {
  return `<!doctype html><html data-theme="graphite"><body><div id="root"></div>
  <script type="module">
    import React from 'react'; import { createRoot } from 'react-dom/client';
    import { TodayPage } from '/src/components/TodayPage.tsx';
    import { PluginsPage } from '/src/components/PluginsPage.tsx';
    import { SecureStoreProvider } from '/src/components/SecureStore.tsx';
    import '/src/styles.css'; import '/src/workbench.css';
    window.ankita = {
      invoke: (action, payload) => window.testInvoke(action, payload),
      redact: async text => text,
      onEvent: () => () => {},
      onMenuCommand: () => () => {},
      onUpdateEvent: () => () => {},
      windowAction: async () => true,
      openExternal: async () => {},
    };
    ${body}
  </script></body></html>`;
}

test('pending data paints skeletons, never empty states; resolved data swaps them out', async t => {
  const vite = await createServer({ configFile: false, root: ROOT, define: { __ANKITA_VERSION__: JSON.stringify('0.0.0-test') }, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  const pages = {
    '/skeleton-today': html(`
      createRoot(document.getElementById('root')).render(React.createElement(TodayPage, {
        teammates: [{ id: 'owner', name: 'Ankita' }], sidebarOpen: true, onToggleSidebar: () => {},
        onOpenThread: () => {}, onOpenJob: () => {}, onAsk: () => {}, onVoice: () => {},
      }));`),
    '/skeleton-plugins': html(`
      createRoot(document.getElementById('root')).render(React.createElement(SecureStoreProvider, null,
        React.createElement(PluginsPage, {
          chrome: 'native', sidebarOpen: true, onToggleSidebar: () => {}, onOpenSettings: () => {},
          hasComposioKey: true, toolsRevision: 0,
        })));`),
  };
  const server = http.createServer(async (req, res) => {
    if (!pages[req.url]) return vite.middlewares(req, res);
    res.setHeader('content-type', 'text/html');
    res.end(await vite.transformIndexHtml(req.url, pages[req.url]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await vite.close(); });

  const capture = process.env.ANKITA_UI_CAPTURE_DIR ? (name, buffer) => {
    fs.mkdirSync(process.env.ANKITA_UI_CAPTURE_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.ANKITA_UI_CAPTURE_DIR, name), buffer);
  } : () => {};
  const base = `http://127.0.0.1:${server.address().port}`;

  // Today: the data call stays pending until we release it.
  let resolveToday;
  const todayData = new Promise(resolve => { resolveToday = () => resolve({
    at: new Date().toISOString(), timeZone: 'UTC', unfinished: [], recent: [], upcoming: [], pending: [], commitments: [],
    briefing: '', externalSources: { status: 'not_checked', notice: 'External apps are not checked.' }, memories: [], routines: [],
  }); });

  const errors = [];
  const page = await browser.newPage({ viewport: VIEWPORTS[2] });
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(WAIT_MS);
  await page.exposeFunction('testInvoke', (action) => {
    if (action === 'assistantToday') return todayData;
    return new Promise(() => {});
  });
  await page.goto(`${base}/skeleton-today`);
  await page.locator('.skeleton').first().waitFor();
  assert.ok(await page.locator('[role="status"][aria-busy="true"]').count() >= 2, 'today and memory sections report a busy status');
  assert.equal(await page.getByText('No personal memories saved yet.', { exact: true }).count(), 0, 'pending data must not read as empty');
  assert.equal(await page.locator('p.today-empty', { hasText: 'Loading your day' }).count(), 0, 'bare loading text is gone');
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    capture(`today-skeleton-${viewport.width}.png`, await page.screenshot({ fullPage: true }));
  }
  resolveToday();
  await page.getByText('No personal memories saved yet.', { exact: true }).waitFor();
  assert.equal(await page.locator('.skeleton').count(), 0, 'skeletons disappear once data lands');
  await page.getByText('No personal memories saved yet.', { exact: true }).waitFor();
  assert.equal(await page.locator('.skeleton').count(), 0, 'skeletons disappear once data lands');

  // Plugins: overview and catalog stay pending; the page must still show shaped rows.
  const plugins = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  plugins.on('pageerror', error => errors.push(error.message));
  await plugins.exposeFunction('testInvoke', () => new Promise(() => {}));
  await plugins.goto(`${base}/skeleton-plugins`);
  await plugins.locator('.skeleton').first().waitFor();
  assert.ok(await plugins.locator('.plugin-grid .skeleton, .sk-computer-card, .sk-plugin-row-main').count() > 0, 'plugin and section rows show placeholders');
  assert.equal(await plugins.getByText('Loading connected apps…', { exact: true }).count(), 0);
  assert.equal(await plugins.getByText('No apps found yet', { exact: true }).count(), 0, 'the catalog must not read as empty while pending');
  assert.equal(await plugins.getByText('Reading the vault…', { exact: true }).count(), 0);
  capture('plugins-skeleton.png', await plugins.screenshot({ fullPage: true }));

  assert.deepEqual(errors, []);
});
