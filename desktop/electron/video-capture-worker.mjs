import { parentPort } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { audioDeps, listCameras, pickCamera } from '../../src/channels/voice.mjs';
import { CAMERA_FPS, SCREEN_FPS, FRAME_SCALE, SCREEN_SCALE, captureArgs, safeTarget } from './capture-args.mjs';

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const STOP_GRACE_MS = 2000;

let child = null, latest = null, status = { running: false, source: null, error: '' };
let pending = Buffer.alloc(0);
let emitFrames = false;

async function stop() {
  const running = child;
  child = null;
  status = { running: false, source: null, error: '' };
  if (!running) return true;
  try { running.stdin.end('q'); } catch { /* The child may already be gone. */ }
  await new Promise(resolve => {
    const timer = setTimeout(() => { try { running.kill('SIGKILL'); } catch {} resolve(); }, STOP_GRACE_MS);
    running.once('close', () => { clearTimeout(timer); resolve(); });
  });
  return true;
}

async function start({ source = 'camera', device } = {}) {
  await stop();
  const deps = await audioDeps();
  if (!deps.ffmpeg) throw new Error('Camera calls need ffmpeg on this computer.');
  let chosen = device;
  if (source === 'camera' && !chosen) {
    const cameras = await listCameras().catch(() => []);
    chosen = pickCamera(cameras)?.name;
    if (!chosen) throw new Error('No camera found on this computer.');
  }
  const target = source === 'screen' ? safeTarget(chosen) : chosen;
  const next = spawn('ffmpeg', captureArgs({ source, device: target }), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child = next; latest = null; pending = Buffer.alloc(0);
  status = { running: true, source, error: '' };
  const usedTitle = source === 'screen' && Boolean(target);
  next.stdout.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const start = pending.indexOf(SOI);
      if (start < 0) { pending = Buffer.alloc(0); return; }
      const end = pending.indexOf(EOI, start + 2);
      if (end < 0) { pending = pending.subarray(start); return; }
      latest = Buffer.from(pending.subarray(start, end + 2));
      pending = pending.subarray(end + 2);
      // Only serialize while a live viewer is attached; polling stays cheap.
      if (emitFrames) parentPort.postMessage({ type: 'frame', jpeg: latest.toString('base64') });
    }
  });
  next.once('error', error => { if (child === next) { child = null; status = { running: false, source: null, error: error.message }; } });
  next.once('exit', () => {
    if (child !== next) return;
    child = null; status = { running: false, source: null, error: '' };
    // A title that never produced a frame is a missing window, not an error:
    // share the whole screen once instead of leaving a black call.
    if (usedTitle && latest === null) void start({ source: 'screen', device: '' }).catch(() => {});
  });
  return { running: true };
}

const ops = {
  start,
  stop: async () => { await stop(); return true; },
  latest: async () => ({ jpeg: latest ? latest.toString('base64') : null }),
  watch: async ({ on } = {}) => { emitFrames = on === true; return { watching: emitFrames }; },
  status: async () => status,
  devices: async () => listCameras().catch(() => []),
  close: async () => { await stop(); return true; },
};

let queue = Promise.resolve();
parentPort.on('message', message => {
  queue = queue.then(async () => {
    try { parentPort.postMessage({ id: message.id, value: await ops[message.op](message.args) }); }
    catch (error) { parentPort.postMessage({ id: message.id, error: error.message }); }
  });
});
