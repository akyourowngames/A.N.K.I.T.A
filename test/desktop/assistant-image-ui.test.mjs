import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../desktop/renderer/', import.meta.url));
const ROUTE = '/assistant-image-ui'; // Local component preview; no external image host is required.
const TIMEOUT_MS = 10000; // Milliseconds: a refused local image fails immediately; allow Vite and React startup.

test('a failed reply image becomes a readable fallback while a valid image still renders', async t => {
  const vite = await createServer({ configFile: false, root: ROOT, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  const server = http.createServer(async (req, res) => {
    if (req.url !== ROUTE) return vite.middlewares(req, res);
    res.setHeader('content-type', 'text/html');
    res.end(await vite.transformIndexHtml(ROUTE, `<!doctype html><html data-theme="graphite"><body class="desktop-workbench"><div id="root"></div><script type="module">
      import React from 'react'; import { createRoot } from 'react-dom/client';
      import { Message } from '/src/components/Message.tsx';
      import '/src/styles.css'; import '/src/workbench.css';
      window.ankita = { invoke: async () => ({ dataUrl: '' }), openExternal: async () => {} };
      const teammate = { id: 'chief', name: 'Chief', color: '#b9a27c', emoji: '*', persona: '', projectId: null, model: null, createdAt: '', updatedAt: '', lastMessage: '', lastMessageAt: null };
      const root = createRoot(document.getElementById('root'));
      window.show = content => root.render(React.createElement(Message, { message: { id: 'answer', role: 'assistant', content }, teammate, threadId: 'image-thread', streaming: false }));
      window.show('Caption.\\n\\n![Broken photo](http://127.0.0.1:1/missing.png)');
    </script></body></html>`));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await vite.close(); });
  const page = await browser.newPage(); page.setDefaultTimeout(TIMEOUT_MS);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${ROUTE}`);

  await page.getByText('Image could not be loaded: Broken photo.').waitFor();
  await page.getByRole('link', { name: 'Open image' }).waitFor();
  assert.equal(await page.locator('.assistant-content img').count(), 0, 'a broken image is replaced, not left as a broken icon');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4q0AAAAASUVORK5CYII=';
  await page.evaluate(content => window.show(content), `Caption.\n\n![Valid photo](${pixel})`);
  await page.locator('.assistant-content img').waitFor();
  assert.equal(await page.locator('.assistant-content img').count(), 1, 'a valid Markdown image still renders');
  assert.deepEqual(errors, []);
});
