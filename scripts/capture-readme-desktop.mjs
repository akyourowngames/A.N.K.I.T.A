import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { _electron as electron } from 'playwright';

const OUT = path.resolve('docs/images');
const WIDTH = 1440, HEIGHT = 900;
fs.mkdirSync(OUT, { recursive: true });
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-readme-'));
const workspace = path.join(configDir, 'workspace');
fs.mkdirSync(workspace, { recursive: true });
const now = Date.now();
const iso = ms => new Date(ms).toISOString();

// One local OpenAI-compatible provider so the demo UI connects without a real account.
const provider = http.createServer((req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.url?.endsWith('/models')) return send(200, { object: 'list', data: [{ id: 'ankita-demo', object: 'model', created: 0, owned_by: 'readme-fixture' }] });
  if (req.url?.endsWith('/chat/completions')) {
    req.resume();
    return req.on('end', () => send(200, { id: 'fixture', object: 'chat.completion', created: Math.floor(now / 1000), model: 'ankita-demo', choices: [{ index: 0, message: { role: 'assistant', content: 'Demo reply' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } }));
  }
  send(404, { error: 'fixture' });
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const apiBase = `http://127.0.0.1:${provider.address().port}/v1`;

const write = (name, data) => {
  const file = path.join(configDir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
};
write('desktop-settings.json', { version: 1, settings: {
  provider: 'custom', model: 'ankita-demo', customApiBase: apiBase, customApiKey: 'fixture-key-never-used',
  username: 'Krish', timeZone: 'Asia/Kolkata', profileSetupDone: true, appearance: 'graphite',
  permissionMode: 'auto', permissionModeConfirmedAt: now, secretScrubbing: true, secretWarningSeen: true,
} });
write('desktop-teammates.json', { version: 1, teammates: [
  { id: 'chief', name: 'Ankita', color: '#b9a27c', emoji: '✦', persona: 'Coordinate the work. Be clear, decisive, and thoughtful.', projectId: 'desktop-companion', model: null, permissionMode: null, createdAt: iso(now - 86400000 * 12), updatedAt: iso(now), lastMessage: 'Launch week is planned — want me to book the calls?', lastMessageAt: iso(now - 120000) },
  { id: 'research', name: 'Research desk', color: '#8eb8ad', emoji: '◌', persona: '', projectId: null, model: null, permissionMode: null, createdAt: iso(now - 86400000 * 8), updatedAt: iso(now), lastMessage: 'Read three sources on local-first sync.', lastMessageAt: iso(now - 600000) },
  { id: 'development', name: 'Development', color: '#a4c7ff', emoji: '⌘', persona: '', projectId: null, model: null, permissionMode: null, createdAt: iso(now - 86400000 * 5), updatedAt: iso(now), lastMessage: 'The call screen layout is fixed.', lastMessageAt: iso(now - 1800000) },
] });
write('profile.json', { version: 1, facts: [
  { id: 'fact-1', text: 'Krish is building Ankita as a local-first companion.', kind: 'fact', always: true, source: { type: 'user', at: iso(now - 86400000) }, confidence: 0.9 },
  { id: 'fact-2', text: 'Prefer calm, quiet interfaces over flashy animations.', kind: 'preference', always: true, source: { type: 'user', at: iso(now - 86400000) }, confidence: 0.9 },
] });
write('projects.json', { version: 1, active: 'desktop-companion', projects: [{
  id: 'desktop-companion', name: 'Desktop companion', description: 'A calmer workspace for the team.',
  workspacePath: workspace, createdAt: iso(now - 86400000 * 20), updatedAt: iso(now),
  worklog: [], todos: [
    { id: 'todo-1', text: 'Finish the call reason cards', done: true },
    { id: 'todo-2', text: 'Run the weekly release check', done: false },
  ],
}] });
write('sessions/teammate-chief.json', { messages: [
  { role: 'user', content: 'Plan the launch week for Ankita. Keep it calm — three beats, not thirty.' },
  { role: 'assistant', content: 'Here is a calm launch week:\n\n1. **Monday — freeze and verify.** Publish the signed build and confirm the Android install.\n2. **Wednesday — show the phone.** One short post about calls with reason cards.\n3. **Friday — collect and clean up.** Read the replies and pick the next small thing.' },
  { role: 'user', content: 'Good. What should I check first?' },
  { role: 'assistant', content: 'Two things:\n\n- The desktop boots from a fresh profile.\n- The phone rings with a reason card and Answer connects.' },
] });
write('sessions/teammate-research.json', { messages: [
  { role: 'user', content: 'Read a little on local-first sync and tell me what matters for us.' },
  { role: 'assistant', content: 'The useful pattern is: one authority per datum, additive merges, and visible conflicts. Ankita already keeps the desktop as the authority for calls and lets the phone read state over the pinned channel — that is the right shape.' },
] });
write('sessions/teammate-development.json', { messages: [
  { role: 'user', content: 'The call controls were overflowing on a narrow phone. Fixed?' },
  { role: 'assistant', content: 'Fixed. The live call now uses the full screen, the control row wraps, and End call is a full-width pill. Verified at 320, 360 and 390 px.' },
] });

const vite = await createServer({ configFile: path.resolve('desktop/vite.config.ts'), server: { port: 5271, strictPort: true }, logLevel: 'error' });
await vite.listen();
const app = await electron.launch({ args: ['.'], env: { ...process.env, ANKITA_DESKTOP_DEV_URL: 'http://127.0.0.1:5271', CONFIG_DIR: configDir } });
const page = await app.firstWindow();
await app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows().find(item => !item.isAlwaysOnTop()) ?? BrowserWindow.getAllWindows()[0];
  win?.setSize(1440, 1040);
});
const shot = async name => { await page.waitForTimeout(700); await page.screenshot({ path: path.join(OUT, name) }); console.log('SHOT', name); };
const clickLabel = async (label, contains = false) => {
  await page.evaluate(([text, partial]) => {
    const buttons = [...document.querySelectorAll('button')];
    const hit = buttons.find(node => partial ? (node.textContent || '').includes(text) : (node.textContent || '').trim() === text)
      || [...document.querySelectorAll('[role="button"], a')].find(node => (node.textContent || '').includes(text));
    hit?.click();
  }, [label, contains]);
  await page.waitForTimeout(900);
};
try {
  await page.getByRole('button', { name: 'Today', exact: true }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(2500);
  await clickLabel('Today');
  await page.getByText('What needs your attention?', { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {});
  await shot('desktop-today.png');

  await clickLabel('Chat');
  await page.getByText('Launch week is planned', { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {});
  await clickLabel('Ankita');
  await page.getByText('Here is a calm launch week', { exact: false }).first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.mouse.move(WIDTH / 2, HEIGHT / 2);
  await page.mouse.wheel(0, -4000);
  await shot('desktop-chat.png');

  await clickLabel('Projects');
  await page.getByText('Desktop companion', { exact: false }).first().waitFor({ timeout: 8000 }).catch(() => {});
  await shot('desktop-projects.png');

  await clickLabel('Settings');
  await page.waitForTimeout(1200);
  await shot('desktop-settings.png');
} catch (error) {
  await page.screenshot({ path: '/tmp/desktop-capture-failure.png' }).catch(() => {});
  console.error('CAPTURE_FAILED', error.message.slice(0, 300));
  console.error('TEXT', (await page.locator('body').innerText().catch(() => '')).slice(0, 500));
  process.exitCode = 1;
} finally {
  await app.close().catch(() => {});
  await vite.close();
  provider.close();
  fs.rmSync(configDir, { recursive: true, force: true });
}
