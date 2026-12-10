import { parentPort } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { audioDeps, listCameras, pickCamera } from '../../src/channels/voice.mjs';

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const SCALE = 640; // Pixels wide for camera frames: readable on a phone without eating the LAN.
const SCREEN_SCALE = 1280;
const CAMERA_FPS = 12; // Frames per second the phone's live view receives.
const SCREEN_FPS = 6; // Slower: shared screens are mostly static and JPEG runs larger.
const STOP_GRACE_MS = 2000;

let child = null, latest = null, status = { running: false, source: null, error: '' };
let pending = Buffer.alloc(0);
let emitFrames = false;

function captureArgs({ source, device }) {
  if (process.platform !== 'win32') throw new Error('Camera calls need Windows DirectShow.');
  if (source === 'screen') {
    return ['-hide_banner', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', String(SCREEN_FPS), '-i', 'desktop',
      '-vf', `fps=${SCREEN_FPS},scale=${SCREEN_SCALE}:-2`, '-q:v', '8', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];
  }
  if (!device) throw new Error('No camera was selected.');
  return ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-rtbufsize', '100M', '-i', `video=${device}`,
    '-vf', `fps=${CAMERA_FPS},scale=${SCALE}:-2`, '-q:v', '6', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];
}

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
  const args = captureArgs({ source, device: chosen });
  const next = spawn('ffmpeg', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child = next; latest = null; pending = Buffer.alloc(0);
  status = { running: true, source, error: '' };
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
  next.once('exit', () => { if (child === next) { child = null; status = { running: false, source: null, error: '' }; } });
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
