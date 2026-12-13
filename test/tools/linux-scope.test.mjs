import test from 'node:test';
import assert from 'node:assert/strict';
import { JobOutput, jobSnapshot, jobHeadTail } from '../../tools/shared/_jobs.mjs';
import { linuxScopeSupport, scopeLaunch, scopeUnitName, stopScope } from '../../tools/shared/_linux-scope.mjs';

test('a rolled-over live read serves head plus tail, not just the tail', () => {
  const out = new JobOutput(200);
  out.append('HEAD-DIAGNOSIS: command not found\n');
  out.append('x'.repeat(400));
  out.append('\nTAIL-END: exit 127\n');
  const snapshot = jobSnapshot({ out, command: 'fixture', cwd: '.', startedAt: 0, done: true, code: 127, readOffset: 0 }, { tail: 5 });
  assert.match(snapshot.output, /HEAD-DIAGNOSIS/);
  assert.match(snapshot.output, /TAIL-END/);
  assert.match(snapshot.output, /bytes omitted/);
  assert.equal(snapshot.head_included, true);
  const notice = jobHeadTail({ out }, 400);
  assert.match(notice, /HEAD-DIAGNOSIS/);
  assert.match(notice, /TAIL-END/);
});

test('Linux jobs get a user-scope cgroup only where systemd-run works', () => {
  assert.equal(linuxScopeSupport('win32', () => {}), null);
  assert.equal(linuxScopeSupport('darwin', () => {}), null);
  assert.equal(linuxScopeSupport('linux', () => { throw new Error('no user manager'); }), null);
  assert.equal(linuxScopeSupport('linux', () => {}), true);
  assert.equal(scopeUnitName(42, '7'), 'ankita-job-42-7');
  assert.deepEqual(scopeLaunch('/bin/sh', ['-c', 'sleep 10'], 'u'), { command: 'systemd-run',
    args: ['--user', '--scope', '--quiet', '--collect', '--unit=u', '/bin/sh', '-c', 'sleep 10'] });
  const seen = [];
  stopScope('u', (command, args) => seen.push([command, args]));
  assert.deepEqual(seen, [['systemctl', ['--user', 'stop', 'u']]]);
});

test('job output spills the complete stream to an owner-only file', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'job-spill-'));
  try {
    const file = path.join(directory, 'nested', 'job.log');
    const out = new JobOutput(100, { spillPath: file });
    const chunks = ['HEAD\n', 'x'.repeat(500), '\nTAIL\n'];
    for (const chunk of chunks) out.append(chunk);
    out.closeSpill();
    assert.equal(fs.readFileSync(file, 'utf8'), chunks.join(''), 'every byte is on disk, not just the retained window');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the spill is owner-only');
    assert.equal(jobSnapshot({ out, command: 'fixture', cwd: '.', startedAt: 0, done: true, code: 0, readOffset: 0 }).output_file, file);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a spill is capped so a runaway command cannot fill the disk', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'job-spill-cap-'));
  try {
    const file = path.join(directory, 'job.log');
    const out = new JobOutput(50, { spillPath: file, spillLimit: 120 });
    out.append('a'.repeat(100)); out.append('b'.repeat(100)); out.closeSpill();
    const saved = fs.readFileSync(file, 'utf8');
    assert.match(saved, /output spill truncated at 120 bytes/);
    assert.ok(saved.length < 260);
    assert.equal(out.spillTruncated, true);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
