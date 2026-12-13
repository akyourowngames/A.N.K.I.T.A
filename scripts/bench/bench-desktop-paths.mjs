#!/usr/bin/env node
/**
 * Desktop hot-path benchmark: legacy per-call scans vs the Phase 3 caches.
 *
 * Fixtures mirror what the measured profile contained: 156 assistant task
 * folders, 63 job receipts, a ~1.48 MB per-thread receipt file and a saved
 * session. Every path is timed twice:
 *
 *   legacy  the inline readdirSync + JSON.parse work the old code did per call
 *   cached  the real store/engine/scheduler classes after this change
 *
 * Prints one JSON document with median milliseconds and the cache counters that
 * prove the work moved out of the hot path. Writes only inside os.tmpdir().
 *
 * Usage: node scripts/bench/bench-desktop-paths.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { AssistantTaskStore, ASSISTANT_TASK_FILE } from '../../src/assistant/tasks.mjs';
import { RoutineStore } from '../../src/automation/routines.mjs';
import { JOB_BROWSER_DIRECTORY } from '../../src/automation/job-policy.mjs';
import { ApprovalRegistry } from '../../desktop/electron/approvals.mjs';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';
import { DesktopPlugins } from '../../desktop/electron/plugins.mjs';
import { DesktopScheduler } from '../../desktop/electron/scheduler.mjs';
import { TeammateStore } from '../../desktop/electron/teammates.mjs';

// Fixture sizes measured on the reported machine profile.
const TASK_COUNT = 156;
const RECEIPT_COUNT = 63;
const THREAD_RECEIPT_COUNT = 700; // Receipt bodies in the ~1.48 MB per-thread file.
const THREAD_RECEIPT_TEXT_BYTES = 1_960; // Pads the fixture to the measured ~1.48 MB receipt file.
const SESSION_MESSAGE_COUNT = 400;
const SESSION_TEXT_BYTES = 1_500;
const ROUTINE_COUNT = 6;
const ITERATIONS = 7;
const THREAD_LOADS_PER_SAMPLE = 10;

const median = samples => {
  const ordered = [...samples].sort((a, b) => a - b);
  return ordered[Math.floor(ordered.length / 2)];
};
const time = fn => {
  const started = performance.now();
  const value = fn();
  return { value, ms: performance.now() - started };
};
const timeAsync = async fn => {
  const started = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - started };
};
async function measure(fn, iterations = ITERATIONS) {
  const samples = [];
  let value;
  for (let i = 0; i < iterations; i++) { const result = await fn(); samples.push(result.ms); value = result.value; }
  return { medianMs: Number(median(samples).toFixed(3)), value };
}

/** The receipt scan the scheduler performed on every call before the index. */
function legacyPending(directory, threadId = null) {
  if (!fs.existsSync(directory)) return [];
  const out = [];
  for (const name of fs.readdirSync(directory).filter(file => file.endsWith('.json'))) {
    try {
      const receipt = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      if (!receipt.delivered && receipt.runId && (!threadId || receipt.threadId === threadId)) out.push(receipt);
    } catch { /* A half-written receipt is not a delivery. */ }
  }
  return out;
}

function buildFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-bench-paths-'));
  const teammateFile = path.join(dir, 'teammates.json');
  const projectsFile = path.join(dir, 'projects.json');
  const stateFile = path.join(dir, 'state.json');
  const tasksDirectory = path.join(dir, 'assistant-tasks');
  const jobsDirectory = path.join(dir, JOB_BROWSER_DIRECTORY);
  fs.mkdirSync(tasksDirectory, { recursive: true });
  fs.mkdirSync(jobsDirectory, { recursive: true });
  const now = Date.now();

  const owners = ['chief', 'boss', 'nobody']; // "nobody" is filtered out of Today.
  fs.writeFileSync(teammateFile, JSON.stringify({ version: 1, teammates: owners.map(id => ({ id, name: id, color: '#8eb8ad', emoji: '✦', persona: '', projectId: null, model: null, permissionMode: null,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), lastMessage: '', lastMessageAt: null })) }));

  fs.writeFileSync(projectsFile, JSON.stringify({ version: 1, active: null, projects: [
    { id: 'project-one', name: 'One', summary: '', path: dir, repo: '', client: '', conventions: [], status: 'active', archived: false, decisions: [], notes: [], worklog: [], lastWorkAt: null, lastUsedAt: null,
      todos: [{ id: 't1', at: new Date(now).toISOString(), text: 'Finish the report', done: false }] },
    { id: 'project-two', name: 'Two', summary: '', path: dir, repo: '', client: '', conventions: [], status: 'active', archived: true, decisions: [], notes: [], worklog: [], lastWorkAt: null, lastUsedAt: null, todos: [] },
  ] }));

  for (let i = 0; i < TASK_COUNT; i++) {
    const id = randomUUID();
    const record = { version: 1, id, ownerId: owners[i % 2], goal: `Bench request ${i}`, projectId: null, workspacePath: null, surface: 'chat', provider: null,
      context: null, sourceTaskId: null, routineId: null, status: i % 3 === 0 ? 'completed' : 'failed', attempt: 1,
      startedAt: now - i * 1_000, updatedAt: now - i * 1_000, endedAt: now - i * 1_000, runtimeId: 'bench', processId: 1,
      steps: [], checklist: [], reply: `Saved report ${i}`, error: null, resultSeenAt: i % 3 === 0 ? null : now };
    fs.mkdirSync(path.join(tasksDirectory, id));
    fs.writeFileSync(path.join(tasksDirectory, id, ASSISTANT_TASK_FILE), JSON.stringify(record));
  }

  for (let i = 0; i < RECEIPT_COUNT; i++) {
    const routineId = `routine-${i % ROUTINE_COUNT}`, runId = `run-${i}`;
    const receipt = { runId, routineId, name: `Job ${i}`, threadId: i % 2 ? 'chief' : 'boss', status: 'ok', text: `Result ${i}`,
      proof: null, at: new Date(now - i * 60_000).toISOString(), delivered: i % 3 === 0 };
    fs.writeFileSync(path.join(jobsDirectory, `${routineId}-${runId}.json`), JSON.stringify(receipt));
  }

  const threadReceipts = Array.from({ length: THREAD_RECEIPT_COUNT }, (_, index) => ({
    runId: `thread-run-${index}`, routineId: 'routine-0', name: 'Follower check', threadId: 'chief', status: 'ok', proof: null,
    text: `${'x'.repeat(THREAD_RECEIPT_TEXT_BYTES)}${index}`, at: new Date(now - index * 60_000).toISOString(),
    messageContent: `Report ${index}`, messageOccurrence: 1,
  }));
  const threadReceiptFile = path.join(dir, 'teammate-chief-jobs.json');
  fs.writeFileSync(threadReceiptFile, JSON.stringify(threadReceipts));

  const messages = [];
  for (let i = 0; i < SESSION_MESSAGE_COUNT; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `${'y'.repeat(SESSION_TEXT_BYTES)} ${i}` });
  const sessionFile = path.join(dir, 'teammate-chief.json');
  fs.writeFileSync(sessionFile, JSON.stringify({ model: 'bench', messages, todos: [] }));

  const routines = new RoutineStore(stateFile).load();
  for (let i = 0; i < ROUTINE_COUNT; i++) routines.addRoutine({ name: `Routine ${i}`, cron: '0 8 * * *', prompt: 'Read the page', threadId: i % 2 ? 'chief' : 'boss', enabled: true });

  return { dir, teammateFile, projectsFile, stateFile, tasksDirectory, jobsDirectory, threadReceiptFile, sessionFile };
}

async function buildPlugins(dir, counters) {
  const storeFile = path.join(dir, 'composio.json');
  const { ComposioStore } = await import('../../src/integrations/composio-store.mjs');
  new ComposioStore(storeFile).update({ userId: 'ankita_bench', sessionId: 'bench-session' });
  const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    if (address.includes('/connected_accounts?')) { counters.overview++; return json({ items: [] }); }
    if (address.includes('/toolkits?') && !address.includes('/tool_router/')) { counters.catalog++; return json({ items: [{ slug: 'gmail', name: 'Gmail', description: 'Read your inbox' }] }); }
    if (address.includes('/auth_configs?')) return json({ items: [] });
    if (address.includes('/tool_router/session/bench-session/toolkits?')) return json({ items: [] });
    if (address.includes('/tool_router/session/bench-session')) return json({ session_id: 'bench-session', mcp: { url: 'https://app.composio.dev/tool_router/v3/bench-session/mcp' }, config: { user_id: 'ankita_bench', multi_account: { enable: true }, auth_configs: {} } });
    if (init.method === 'DELETE') return json({});
    throw new Error(`Unexpected request: ${address}`);
  };
  const create = () => new DesktopPlugins({ getConfig: () => ({ composioApiKey: 'ak_bench' }), storeFile, fetchImpl, isLive: () => true });
  return { cached: create(), create };
}

