import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../desktop/renderer/', import.meta.url));
const ROUTE = '/skills-error-ui'; // Local component preview with fixture IPC, no installed profile is read.
const TIMEOUT_MS = 10000; // Milliseconds: allow Vite and React startup.

test('settings show which installed skill failed and why', async t => {
  const vite = await createServer({ configFile: false, root: ROOT, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  const server = http.createServer(async (req, res) => {
    if (req.url !== ROUTE) return vite.middlewares(req, res);
    res.setHeader('content-type', 'text/html');
    res.end(await vite.transformIndexHtml(ROUTE, `<!doctype html><html data-theme="graphite"><body class="desktop-workbench"><div id="root"></div><script type="module">
      import React from 'react'; import { createRoot } from 'react-dom/client';
      import { SkillsSection } from '/src/components/SkillsSection.tsx';
      import '/src/styles.css'; import '/src/workbench.css';
      window.ankita = { invoke: async action => action === 'listSkills'
        ? [{ name: 'commit-review', description: 'Review changes carefully.', suggestedTools: 'git', body: '# Review', enabled: true }]
        : action === 'listSkillErrors' ? [{ name: 'bad-skill', error: 'invalid or mismatched name' }] : '' };
      createRoot(document.getElementById('root')).render(React.createElement(SkillsSection));
    </script></body></html>`));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await vite.close(); });
  const page = await browser.newPage(); page.setDefaultTimeout(TIMEOUT_MS);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${ROUTE}`);
  const alert = page.getByRole('alert').filter({ hasText: '1 skill could not load.' });
  await alert.waitFor();
  assert.match(await alert.textContent(), /bad-skill: invalid or mismatched name/);
  assert.equal(await page.getByText('commit-review', { exact: true }).count(), 1, 'valid skills remain available');
  assert.deepEqual(errors, []);
});
