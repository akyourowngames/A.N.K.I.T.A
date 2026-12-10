import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-personal-'));
process.env.CONFIG_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { ProfileStore, FACT_PROMPT_CAP } = await import('../../src/memory/profile.mjs');
const remember = await import('../../tools/personal/remember.mjs');
const recall = await import('../../tools/personal/recall.mjs');
const { Agent, buildSystemPrompt } = await import('../../src/core/agent.mjs');
const { ProjectStore } = await import('../../src/memory/projects.mjs');
const { PROFILE_FILE, PROJECTS_FILE, MEMORY_INDEX_FILE } = await import('../../src/core/config.mjs');
const { personalMemoryContext } = await import('../../src/memory/memory-context.mjs');

test('personal facts survive reload, update by stable id, deduplicate and forget', () => {
  const s = new ProfileStore(path.join(dir, 'isolated.json')).load();
  const a = s.add({ text: 'Use PowerShell', kind: 'style', always: true });
  assert.equal(s.add({ text: 'Use PowerShell' }).id, a.id);
  assert.equal(new ProfileStore(s.file).load().facts.length, 1);
  s.update(a.id, { text: 'Use fish', always: false });
  assert.equal(new ProfileStore(s.file).load().facts[0].text, 'Use fish');
  assert.equal(s.promptBlock(), '');
  assert.equal(s.forget(a.id).id, a.id);
  assert.equal(new ProfileStore(s.file).load().facts.length, 0);
});

test('prompt uses only explicit pins and bounds both lines and characters without truncating storage', () => {
  const s = new ProfileStore(path.join(dir, 'pins.json')).load();
  s.add({ text: 'secret unpinned fact' });
  for (let i = 0; i < 20; i++) s.add({ text: `${i}: ` + 'x\n'.repeat(500), always: true });
  const block = s.promptBlock();
  assert.equal(block.split('\n').length, 13);
  assert.ok(block.length < 2100);
  assert.doesNotMatch(block, /secret unpinned/);
  assert.ok(s.facts[1].text.length > 900);
  assert.match(buildSystemPrompt({}, '.', null, [], block), /Personal memory/);
});

test('conflicted pins are annotated after the fact cap and clean or unpinned facts stay quiet', () => {
  const s = new ProfileStore(path.join(dir, 'conflicted-pins.json')).load();
  const long = s.add({ text: 'Pinned fact ' + 'x'.repeat(FACT_PROMPT_CAP + 30), always: true });
  const clean = s.add({ text: 'A clean pinned preference', always: true });
  const counterpart = s.add({ text: 'An unpinned conflicting preference' });
  s.flagConflict(long.id, counterpart.id);
  let block = s.promptBlock();
  const longLine = block.split('\n').find(line => line.includes('Pinned fact'));
  assert.ok(longLine.includes('x'.repeat(FACT_PROMPT_CAP - 'Pinned fact '.length)), 'fact text keeps its existing cap');
  assert.match(longLine, /conflicts with another saved fact; ask the user which is current/);
  const cleanLine = block.split('\n').find(line => line.includes('A clean pinned preference'));
  assert.ok(cleanLine);
  assert.doesNotMatch(cleanLine, /conflicts with another saved fact/);
  s.clearConflict(long.id, counterpart.id);
  assert.doesNotMatch(s.promptBlock(), /conflicts with another saved fact/);
  s.flagConflict(long.id, counterpart.id);
  s.update(long.id, { always: false });
  assert.doesNotMatch(s.promptBlock(), /Pinned fact/);
});

test('tool list/update/forget roundtrip and prompt refresh do not call a model', async () => {
  const out = await remember.run({ action: 'add', text: 'Avoid em dashes', kind: 'style', always: true });
  assert.match(out, /Avoid em dashes/);
  const id = new ProfileStore(PROFILE_FILE).load().facts[0].id;
  const agent = new Agent({ client: {}, config: { tools: true } });
  assert.match(agent.messages[0].content, /Avoid em dashes/);
  await remember.run({ action: 'update', id, text: 'Prefer concise replies' });
  agent.refreshPrompt();
  assert.match(agent.messages[0].content, /Prefer concise replies/);
  assert.match(await remember.run({ action: 'list' }), /Prefer concise replies/);
  await remember.run({ action: 'forget', id });
  agent.refreshPrompt();
  assert.doesNotMatch(agent.messages[0].content, /Prefer concise replies/);
});

