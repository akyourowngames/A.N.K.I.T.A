import test from 'node:test';
import assert from 'node:assert/strict';

const tool = await import('../../tools/calls/call-phone.mjs');
const registry = await import('../../tools/index.mjs');

test('the call tool exposes the function-shaped approval the tool host expects', () => {
  assert.equal(typeof tool.approval, 'function', 'the host calls approval(args, ctx, ui)');
  assert.equal(typeof tool.needsApproval, 'function');
  assert.equal(tool.needsApproval({}, {}), true);
  const preview = tool.approval({ message: 'Lunch is ready' });
  assert.match(preview, /Call the paired phone: Lunch is ready/);
  assert.match(preview, /camera on the local network/);
  assert.match(tool.approval({}), /Call the paired phone and share/);
  // The registry resolves the same module, so the real prompt path sees a string.
  const registered = registry.get('call_phone');
  assert.equal(typeof registered.approval, 'function');
  assert.match(registered.approval({ message: 'hi' }, {}), /Call the paired phone/);
  assert.equal(registry.needsApproval('call_phone', {}, {}), true);
});
