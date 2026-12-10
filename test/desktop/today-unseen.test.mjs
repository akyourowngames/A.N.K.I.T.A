import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { DesktopAssistant } = await import('../../desktop/electron/assistant.mjs');

test('a finished result stays in Today past midnight until its owner opens it', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'today-unseen-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const engine = {
    desktopSettings: { file: path.join(directory, 'desktop-settings.json') },
    teammates: { file: path.join(directory, 'teammates.json') },
    secretHistory: { clean: value => value },
    config: { timeZone: 'UTC' },
    listTeammates: () => [{ id: 'one' }],
    schedule: () => ({ list: () => [], pendingDeliveries: () => [] }),
    emit: () => {},
  };
  const at = Date.parse('2026-12-10T12:00:00Z');
  const assistant = new DesktopAssistant(engine, { now: () => at });
  const task = assistant.tasks.create({ ownerId: 'one', goal: 'Finished yesterday.' });
  assistant.tasks.start(task.id);
  assistant.tasks.finish(task.id, { status: 'completed', reply: 'The note is saved.' });
  // Age the completion to yesterday without touching the ownership fields.
  const file = path.join(directory, 'assistant-tasks', task.id, 'task.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.updatedAt = Date.parse('2026-12-09T10:00:00Z');
  fs.writeFileSync(file, JSON.stringify(saved));

  assert.ok(assistant.today().recent.some(item => item.id === task.id), 'an unseen result is still waiting for an owner');
  assert.match(assistant.today().briefing, /1 finished results waiting for you/);
  assistant.acknowledge({ taskId: task.id });
  assert.ok(!assistant.today().recent.some(item => item.id === task.id), 'opening the result clears it from Today');
  assert.doesNotMatch(assistant.today().briefing, /waiting for you/);
});