test('recall searches personal facts, project notes/decisions/todos and session summaries', async () => {
  await remember.run({ action: 'add', text: 'I enjoy lunar photography' });
  const s = new ProjectStore(PROJECTS_FILE).load();
  const p = s.add({ name: 'Observatory' });
  s.addNote(p.id, 'lunar lens arrives Friday');
  s.addDecision(p.id, 'lunar images use RAW');
  s.addTodo(p.id, 'calibrate lunar camera');
  fs.writeFileSync(MEMORY_INDEX_FILE, JSON.stringify({ entries: [{ id: 'session-one', summary: 'Discussed lunar equipment', at: '2026-09-20', projectId: p.id }] }));
  const result = JSON.parse(await recall.run({ query: 'lunar' }));
  assert.equal(result.total, 5);
  assert.deepEqual(new Set(result.results.map(r => r.type)), new Set(['personal', 'note', 'decision', 'todo', 'summary']));
  assert.equal(JSON.parse(await recall.run({ query: 'lunar', project: p.id })).total, 4);
  assert.equal(JSON.parse(await recall.run({ query: 'lunar', limit: 2 })).results.length, 2);
});

test('fresh agents can read and write memory in their first request without discovery', () => {
  const agent = new Agent({ client: {}, config: { tools: true } });
  const names = agent.currentSpecs().map(s => s.function.name);
  assert.ok(names.includes('remember'));
  assert.ok(names.includes('recall'));
  assert.equal(new Set(names).size, names.length);
});

test('a wording mismatch returns bounded candidates for the model instead of pretending nothing is remembered', async () => {
  const profileFile = path.join(dir, 'vocabulary.json');
  const s = new ProfileStore(profileFile).load();
  s.add({ text: 'Enjoys pottery', kind: 'preference' });
  s.add({ text: 'Loves hand-pulled noodles', kind: 'preference' });
  const result = JSON.parse(await recall.run({ query: 'dining favorites', project: 'personal', limit: 1 }, { profileFile }));
  assert.equal(result.matched, 0);
  assert.equal(result.mode, 'browse');
  assert.equal(result.total, 2);
  assert.equal(result.results.length, 1);
  assert.equal(result.nextOffset, 1);
  const second = JSON.parse(await recall.run({ query: 'dining favorites', project: 'personal', limit: 1, offset: 1 }, { profileFile }));
  assert.notEqual(result.results[0].id, second.results[0].id);
});

test('filler words in a question cannot hide a relevant personal fact behind an unrelated summary', async t => {
  const ctx = tempProfile(t);
  const fact = new ProfileStore(ctx.profileFile).load().add({ text: 'Krish loves pizza' });
  fs.writeFileSync(ctx.memoryIndexFile, JSON.stringify({ entries: [{ id: 'old-summary',
    summary: "User shared a dog's name and project decisions." }] }));
  const result = JSON.parse(await recall.run({ query: "I'm hungry and want something I'd enjoy." }, ctx));
  assert.equal(result.mode, 'browse', 'the remaining meaningful words have no literal match');
  assert.ok(result.results.some(row => row.id === fact.id), 'fallback includes relevant personal candidates');
});

test('fresh-session memory availability metadata does not expose unpinned facts in the prompt', () => {
  const s = new ProfileStore(PROFILE_FILE).load();
  s.add({ text: 'Unique unpinned preference for the metadata regression' });
  const agent = new Agent({ client: {}, config: { tools: true } });
  assert.match(agent.messages[0].content, /Personal memory store: \d+ saved fact/);
  assert.match(agent.messages[0].content, /Use a clearly relevant saved preference/);
  assert.doesNotMatch(agent.messages[0].content, /Unique unpinned preference/);
});

/* ------------------- dedup, conflicts, ageing, project recall -------------- */

const tempProfile = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-mem-quality-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { profileFile: path.join(dir, 'profile.json'), projectsFile: path.join(dir, 'projects.json'),
    memoryIndexFile: path.join(dir, 'summaries.json'), config: {} };
};

test('a near-duplicate is merged into one fact instead of stored twice', async t => {
  const ctx = tempProfile(t);
  await remember.run({ action: 'add', text: 'I use Postgres', kind: 'preference' }, ctx);
  const out = JSON.parse(await remember.run({ action: 'add', text: 'Database is Postgres', kind: 'preference' }, ctx));
  assert.ok(out.merged, 'the second statement was recognised as the same fact');
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.equal(facts.length, 1, 'one fact, not two');
  assert.equal(facts[0].text, 'Database is Postgres', 'the clearer wording wins');
});

