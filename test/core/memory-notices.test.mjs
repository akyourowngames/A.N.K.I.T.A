import test from 'node:test';
import assert from 'node:assert/strict';
import { chunks } from '../../src/memory/consolidate.mjs';

test('automatic background notices never become memory input', () => {
  const rows = chunks([
    { role: 'user', content: '[Automatic task completion - not a user message]\n{"kind":"command","label":"build"}\npolicy' },
    { role: 'user', content: 'Remember that I prefer tea over coffee.', automatic: false },
    { role: 'assistant', content: 'Noted.' },
  ], 10_000);
  const text = rows.flat().map(message => message.content).join('\n');
  assert.doesNotMatch(text, /Automatic task completion/);
  assert.match(text, /prefer tea over coffee/);
});
