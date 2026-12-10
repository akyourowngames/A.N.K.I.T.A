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