test('a contradictory fact is stored and flagged, never overwritten', async t => {
  const ctx = tempProfile(t);
  const first = JSON.parse(await remember.run({ action: 'add', text: 'My meeting is at 3pm on Monday', kind: 'schedule' }, ctx));
  const second = JSON.parse(await remember.run({ action: 'add', text: 'My meeting is at 5pm on Monday', kind: 'schedule' }, ctx));
  assert.ok(second.conflict, 'the contradiction is reported back');
  assert.equal(second.conflict.id, first.fact.id);
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.equal(facts.length, 2, 'nothing is destroyed');
  assert.equal(facts[0].text, 'My meeting is at 3pm on Monday');
  assert.ok(facts[0].conflictsWith.includes(facts[1].id) && facts[1].conflictsWith.includes(facts[0].id), 'both sides are flagged');
});

test('a negated statement preserves the original fact and flags both sides', async t => {
  const ctx = tempProfile(t);
  const originalText = 'I live in Pune';
  const negatedText = 'I do not live in Pune';
  const first = JSON.parse(await remember.run({ action: 'add', text: originalText }, ctx));
  const second = JSON.parse(await remember.run({ action: 'add', text: negatedText }, ctx));
  assert.equal(second.merged, undefined);
  assert.equal(second.conflict.id, first.fact.id);
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.deepEqual(facts.map(fact => fact.text), [originalText, negatedText]);
  assert.deepEqual(facts[0].conflictsWith, [facts[1].id]);
  assert.deepEqual(facts[1].conflictsWith, [facts[0].id]);
});

test('an inferred fact from extraction is softer than one the user stated directly', async t => {
  const ctx = tempProfile(t);
  // A direct tool call is the user's own statement.
  const direct = JSON.parse(await remember.run({ action: 'add', text: 'Probably enjoys hiking', kind: 'preference' }, ctx));
  assert.equal(direct.fact.confidence, 1, 'a direct remember call is certain');
  // Extraction carries an evidence quote, which marks it as an inference.
  const inferred = JSON.parse(await remember.run({ action: 'add', text: 'Enjoys alpine trekking', kind: 'preference',
    source: { id: 's1', at: new Date().toISOString(), evidence: 'I went trekking last week' } }, ctx));
  assert.ok(inferred.fact.confidence < 1, 'an extracted guess is marked softer');
});

test('a fact not confirmed for a long time is hidden by default and returned on request', async t => {
  const ctx = tempProfile(t);
  const s = new ProfileStore(ctx.profileFile).load();
  const old = s.add({ text: 'Uses an ancient laptop' });
  s.mutate(() => {
    const fact = s.facts.find(f => f.id === old.id);
    fact.updatedAt = new Date(Date.now() - 400 * 86400000).toISOString();
    fact.lastConfirmedAt = fact.updatedAt;
  });
  ctx.config = { memoryStaleDays: 90 };
  const hidden = JSON.parse(await recall.run({ query: 'ancient laptop', project: 'personal' }, ctx));
  assert.ok(!hidden.results.some(row => row.text === 'Uses an ancient laptop'), 'stale facts do not crowd recall');
  const shown = JSON.parse(await recall.run({ query: 'ancient laptop', project: 'personal', includeStale: true }, ctx));
  assert.ok(shown.results.some(row => row.text === 'Uses an ancient laptop'), 'an explicit ask still finds it');
});

test('pins bypass the forget window and the forget clock follows confirmation, not use', async t => {
  const ctx = tempProfile(t);
  const s = new ProfileStore(ctx.profileFile).load();
  const old = new Date(Date.now() - 400 * 86400000).toISOString();
  const recent = new Date(Date.now() - 7 * 86400000).toISOString();
  const pinned = s.add({ text: 'Pinned ancient telescope preference', always: true });
  const unpinned = s.add({ text: 'Unpinned ancient telescope preference' });
  const confirmed = s.add({ text: 'Recently confirmed telescope preference' });
  const merelyUsed = s.add({ text: 'Frequently recalled telescope preference' });
  s.mutate(() => {
    for (const id of [pinned.id, unpinned.id, confirmed.id, merelyUsed.id]) {
      const fact = s.facts.find(f => f.id === id);
      fact.updatedAt = old;
      fact.lastConfirmedAt = old;
    }
    s.facts.find(f => f.id === confirmed.id).lastConfirmedAt = recent;
    s.facts.find(f => f.id === merelyUsed.id).lastRecalledAt = recent;
  });
  ctx.config = { memoryStaleDays: 90, memoryForgetDays: 30 };
  const result = JSON.parse(await recall.run({ query: 'telescope preference', project: 'personal' }, ctx));
  assert.ok(result.results.some(row => row.id === pinned.id), 'an old pin survives even when never confirmed');
  assert.ok(result.results.some(row => row.id === confirmed.id), 'a recent confirmation keeps an old fact inside the forget window');
  assert.ok(!result.results.some(row => row.id === unpinned.id), 'an old unconfirmed fact still ages out');
  assert.ok(!result.results.some(row => row.id === merelyUsed.id), 'frequent use does not count as confirmation');
  const confirmedRow = result.results.find(row => row.id === confirmed.id);
  assert.equal(confirmedRow.at, recent, 'the row date is the confirmation time');
});

