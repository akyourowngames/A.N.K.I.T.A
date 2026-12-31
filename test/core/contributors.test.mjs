import test from 'node:test';
import assert from 'node:assert/strict';
import { addContributors } from '../../scripts/update-contributors.mjs';

const original = 'Intro\n<!-- contributors:start -->\n\n- [<img src="https://avatars.githubusercontent.com/u/1?s=64" /> **@first**](https://github.com/first) — original credit\n\n<!-- contributors:end -->\nOther notes';
const newcomer = { type: 'User', login: 'new-person', id: 2 };

test('keep prior credits, even when missing from GitHub, and show each account once', () => {
  const result = addContributors(original, [newcomer, newcomer]);
  assert.ok(result.includes('original credit\n- [<img'));
  assert.equal(result.match(/@new-person/g)?.length, 1);
  assert.ok(result.endsWith('<!-- contributors:end -->\nOther notes'));
  assert.equal(addContributors(result, [{ ...newcomer, login: 'renamed' }]), result);
  assert.equal(addContributors(result, []), result);
});

test('exclude tools, bots and invalid profile links', () => {
  for (const account of [{ type: 'Bot' }, { login: 'Claude' }, { login: 'Copilot' }, { login: 'a](bad)' }]) {
    assert.equal(addContributors(original, [{ ...newcomer, ...account }]), original);
  }
});

test('refuse to write outside a unique contributor section', () => {
  for (const text of ['', original + original, original.replace('contributors:end', 'missing')]) {
    assert.throws(() => addContributors(text, [newcomer]), /one contributor section/);
  }
});
