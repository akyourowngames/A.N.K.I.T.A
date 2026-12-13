import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_FPS, SCREEN_FPS, captureArgs, safeTarget } from '../../desktop/electron/capture-args.mjs';

test('screen capture targets a named window and falls back to the desktop', () => {
  const windowed = captureArgs({ source: 'screen', device: 'Build log', platform: 'win32' });
  assert.equal(windowed[windowed.indexOf('-i') + 1], 'title=Build log');
  assert.match(windowed[windowed.indexOf('-vf') + 1], new RegExp(`fps=${SCREEN_FPS}`));
  const desktop = captureArgs({ source: 'screen', device: '', platform: 'win32' });
  assert.equal(desktop[desktop.indexOf('-i') + 1], 'desktop');
});

test('camera capture needs a device and requests the live frame rate', () => {
  assert.throws(() => captureArgs({ source: 'camera', platform: 'win32' }), /camera was selected/i);
  const camera = captureArgs({ source: 'camera', device: 'Integrated Webcam', platform: 'win32' });
  assert.equal(camera[camera.indexOf('-i') + 1], 'video=Integrated Webcam');
  assert.match(camera[camera.indexOf('-vf') + 1], new RegExp(`fps=${CAMERA_FPS}`));
  assert.throws(() => captureArgs({ source: 'screen', platform: 'linux' }), /Windows DirectShow/);
});

test('window titles are sanitized before they reach ffmpeg', () => {
  assert.equal(safeTarget('  Build\u0000 log \u001f '), 'Build  log');
  assert.equal(safeTarget('x'.repeat(200)).length, 120);
  assert.equal(safeTarget(undefined), '');
  const args = captureArgs({ source: 'screen', device: 'a\u0007b', platform: 'win32' });
  assert.equal(args[args.indexOf('-i') + 1], 'title=a b');
});
