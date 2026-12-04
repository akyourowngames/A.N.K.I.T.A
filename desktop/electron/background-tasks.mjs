import fs from 'node:fs';
import path from 'node:path';
import { isFinalTaskStatus, TASK_RETENTION } from '../shared/background-task.mjs';

/**
 * Engine-owned registry for detached work. It outlives any single turn: the
 * subagent runtime and the job map keep the actual work, this keeps the
 * identity, status and completion evidence the engine needs to wake a thread.
 * Records are small and bounded; running records found on boot are marked
 * interrupted rather than resumed (work is in-process only).
 */
export class BackgroundTasks {
  constructor({ emit = () => {}, file = null, now = Date.now, keep = TASK_RETENTION } = {}) {
    this.emit = emit;
    this.file = file;
    this.now = now;
    this.keep = keep;
    this.tasks = new Map();
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // v2 stores {version,tasks}; v1 was a bare array.
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.tasks) ? raw.tasks : [];
      for (const record of list.slice(-this.keep)) {
        if (!record?.taskId) continue;
        const task = { prompt: '', workspacePath: null, error: null, ...record };
        this.tasks.set(record.taskId, task.status === 'running'
          ? { ...task, status: 'interrupted', endedAt: task.endedAt || this.now() }
          : task);
      }
    } catch {
      // A missing or unreadable file is an empty registry, never a startup failure.
    }
  }

  persist() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ version: 2, tasks: [...this.tasks.values()].slice(-this.keep) }));
    } catch {
      // Diagnostics only; live records remain authoritative for this run.
    }
  }

  prune() {
    if (this.tasks.size <= this.keep) return;
    for (const [id, record] of this.tasks) {
      if (this.tasks.size <= this.keep) break;
      if (isFinalTaskStatus(record.status)) this.tasks.delete(id);
    }
  }

  view(task) {
    const { silent, ...rest } = task;
    return { ...rest, durationMs: (task.endedAt || this.now()) - task.startedAt };
  }

  start(input) {
    const taskId = String(input?.taskId || '');
    if (!taskId) return null;
    const existing = this.tasks.get(taskId);
    if (existing) return existing;
    const task = {
      kind: 'subagent', threadId: null, parentCallId: null, label: taskId,
      jobId: null, transcript: null, tail: '', exit: null, prompt: '', workspacePath: null, error: null,
      ...input, taskId, status: input?.status || 'running', startedAt: input?.startedAt || this.now(), endedAt: null,
    };
    this.tasks.set(taskId, task);
    this.prune();
    this.persist();
    this.emit({ type: 'task-started', ...this.view(task) });
    return task;
  }

  finish(taskId, patch = {}) {
    const task = this.tasks.get(String(taskId));
    if (!task) return null;
    if (isFinalTaskStatus(task.status)) return task;
    Object.assign(task, patch, { status: patch.status || 'completed', endedAt: patch.endedAt || this.now() });
    this.persist();
    this.emit({ type: 'task-end', ...this.view(task) });
    return task;
  }

  cancel(taskId, { silent = true } = {}) {
    const task = this.tasks.get(String(taskId));
    if (!task) return null;
    if (isFinalTaskStatus(task.status)) return task;
    return this.finish(taskId, { status: 'cancelled', silent });
  }

  cancelAll() {
    for (const task of [...this.tasks.values()]) if (!isFinalTaskStatus(task.status)) this.cancel(task.taskId);
  }

  get(taskId) {
    return this.tasks.get(String(taskId)) || null;
  }

  list(threadId) {
    return [...this.tasks.values()].filter(task => !threadId || task.threadId === threadId).map(task => this.view(task));
  }

  runningFor(threadId) {
    return [...this.tasks.values()].filter(task => task.threadId === threadId && !isFinalTaskStatus(task.status));
  }

  /**
   * A pending approval belongs to detached work when it came from a
   * background child that is still running. Those survive the parent turn.
   */
  ownsApproval(entry) {
    if (!entry?.subagentId || entry.background !== true) return false;
    const task = this.tasks.get(entry.subagentId);
    return Boolean(task) && !isFinalTaskStatus(task.status);
  }
}