test('recall records that a fact was used, in one batched write', async t => {
  const ctx = tempProfile(t);
  const s = new ProfileStore(ctx.profileFile).load();
  const fact = s.add({ text: 'Prefers dark themes' });
  await recall.run({ query: 'dark themes', project: 'personal' }, ctx);
  const after = new ProfileStore(ctx.profileFile).load().facts.find(f => f.id === fact.id);
  assert.equal(after.recallCount, 1);
  assert.ok(after.lastRecalledAt, 'usage is recorded');
  assert.equal(after.lastConfirmedAt, fact.lastConfirmedAt, 'recall never counts as confirmation');
  assert.equal(after.readOnlyRecallCount, 0, 'normal recall does not increment the read-only counter');
});

test('read-only recall records separate usage without modifying the profile or ageing fields', async t => {
  const ctx = tempProfile(t);
  const fact = new ProfileStore(ctx.profileFile).load().add({ text: 'Read-only telescope preference' });
  const profileBefore = fs.readFileSync(ctx.profileFile);
  const result = JSON.parse(await recall.run({ query: 'telescope preference', project: 'personal' }, { ...ctx, readOnly: true }));
  assert.equal(fs.readFileSync(ctx.profileFile).toString(), profileBefore.toString(), 'read-only usage does not rewrite the profile');
  const row = result.results.find(item => item.id === fact.id);
  assert.equal(row.readOnlyRecallCount, 1);
  assert.ok(row.lastReadOnlyRecalledAt);
  assert.equal(row.lastRecalledAt, null);
  const saved = new ProfileStore(ctx.profileFile).load().facts.find(item => item.id === fact.id);
  assert.equal(saved.recallCount, 0);
  assert.equal(saved.lastRecalledAt, null);
  const listed = JSON.parse(await remember.run({ action: 'list' }, ctx)).facts.find(item => item.id === fact.id);
  assert.equal(listed.readOnlyRecallCount, 1, 'remember list shows read-only usage too');
  const context = await personalMemoryContext('telescope preference', { memoryRecallChars: 1600 }, { ...ctx, readOnly: true });
  const sent = JSON.parse(context.result).results.find(item => item.id === fact.id);
  assert.ok(sent.effectiveConfidence <= sent.confidence, 'automatic context carries both confidence values');
  assert.ok(sent.readOnlyRecallCount >= 2, 'automatic context carries read-only use');
  const usageFile = `${ctx.profileFile}.usage.json`;
  assert.ok(JSON.parse(fs.readFileSync(usageFile, 'utf8')).records[fact.id]);
  await remember.run({ action: 'forget', id: fact.id }, ctx);
  assert.equal(JSON.parse(fs.readFileSync(usageFile, 'utf8')).records[fact.id], undefined,
    'forgetting a fact removes its sidecar usage record');
});

test('a damaged usage sidecar does not hide facts or overwrite the damaged sidecar', async t => {
  const ctx = tempProfile(t);
  const fact = new ProfileStore(ctx.profileFile).load().add({ text: 'Still readable preference' });
  const usageFile = `${ctx.profileFile}.usage.json`;
  const damaged = '{not valid json';
  fs.writeFileSync(usageFile, damaged);
  const result = JSON.parse(await recall.run({ query: 'readable preference', project: 'personal' }, { ...ctx, readOnly: true }));
  assert.ok(result.results.some(row => row.id === fact.id), 'the profile remains the source of truth');
  assert.equal(result.results.find(row => row.id === fact.id).readOnlyRecallCount, 0);
  assert.equal(fs.readFileSync(usageFile, 'utf8'), damaged, 'the damaged sidecar is left intact for recovery');
});

