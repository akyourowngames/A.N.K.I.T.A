import test from 'node:test';
import assert from 'node:assert/strict';
import { fitCaptureRect } from '../../desktop/electron/window-bounds.mjs';

test('a window rectangle scales into thumbnail pixels', () => {
  const crop = fitCaptureRect({
    windowRect: { x: 200, y: 100, width: 800, height: 600 },
    display: { width: 1920, height: 1080 },
    thumbnail: { width: 960, height: 540 },
  });
  assert.deepEqual(crop, { x: 100, y: 50, width: 400, height: 300 });
});

test('offscreen and oversized rectangles clamp to the frame', () => {
  const crop = fitCaptureRect({
    windowRect: { x: -500, y: -80, width: 4000, height: 3000 },
    display: { width: 1920, height: 1080 },
    thumbnail: { width: 1920, height: 1080 },
  });
  assert.equal(crop.x, 0); assert.equal(crop.y, 0);
  assert.equal(crop.width, 1920); assert.equal(crop.height, 1080);
  const degenerate = fitCaptureRect({ windowRect: { x: 10, y: 10, width: 0, height: 0 }, display: { width: 100, height: 100 }, thumbnail: { width: 100, height: 100 } });
  assert.deepEqual(degenerate, { x: 0, y: 0, width: 100, height: 100 }, 'an empty window rect falls back to the full frame');
});
