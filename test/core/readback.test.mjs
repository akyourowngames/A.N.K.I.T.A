import test from 'node:test';
import assert from 'node:assert/strict';
import { highImpactEffect, satisfiesReadback, readbackCorrection, readbackUnverifiedFooter } from '../../src/core/readback.mjs';

test('high-impact file effects require a matching successful read-back', () => {
  const effect = highImpactEffect('write_file', { path: 'notes/plan.md', content: 'x' });
  assert.deepEqual(effect, { path: 'notes/plan.md', tool: 'write_file', label: 'write_file notes/plan.md' });
  assert.equal(satisfiesReadback(effect, 'read_file', { path: 'notes/plan.md' }), true);
  assert.equal(satisfiesReadback(effect, 'read_file', { path: 'notes/other.md' }), false, 'a different file proves nothing');
  assert.equal(satisfiesReadback(effect, 'read_file', { path: 'notes/plan.md' }, true), false, 'a failed read proves nothing');
  assert.equal(satisfiesReadback(effect, 'list_dir', { path: 'notes' }), true, 'listing the folder counts');
  assert.equal(satisfiesReadback(effect, 'glob', { pattern: 'notes/**' }), true);
  assert.equal(satisfiesReadback(effect, 'run_command', { command: 'cat notes/plan.md' }), false, 'shell output is not a structured read-back');
  assert.equal(highImpactEffect('run_command', { command: 'rm x' }), null, 'commands stay advisory');
  assert.equal(highImpactEffect('write_file', { content: 'no path' }), null);
  assert.equal(highImpactEffect('move_file', { source: 'a', destination: 'b/c.txt' }).path, 'b/c.txt');
});

test('the correction asks for a read-back and the footer marks an unconfirmed result', () => {
  assert.match(readbackCorrection(['write_file a.txt']), /Read-back required.*write_file a\.txt.*Do not claim success/);
  assert.match(readbackUnverifiedFooter(['write_file a.txt']), /\[UNVERIFIED: write_file a\.txt/);
});
