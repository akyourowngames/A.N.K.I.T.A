import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';

const JOBS_FILE_TARGET_BYTES = 1_480_000; // The measured production receipts file; the cache must make it free to reread.

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-thread-cache-'));
  t.after(() => { assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(os.tmpdir())); fs.rmSync(dir, { recursive: true, force: true }); });
  const engine = new DesktopEngine({ teammateFile: path.join(dir, 'teammates.json'), sessionsDir: dir, config: {}, mcp: {} });
  engine.teammates.load();
  return { dir, engine };
}

function writeSession(engine, messages, todos = []) {
  fs.writeFileSync(engine.sessionFile('chief'), JSON.stringify({ messages, todos }));
}

test('a second loadThread reuses the parsed transcript and the 1.5 MB receipt file', t => {
  const { engine } = fixture(t);
  writeSession(engine, [
    { role: 'system', content: 'You are the Chief teammate.' },
    { role: 'user', content: 'Check the followers.' },
    { role: 'assistant', content: 'I checked: 71 followers.' },
  ]);
  const filler = 'x'.repeat(2_400); // A realistic receipt body; 700 of these reach the measured 1.48 MB file.
  const receipts = Array.from({ length: 700 }, (_, index) => ({
    runId: `run-${index}`, routineId: 'followers', name: 'Follower check', threadId: 'chief', status: 'ok', proof: null,
    text: `${filler}${index}`, at: new Date(Date.UTC(2026, 9, 1, 8, index % 60)).toISOString(),
    messageContent: index === 0 ? 'I checked: 71 followers.' : `Report ${index}`, messageOccurrence: 1,
  }));
  const file = engine.routineReceiptFile('chief');
  fs.writeFileSync(file, JSON.stringify(receipts));
  assert.ok(fs.statSync(file).size >= JOBS_FILE_TARGET_BYTES, 'the fixture is the measured size');

  const first = engine.loadThread('chief');
  const afterFirst = engine.fileCache.stats();
  assert.ok(afterFirst.parses >= 2, 'the first load parses the session and the receipt file');
  assert.equal(first.find(message => message.content === 'I checked: 71 followers.').job.runId, 'run-0');

  const second = engine.loadThread('chief');
  assert.equal(engine.fileCache.stats().parses, afterFirst.parses, 'a second load parses nothing');
  assert.ok(engine.fileCache.stats().hits >= afterFirst.hits + 2, 'both files are served from the cache');
  assert.deepEqual(second, first);
});

test('a live agent bypasses the saved transcript without reading it', t => {
  const { engine } = fixture(t);
  writeSession(engine, [{ role: 'user', content: 'old saved prompt' }]);
  engine.loadThread('chief'); // Warm the cache so a regression would be a stale saved read, not a parse.
  engine.agents.set('chief', { messages: [{ role: 'user', content: 'live prompt' }], state: { todos: [] } });
  const before = engine.fileCache.stats().parses;
  const transcript = engine.loadThread('chief');
  assert.ok(transcript.some(message => message.content === 'live prompt'));
  assert.ok(!transcript.some(message => message.content === 'old saved prompt'));
  assert.equal(engine.fileCache.stats().parses, before, 'the live thread is served from memory');
});

test('a rewritten session and receipt file are read again', t => {
  const { engine } = fixture(t);
  writeSession(engine, [{ role: 'user', content: 'first prompt' }]);
  fs.writeFileSync(engine.routineReceiptFile('chief'), JSON.stringify([]));
  engine.loadThread('chief');
  const before = engine.fileCache.stats().parses;

  writeSession(engine, [{ role: 'user', content: 'rewritten prompt' }]);
  // Windows can keep the same mtime for two writes in one clock tick; moving it
  // explicitly is the condition the signature guard promises to honour.
  fs.utimesSync(engine.sessionFile('chief'), new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
  const transcript = engine.loadThread('chief');
  assert.ok(transcript.some(message => message.content === 'rewritten prompt'));
  assert.ok(engine.fileCache.stats().parses > before, 'a changed signature re-reads the file');
});

test('clearing a thread makes the next load read the empty state, not the cache', t => {
  const { engine } = fixture(t);
  writeSession(engine, [{ role: 'user', content: 'to be cleared' }]);
  engine.loadThread('chief');
  engine.clearThread('chief');
  assert.deepEqual(engine.loadThread('chief'), []);
});
