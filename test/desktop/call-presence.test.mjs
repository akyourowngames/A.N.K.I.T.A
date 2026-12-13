import test from 'node:test';
import assert from 'node:assert/strict';
import { CallPresence } from '../../desktop/electron/call-presence.mjs';

function fixture({ idle = 0, focused = true } = {}) {
  const state = { idle, focused };
  const presence = new CallPresence({ focused: () => state.focused, idleSeconds: () => state.idle, sampleMs: 1_000_000 });
  const changes = [];
  presence.on(next => changes.push(next));
  return { presence, state, changes };
}

test('one lock marks away immediately; two idle samples mark away; activity returns present', () => {
  const { presence, state, changes } = fixture();
  assert.equal(presence.state, 'present');
  presence.setLocked(true);
  assert.equal(presence.state, 'away');
  assert.deepEqual(changes, ['away']);
  state.focused = false; presence.setLocked(false); presence.sample();
  assert.equal(presence.state, 'present', 'and unlocked with a low idle time means back at the screen');
  assert.deepEqual(changes, ['away', 'present']);

  state.idle = 700; presence.sample();
  assert.equal(presence.state, 'present', 'a single idle sample is not conclusive');
  presence.sample();
  assert.equal(presence.state, 'away');
});

test('another window is not away: only idle time and a locked screen count', () => {
  const { presence, state } = fixture();
  state.focused = false; state.idle = 10; presence.sample(); presence.sample();
  assert.equal(presence.state, 'present', 'typing elsewhere keeps the user present');
  state.idle = 610; presence.sample(); presence.sample();
  assert.equal(presence.state, 'away');
  state.idle = 0; presence.sample();
  assert.equal(presence.state, 'present');
});

test('state changes are emitted once and repeated samples stay silent', () => {
  const { presence, changes } = fixture();
  presence.setLocked(true); presence.setLocked(true);
  presence.sample(); presence.sample();
  assert.equal(presence.state, 'away');
  assert.deepEqual(changes, ['away']);
});
