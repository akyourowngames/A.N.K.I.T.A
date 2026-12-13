import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkFor } from '../../desktop/chunk-groups.ts';

test('framework and markdown packages get their own chunks', () => {
  assert.equal(chunkFor('C:/repo/node_modules/react-dom/index.js'), 'react');
  assert.equal(chunkFor('/repo/node_modules/scheduler/cjs/scheduler.production.js'), 'react');
  assert.equal(chunkFor('/repo/node_modules/react-markdown/lib/index.js'), 'markdown');
  assert.equal(chunkFor('/repo/node_modules/micromark-util-character/index.js'), 'markdown');
});

test('other dependencies become one vendor chunk and app code stays with its entry', () => {
  assert.equal(chunkFor('/repo/node_modules/electron-updater/out/main.js'), 'vendor');
  assert.equal(chunkFor('/repo/desktop/renderer/src/main.tsx'), undefined);
});
