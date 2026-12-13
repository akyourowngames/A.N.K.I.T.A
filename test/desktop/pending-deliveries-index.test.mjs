import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalRegistry } from '../../desktop/electron/approvals.mjs';
import { DesktopScheduler } from '../../desktop/electron/scheduler.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-receipt-index-'));
  t.after(() => { assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(os.tmpdir())); fs.rmSync(dir, { recursive: true, force: true }); });
  const owners = [{ id: 'owner', name: 'Owner', persona: '', updatedAt: '2026-10-01T08:00:00.000Z' }];
  const engine = { config: { tools: true, timeZone: 'UTC' }, secretHistory: { clean: value => value }, client: {},
    emit: () => {}, turns: new Map(), teammates: { list: () => owners, find: id => owners.find(item => item.id === id) || null },
    approvals: new ApprovalRegistry(() => {}), projectsFile: path.join(dir, 'projects.json'),
    browserManager: { createScope: () => ({ view: async () => ({ tabs: [], screenshot: null }), cancel() {} }), closeScope: async () => {} },
    runPrompt: async () => '', deliverRoutine: async () => false };
  const scheduler = new DesktopScheduler({ engine, file: path.join(dir, 'state.json'), sessionsDir: dir });
  return { dir, scheduler, engine };
}

function writeReceipt(scheduler, key, data) {
  fs.mkdirSync(scheduler.directory, { recursive: true });
  fs.writeFileSync(path.join(scheduler.directory, `${key}.json`), JSON.stringify(data));
}

/** The pre-change per-call scan, kept here as the reference result. */
function legacyPending(directory, threadId = null) {
  if (!fs.existsSync(directory)) return [];
  const out = [];
  for (const name of fs.readdirSync(directory).filter(file => file.endsWith('.json'))) {
    try {
      const receipt = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      if (!receipt.delivered && receipt.runId && (!threadId || receipt.threadId === threadId)) {
        out.push({ runId: receipt.runId, routineId: receipt.routineId, name: receipt.name, status: receipt.status, at: receipt.at, text: receipt.text });
      }
    } catch { /* A half-written receipt is not a delivery. */ }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

const receipt = (runId, patch = {}) => ({ runId, routineId: 'read', name: `Job ${runId}`, threadId: 'owner', status: 'ok',
  text: `Result ${runId}`, at: `2026-10-01T08:0${runId.slice(-1)}:00.000Z`, delivered: false, ...patch });

test('the receipt index answers exactly like the old scan and scans once per unchanged directory', t => {
  const { scheduler } = fixture(t);
  writeReceipt(scheduler, 'read-run-1', receipt('run-1'));
  writeReceipt(scheduler, 'read-run-2', receipt('run-2', { delivered: true }));
  writeReceipt(scheduler, 'read-run-3', receipt('run-3', { threadId: 'other' }));
  writeReceipt(scheduler, 'read-run-4', receipt('', {})); // No runId: never a pending delivery.
  fs.writeFileSync(path.join(scheduler.directory, 'half-written.json'), '{ "runId": "x"');

  for (const threadId of [null, 'owner', 'other']) assert.deepEqual(scheduler.pendingDeliveries(threadId), legacyPending(scheduler.directory, threadId), String(threadId));
  assert.equal(scheduler.receiptIndexStats().scans, 1, 'three calls share one directory scan');
  assert.equal(scheduler.receiptIndexStats().receipts, 4, 'unreadable receipts are skipped, not cached as deliveries');

  writeReceipt(scheduler, 'read-run-5', receipt('run-5'));
  // Same clock tick can keep the directory mtime; move it the way a real
  // receipt written a moment later would move it.
  fs.utimesSync(scheduler.directory, new Date(), new Date(Date.now() + 1_000));
  assert.deepEqual(scheduler.pendingDeliveries('owner'), legacyPending(scheduler.directory, 'owner'));
  assert.equal(scheduler.pendingDeliveries('owner').some(item => item.runId === 'run-5'), true);
  assert.equal(scheduler.receiptIndexStats().scans, 2, 'a new receipt rebuilds the index once');
});

test('retryDeliveries uses the same scan and stops retrying a delivered receipt', async t => {
  const { scheduler, engine } = fixture(t);
  const delivered = [];
  engine.deliverRoutine = async value => { delivered.push(value.runId); return true; };
  writeReceipt(scheduler, 'read-run-1', receipt('run-1'));
  writeReceipt(scheduler, 'read-run-2', receipt('run-2', { delivered: true }));
  scheduler.pendingDeliveries('owner'); // Builds the index the retry loop reuses.
  assert.equal(scheduler.receiptIndexStats().scans, 1);
  await scheduler.retryDeliveries();
  assert.deepEqual(delivered, ['run-1']);
  assert.deepEqual(scheduler.pendingDeliveries('owner'), [], 'the receipt this process delivered is no longer pending');
  await scheduler.retryDeliveries();
  assert.deepEqual(delivered, ['run-1'], 'a delivered receipt is never retried');
});
