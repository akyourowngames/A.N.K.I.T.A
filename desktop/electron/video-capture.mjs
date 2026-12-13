import { Worker } from 'node:worker_threads';

const WORKER_CLOSED = 'The camera worker is closed.';

/** One lazy worker owns the ffmpeg capture child; frames stay in memory. */
export class VideoCapture {
  constructor({ createWorker = () => new Worker(new URL('./video-capture-worker.mjs', import.meta.url), { execArgv: [] }) } = {}) {
    this.createWorker = createWorker; this.worker = null; this.pending = new Map(); this.sequence = 0; this.closed = false;
    this.listeners = new Set(); this.watching = false;
  }
  call(op, args) {
    if (this.closed) return Promise.reject(new Error(WORKER_CLOSED));
    if (!this.worker) {
      const worker = this.worker = this.createWorker();
      const fail = error => {
        if (this.worker !== worker) return;
        this.worker = null;
        for (const entry of this.pending.values()) entry.reject(error);
        this.pending.clear();
      };
      worker.on('message', message => {
        if (message?.type === 'frame' && typeof message.jpeg === 'string') {
          for (const listener of this.listeners) { try { listener(message.jpeg); } catch { /* One stale viewer never blocks the rest. */ } }
          return;
        }
        const { id, value, error } = message || {};
        const entry = this.pending.get(id); if (!entry) return;
        this.pending.delete(id); error ? entry.reject(new Error(error)) : entry.resolve(value);
        if (!this.pending.size) worker.unref();
      });
      worker.on('error', fail);
      worker.on('exit', () => fail(new Error('Camera worker stopped. Try again.')));
      if (this.watching) void this.call('watch', { on: true }).catch(() => {});
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject }); this.worker.ref();
      try { this.worker.postMessage({ id, op, args }); }
      catch (error) { this.pending.delete(id); if (!this.pending.size && this.worker) this.worker.unref(); reject(error); }
    });
  }
  start(args) { return this.call('start', args); }
  stop() { return this.call('stop'); }
  /** Push every captured frame at the capture rate; returns the unsubscribe. */
  onFrame(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  watch(on) { this.watching = on === true; return this.call('watch', { on: this.watching }); }
  async latest() {
    const { jpeg } = await this.call('latest');
    return jpeg ? Buffer.from(jpeg, 'base64') : null;
  }
  status() { return this.call('status'); }
  devices() { return this.call('devices'); }
  async close() {
    if (this.closed) return;
    try { await this.call('close'); } catch { /* The child is gone either way. */ }
    this.closed = true;
    const worker = this.worker; this.worker = null;
    await worker?.terminate().catch(() => {});
  }
}