async function main() {
  const f = buildFixtures();
  try {
    const teammates = new TeammateStore(f.teammateFile).load();
    const taskStore = new AssistantTaskStore({ directory: f.tasksDirectory });
    const engine = new DesktopEngine({ teammateFile: f.teammateFile, settingsFile: path.join(f.dir, 'settings.json'), channelsFile: path.join(f.dir, 'channels.json'),
      sessionsDir: f.dir, projectsFile: f.projectsFile, composioFile: path.join(f.dir, 'composio-engine.json'), browserFile: path.join(f.dir, 'browser.json'),
      credentialFile: path.join(f.dir, 'credentials.json'), envPath: path.join(f.dir, 'config.env'), scheduleFile: f.stateFile, config: {}, mcp: {} });
    engine.teammates.load();
    const stubEngine = { config: { tools: true, timeZone: 'UTC' }, secretHistory: { clean: value => value }, client: null, emit: () => {}, turns: new Map(),
      teammates, approvals: new ApprovalRegistry(() => {}), projectsFile: f.projectsFile, runPrompt: async () => '',
      browserManager: { createScope: () => ({ view: async () => ({ tabs: [], screenshot: null }), cancel() {} }), closeScope: async () => {} },
      deliverRoutine: async () => false };
    const scheduler = new DesktopScheduler({ engine: stubEngine, file: f.stateFile, sessionsDir: f.dir });
    const owners = new Set(teammates.list().map(item => item.id));
    const pluginCounters = { overview: 0, catalog: 0 };
    const { cached: cachedPlugins, create: createPlugins } = await buildPlugins(f.dir, pluginCounters);

    const legacyToday = () => {
      const parsedOwners = new Set(JSON.parse(fs.readFileSync(f.teammateFile, 'utf8')).teammates.map(item => item.id));
      const tasks = fs.readdirSync(f.tasksDirectory, { withFileTypes: true }).filter(entry => entry.isDirectory())
        .map(entry => JSON.parse(fs.readFileSync(path.join(f.tasksDirectory, entry.name, ASSISTANT_TASK_FILE), 'utf8')))
        .filter(task => parsedOwners.has(task.ownerId));
      const projects = JSON.parse(fs.readFileSync(f.projectsFile, 'utf8')).projects.filter(project => !project.archived);
      const jobs = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).routines;
      const pending = jobs.flatMap(job => legacyPending(f.jobsDirectory, job.threadId));
      return tasks.length + projects.length + pending.length;
    };
    const cachedToday = () => {
      const tasks = taskStore.list().filter(task => owners.has(task.ownerId));
      const commitments = engine.projectsView().projects.filter(project => !project.archived);
      const jobs = scheduler.list();
      const pending = jobs.flatMap(job => scheduler.pendingDeliveries(job.threadId));
      return tasks.length + commitments.length + pending.length;
    };
    const legacyLoadThread = () => { let total = 0; for (let i = 0; i < THREAD_LOADS_PER_SAMPLE; i++) {
      total += JSON.parse(fs.readFileSync(f.sessionFile, 'utf8')).messages.length;
      total += JSON.parse(fs.readFileSync(f.threadReceiptFile, 'utf8')).length;
    } return total; };
    const cachedLoadThread = () => { let total = 0; for (let i = 0; i < THREAD_LOADS_PER_SAMPLE; i++) total += engine.loadThread('chief').length; return total; };
    const legacyTeammates = () => JSON.parse(fs.readFileSync(f.teammateFile, 'utf8')).teammates.length;
    const cachedTeammates = () => teammates.load().list().length;

    legacyToday(); taskStore.list(); engine.projectsView(); scheduler.pendingDeliveries('chief'); // Warm the caches once.
    const results = [];
    for (const [name, legacy, cached] of [
      ['assistantToday', () => time(legacyToday), () => time(cachedToday)],
      ['loadThread x10', () => time(legacyLoadThread), () => time(cachedLoadThread)],
      ['pendingDeliveries', () => time(() => legacyPending(f.jobsDirectory, 'chief').length), () => time(() => scheduler.pendingDeliveries('chief').length)],
      ['listTeammates', () => time(legacyTeammates), () => time(cachedTeammates)],
    ]) {
      const legacyResult = await measure(legacy), cachedResult = await measure(cached);
      results.push({ name, legacyMs: legacyResult.medianMs, cachedMs: cachedResult.medianMs,
        speedup: Number((legacyResult.medianMs / Math.max(cachedResult.medianMs, 0.0001)).toFixed(1)) });
    }

    // Plugins: the legacy path builds a fresh, cacheless instance per call.
    await cachedPlugins.overview(); // Warm the shared instance.
    const legacyOverview = () => timeAsync(async () => (await createPlugins().overview()).services);
    const cachedOverview = () => timeAsync(() => cachedPlugins.overview());
    const legacyFetchesBefore = pluginCounters.overview;
    const legacyPlugin = await measure(legacyOverview);
    const legacyFetches = pluginCounters.overview - legacyFetchesBefore;
    const cachedFetchesBefore = pluginCounters.overview;
    const cachedPlugin = await measure(cachedOverview);
    const cachedFetches = pluginCounters.overview - cachedFetchesBefore;
    results.push({ name: 'pluginsOverview', legacyMs: legacyPlugin.medianMs, cachedMs: cachedPlugin.medianMs,
      speedup: Number((legacyPlugin.medianMs / Math.max(cachedPlugin.medianMs, 0.0001)).toFixed(1)) });

    const output = {
      fixtures: { tasks: TASK_COUNT, receipts: RECEIPT_COUNT, threadReceiptFileBytes: fs.statSync(f.threadReceiptFile).size,
        sessionBytes: fs.statSync(f.sessionFile).size, routines: ROUTINE_COUNT, iterations: ITERATIONS },
      results,
      counters: {
        loadThread: engine.fileCache.stats(),
        pendingDeliveries: scheduler.receiptIndexStats(),
        pluginsOverviewFetches: { legacy: legacyFetches, cached: cachedFetches },
      },
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = results.some(row => !Number.isFinite(row.legacyMs) || !Number.isFinite(row.cachedMs)) ? 1 : 0;
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