test('recent confirmation preserves an old fact, while mere use and old facts fall back to their edit time', async t => {
  const ctx = tempProfile(t);
  const s = new ProfileStore(ctx.profileFile).load();
  const old = new Date(Date.now() - 400 * 86400000).toISOString();
  const silentAt = new Date(Date.now() - 120 * 86400000).toISOString();
  const usedAt = new Date(Date.now() - 60 * 86400000).toISOString();
  const used = s.add({ text: 'Frequently used blue telescope setup', confidence: 0.9 });
  const confirmed = s.add({ text: 'Recently confirmed blue telescope setup', confidence: 0.9 });
  s.mutate(() => {
    const usedFact = s.facts.find(f => f.id === used.id);
    usedFact.updatedAt = old;
    usedFact.lastRecalledAt = usedAt;
    usedFact.lastConfirmedAt = old;
    const confirmedFact = s.facts.find(f => f.id === confirmed.id);
    confirmedFact.updatedAt = silentAt;
    confirmedFact.lastConfirmedAt = usedAt;
  });
  ctx.config = { memoryStaleDays: 30, memoryForgetDays: 365 };
  const result = JSON.parse(await recall.run({ query: 'blue telescope setup', project: 'personal', includeStale: true }, ctx));
  assert.deepEqual(result.results.map(row => row.id), [confirmed.id, used.id], 'ranking follows confirmation, not use');
  assert.equal(result.results[0].at, usedAt);
  assert.equal(result.results[0].confidence, 0.9, 'the stored confidence stays visible unchanged');
  assert.ok(result.results[0].effectiveConfidence > result.results[1].effectiveConfidence);
  assert.equal(new ProfileStore(ctx.profileFile).load().facts.find(f => f.id === used.id).confidence, 0.9,
    'recall never writes the discounted value back to storage');
});

test('automatic context can surface project memory, not only personal facts', async t => {
  const ctx = tempProfile(t);
  const projects = new ProjectStore(ctx.projectsFile).load();
  const p = projects.add({ name: 'Observatory' });
  projects.addNote(p.id, 'lunar lens arrives Friday');
  await remember.run({ action: 'add', text: 'I enjoy lunar photography' }, ctx);
  const context = await personalMemoryContext('when does the lunar lens arrive?', { memoryRecallChars: 1600 }, ctx);
  assert.ok(context, 'automatic context exists');
  // Project notes used to be excluded from automatic recall entirely.
  assert.match(context.result, /lunar lens arrives Friday/, 'a project note is offered to the reply model');
});

test('older extraction never overwrites wording the user stated more recently', async t => {
  const ctx = tempProfile(t);
  const now = new Date().toISOString();
  // The user states it today, directly.
  await remember.run({ action: 'add', text: 'I use Postgres', kind: 'preference' }, ctx);
  // Consolidation of yesterday's transcript proposes a different wording.
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  await remember.run({ action: 'add', text: 'Database is Postgres', kind: 'preference',
    source: { id: 'old', at: yesterday, evidence: 'we use postgres' } }, ctx);
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.equal(facts.length, 1, 'still one fact');
  assert.equal(facts[0].text, 'I use Postgres', 'the newer user wording survives');
  assert.ok(Date.parse(facts[0].updatedAt) <= Date.parse(now) + 5000);
});

test('a re-stated pinned fact stays pinned through a merge', async t => {
  const ctx = tempProfile(t);
  await remember.run({ action: 'add', text: 'Always answer in British English', kind: 'style', always: true }, ctx);
  await remember.run({ action: 'add', text: 'Always answer in British English please', kind: 'style' }, ctx);
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.equal(facts.length, 1);
  assert.equal(facts[0].always, true, 'a merge must not silently unpin an instruction');
});

test('forgetting a fact clears the conflict pointers that referenced it', async t => {
  const ctx = tempProfile(t);
  const a = JSON.parse(await remember.run({ action: 'add', text: 'My meeting is at 3pm on Monday', kind: 'schedule' }, ctx));
  await remember.run({ action: 'add', text: 'My meeting is at 5pm on Monday', kind: 'schedule' }, ctx);
  await remember.run({ action: 'forget', id: a.fact.id }, ctx);
  const facts = new ProfileStore(ctx.profileFile).load().facts;
  assert.equal(facts.length, 1);
  assert.deepEqual(facts[0].conflictsWith, [], 'no dangling conflict id survives');
});

test('only the rows actually returned have their recall clock refreshed', async t => {
  const ctx = tempProfile(t);
  const s = new ProfileStore(ctx.profileFile).load();
  for (let i = 0; i < 5; i++) s.add({ text: `note number ${i}` });
  await recall.run({ query: 'note', project: 'personal', limit: 2 }, ctx);
  const touched = new ProfileStore(ctx.profileFile).load().facts.filter(f => f.recallCount > 0).length;
  assert.ok(touched <= 2, `only the delivered page is credited, got ${touched}`);
});
