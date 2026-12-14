import fs from "node:fs";
import path from "node:path";
import { SESSIONS_DIR, MCP_FILE, COMPOSIO_FILE, PROJECTS_FILE } from "../core/config.mjs";
import { ProjectStore } from '../memory/projects.mjs';
import { McpStore } from "../integrations/mcp-store.mjs";
import { ComposioStore } from "../integrations/composio-store.mjs";
import { Agent } from "../core/agent.mjs";
import { randomUUID, createHash } from 'node:crypto';
import { ChannelRuntime } from '../channels/core/runtime.mjs';
import { ChannelOutbox } from '../channels/core/outbox.mjs';
import { DaemonChannelSurface } from '../channels/core/daemon-surface.mjs';
import { defaultRegistry } from '../channels/core/registry.mjs';
import { confirmationSeconds, ownerIdentity } from '../channels/core/policy.mjs';
import { TELEGRAM_CHANNEL_ID } from '../channels/manifests/telegram.mjs';
import { TelegramAdapter, telegramEnvelope } from '../channels/telegram-adapter.mjs';
import { transcribeChannelVoice, speakChannelReply } from '../channels/core/voice.mjs';
import { CHANNEL_DELIVERY_FILE, CHANNEL_SESSION_PREFIX } from '../channels/core/contract.mjs';
import { own } from '../channels/core/contract.mjs';
import { ChannelHost } from '../channels/core/host.mjs';
import { sanitizeMessages } from "../core/history.mjs";
import { checkWatch } from "./watcher.mjs";
import { describeCron } from "./cron.mjs";
import { templatePrompt } from './templates.mjs';
import { numericDelta } from "./routines.mjs";
import { buildAlertPrompt, renderAlertFallback } from "./alerts.mjs";
import { recordTurn, saveSession } from '../core/sessions.mjs';
import { redact } from '../security/secret-scrubber.mjs';

/**
 * The proactive loop: scheduled routines, URL watches, and a Telegram inbox,
 * all driving the same Agent the REPL uses.
 *
 * Pure-ish by construction — every side effect (running a prompt, delivering
 * a message) is injected, so the loop can be tested without a network or a
 * terminal.
 */

const DAEMON_CHANNEL_TARGET = 'daemon'; // Surface target label; per-conversation routing is supplied by the daemon port.
const MAX_ALERT_CHANGES = 100;

export { parseApproval, isBareApproval, stripAnsi } from '../channels/core/policy.mjs';

export class Daemon {
  constructor({
    store,
    bot = null,
    config,
    client,
    model = null,
    tool = null,
    runPrompt,
    deliver,
    flushNotifications = null,
    consolidator = null,
    log = () => {},
    logFile = null,
    tickMs = 20000,
    maxConcurrent = null,
    checker = checkWatch,
    mcp = null,
    now = () => new Date(),
    routineExecutor = null,
    routineSettled = null,
    routinesOnly = false,
    channelStore = null,
    channelAdapterFactories = {},
  }) {
    this.store = store;
    this.routineExecutor = routineExecutor;
    this.routineSettled = routineSettled;
    this.routinesOnly = routinesOnly;
    this.bot = bot?.enabled ? bot : null;
    this.config = config;
    this.channelStore = channelStore;
    this.client = client;
    // Same chat/tool-model split as the REPL, so Telegram DMs get it too.
    this.tool = tool;
    // Chat agents must use the same resolved model as the REPL; without this
    // they send model:null and depend on the server's fallback.
    this.model = model;
    this.runPrompt = runPrompt;
    this.deliver = deliver;
    this.flushNotifications = flushNotifications;
    this.consolidator = consolidator;
    this.logFile = logFile;
    // Tee every line to a UTF-8 log file, and to the terminal when one exists.
    this.log = (message) => {
      message = redact(message);
      log(message);
      if (!this.logFile) return;
      try {
        fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
        fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${message}\n`, "utf8");
      } catch {}
    };
    this.tickMs = Math.max(5000, tickMs);
    // Injectable so tests can drive the real dispatch/flush path.
    this.checker = checker;
    // The process-level MCP manager, shared with the REPL when both run here.
    this.mcp = mcp;
    this.now = now;

    this.stopping = false;
    // Resume the inbox cursor so a restart neither replays nor drops messages.
    this.offset = store.telegramOffset || 0;
    this.offsetReady = this.offset > 0;
    this.chatAgents = new Map();
    this.chatTurns = new Map();
    // Per-chat work chains: the poll loop must stay free to receive an
    // approval reply while an agent turn is parked waiting for one.
    this.chains = new Map();
    this.pending = new Map();
    // Guards so a long-running routine (e.g. one parked on an approval) cannot
    // be dispatched again by the next tick.
    this.runningRoutines = new Set();
    this.runningWatches = new Set();
    // Changes collected during a tick, flushed as one composed message.
    this.alertQueue = [];
    // Delivery can fail after composition. Keep that message intact for retry,
    // while newer readings accumulate separately without more model calls.
    this.pendingAlert = null;
    this.flushing = false;
    // Every routine scheduled for the same minute would otherwise start at
    // once and rate-limit the provider. Serialise the agent turns instead.
    this.maxConcurrent = Math.max(1, Number(maxConcurrent ?? config.maxConcurrent) || 4);
    this.active = 0;
    this.waiting = [];
    // Config is in SECONDS; the floor keeps a typo from making approval impossible.
    this.confirmTimeoutMs = confirmationSeconds(config.telegramConfirmTimeout) * 1000;
    this.stats = { routinesRun: 0, changesAlerted: 0, messagesHandled: 0, errors: 0 };
    this.channelSurface = new DaemonChannelSurface(this);
    const adapter = new TelegramAdapter({ bot: this.bot, cursor: { get: () => this._channelOffset || 0, set: value => { this._channelOffset = value; this.store.setTelegramOffset?.(value); } } });
    adapter.offset = this.offset; adapter.offsetReady = this.offsetReady;
    this.channelRuntime = new ChannelRuntime({ adapter, surface: this.channelSurface,
      getSettings: () => this.telegramChannelSettings(),
      outbox: new ChannelOutbox({ file: store.file ? path.join(path.dirname(store.file), CHANNEL_DELIVERY_FILE) : null }),
      log: this.log, approvalTimeoutMs: () => this.confirmTimeoutMs,
      transcribe: (ref, options) => transcribeChannelVoice(adapter, ref, this.config, options),
      speak: (ref, text) => speakChannelReply(adapter, ref, text, this.config, this.log),
      runJob: (ref, options) => this.handleJob(ref.raw?.job || ref, options),
      settled: (ref, active) => { this.stats.messagesHandled++; if (active.error && !active.cancelled && !this.stopping) this.stats.errors++; this.saveChat(this.channelSurface.targetFor(null, ref)); },
    });
    this.channelRuntime.running = Boolean(this.bot); this.channelRuntime.abort = new AbortController();
    this.chatTurns = this.channelRuntime.activeJobs; this.pending = this.channelRuntime.pending;
    this.channelRuntimes = new Map([[TELEGRAM_CHANNEL_ID, this.channelRuntime]]);
    this._dispatchChannel = this.channelRuntime.dispatch.bind(this.channelRuntime);
    this.channelRuntime.dispatch = ref => this.dispatch(ref);
    this.channelHost = channelStore ? new ChannelHost({ store: channelStore, surface: this.channelSurface, getConfig: () => this.config,
      adapterFactories: channelAdapterFactories, log: this.log,
      settingsFor: id => id === TELEGRAM_CHANNEL_ID ? this.telegramChannelSettings() : { ...channelStore.get(id), teammateId: DAEMON_CHANNEL_TARGET },
      onRuntime: (id, runtime) => this.channelRuntimes.set(id, runtime),
      settled: (ref, active) => { this.stats.messagesHandled++; if (active.error && !active.cancelled && !this.stopping) this.stats.errors++; this.saveChat(this.channelSurface.targetFor(null, ref)); },
    }) : null;
    if (this.channelHost) this.channelHost.runtimes.set(TELEGRAM_CHANNEL_ID, this.channelRuntime);
    if (channelStore && !this.telegramChannelSettings().enabled) { this.bot = null; adapter.bot = null; this.channelRuntime.running = false; }
  }

  stop() {
    this.stopping = true;
    this.wake?.();
    this.channelStop ||= (this.channelHost ? this.channelHost.stopAll() : Promise.all([...this.channelRuntimes.values()].map(runtime => runtime.stop()))).catch(error => this.log(`channel shutdown failed: ${error.message}`));
    // Queued turns have no work to drain. Settle their permits as cancelled;
    // active turns keep their slots until their own finally blocks release.
    for (const resolve of this.waiting.splice(0)) resolve(false);
    for (const pending of this.pending.values()) pending.settle("no");
    return this.channelStop;
  }

  /* ------------------------- conversation per chat ------------------------ */

  sessionFile(chatId) {
    const key = String(chatId);
    const name = /^-?\d+$/.test(key) ? `dm-${key}` : CHANNEL_SESSION_PREFIX + createHash('sha256').update(key).digest('hex');
    return path.join(SESSIONS_DIR, `${name}.json`);
  }

  chatAgent(chatId) {
    const key = String(chatId);
    if (this.chatAgents.has(key)) return this.chatAgents.get(key);

    const agent = new Agent({
      client: this.client,
      skillsEnabled: false,
      tool: this.tool,
      // Telegram DMs cannot surface nested-agent progress or approvals.
      config: { ...this.config, subagentsEnabled: false },
      journal: turn => recordTurn(turn, { timeZone: this.config.timeZone }),
      // A DM cannot answer a terminal prompt, so the question is forwarded to
      // Telegram and the turn parks until you reply. Read-only tools never
      // reach here. Without a bot, fall back to the configured default.
      confirm: (toolName, detail) => this.confirmFrom(key, toolName, detail),
      print: () => {},
      write: () => {},
    });
    if (this.model) agent.model = this.model;
    try {
      const saved = JSON.parse(fs.readFileSync(this.sessionFile(key), "utf8"));
      if (saved.projectId) {
        const projects = new ProjectStore(PROJECTS_FILE).load();
        if (projects.find(saved.projectId)) {
          projects.data.active = saved.projectId;
          agent.setProject(projects.promptBlock(), saved.projectId);
        }
      }
      const restored = sanitizeMessages((saved.messages || []).filter((m) => m.role !== "system"));
      agent.messages.push(...restored);
    } catch {}
    this.chatAgents.set(key, agent);
    return agent;
  }

  /* ------------------------------ approvals ------------------------------ */

  /** Approval for routine/brief work: asks the owner's chat when there is one. */
  confirmOwner(toolName, detail) {
    const chatId = this.config.telegramChatId || this.ownerFallbackChat();
    if (this.bot && chatId) return this.confirmFrom(String(chatId), toolName, detail);
    // Daemons never self-approve; routine work without a chat to ask is denied.
    return Promise.resolve(false);
  }

  ownerFallbackChat() {
    return ownerIdentity(TELEGRAM_CHANNEL_ID, this.telegramChannelSettings())?.chatId || null;
  }

  telegramChannelSettings() {
    if (this.channelStore) {
      const settings = this.channelStore.get(TELEGRAM_CHANNEL_ID);
      const explicit = own(this.channelStore.data[TELEGRAM_CHANNEL_ID] || {}, 'enabled');
      return { ...settings, enabled: this.channelStore.doctor().ok && (explicit ? settings.enabled : settings.enabled || Boolean(this.bot)), teammateId: DAEMON_CHANNEL_TARGET };
    }
    return {
      ...defaultRegistry.defaults(TELEGRAM_CHANNEL_ID),
      ...(this.config.channels?.[TELEGRAM_CHANNEL_ID] || {}),
      enabled: Boolean(this.bot),
      token: this.config.telegramBotToken || '',
      teammateId: DAEMON_CHANNEL_TARGET,
      ownerChatId: this.config.telegramChatId || '',
      allowedChatIds: this.config.telegramAllowedChatIds || this.config.telegramChatId || '',
      voiceReply: Boolean(this.config.telegramVoiceReply),
      confirmTimeout: confirmationSeconds(this.config.telegramConfirmTimeout),
    };
  }

  channelRuntimeFor(id) { return this.channelRuntimes.get(id); }

  async confirmFrom(chatId, toolName, detail) {
    if (this.stopping) return false;
    const key = String(chatId), agent = this.chatAgents.get(key);
    if (agent?.autoApprove === true) return true; // The owner's "always" reply is this chat's session grant.
    const runtime = [...this.channelRuntimes.values()].find(candidate => [...candidate.activeJobs.values()].some(job => job.target === key)) || this.channelRuntime;
    if (!this.bot && !runtime.running) return false;
    const active = [...runtime.activeJobs.values()].find(job => job.target === key);
    const ref = active?.ref || telegramEnvelope({ chatId, messageId: randomUUID(), kind: 'text' });
    const answer = await runtime.requestApproval(ref, { toolName, detail }, active);
    if (answer === 'always' && agent) agent.autoApprove = true;
    return answer === 'yes' || answer === 'always';
  }

  resolvePending(job) {
    return (this.channelRuntimes.get(job.channel || TELEGRAM_CHANNEL_ID) || this.channelRuntime).resolvePending(job.channel ? job : telegramEnvelope(job));
  }

  saveChat(chatId) {
    const agent = this.chatAgents.get(String(chatId));
    if (!agent) return;
    try {
      fs.mkdirSync(SESSIONS_DIR, { recursive: true });
      saveSession(this.sessionFile(chatId), { savedAt: new Date().toISOString(), model: agent.model, messages: agent.messages, projectId: agent.projectId, journaled: agent.journalComplete });
    } catch (err) {
      this.log(`could not save dm session: ${err.message}`);
    }
  }

  /* ------------------------------- routines ------------------------------ */

  /**
   * Queues due routines and returns immediately.
   *
   * Never await the work here: a routine that needs approval parks until you
   * answer in Telegram, and the poll that would deliver your answer lives in
   * this same loop. Blocking on it guarantees the approval times out.
   */
  dispatchRoutines() {
    if (this.stopping) return 0;
    const due = this.store.dueRoutines(this.now(), this.config.timeZone);
    let queued = 0;
    for (const routine of due) {
      if (this.runningRoutines.has(routine.id)) continue;
      this.runningRoutines.add(routine.id);
      // Claim it now so the next tick cannot double-fire while it is in flight.
      this.store.claimRoutine(routine.id, this.now().toISOString());
      this.log(`routine ${routine.id} (${describeCron(routine.cron)}) firing`);
      this.chain(`routine:${routine.id}`, () => this.executeRoutine(routine),
        () => this.runningRoutines.delete(routine.id));
      queued++;
    }
    return queued;
  }

  async executeRoutine(routine) {
    if (this.routineExecutor) {
      try { return await this.routineExecutor(routine); }
      finally { this.runningRoutines.delete(routine.id); this.stats.routinesRun++; this.routineSettled?.(routine); }
    }
    let status = "ok";
    let summary = "";
    try {
      const text = await this.runPrompt(templatePrompt(routine), { purpose: "routine", routine });
      summary = String(text || "").trim();
      if (!summary) status = "empty";
      else await this.deliver(`*${routine.name}*\n\n${summary}`, { routine });
    } catch (err) {
      status = "error";
      summary = err.message;
      this.stats.errors++;
      this.log(`routine ${routine.id} failed: ${err.message}`);
    } finally {
      this.runningRoutines.delete(routine.id);
      this.store.markRoutineRun(routine.id, {
        status,
        summary,
        at: this.now().toISOString(),
      });
      this.stats.routinesRun++;
    }
  }

  /** Dispatch and wait - used by tests and by callers that want completion. */
  async runDueRoutines() {
    const queued = this.dispatchRoutines();
    await this.drain();
    return queued;
  }

  /* -------------------------------- watches ------------------------------ */

  /** Queues due watch checks and returns immediately (same reason as routines). */
  dispatchWatches() {
    if (this.stopping) return 0;
    const due = this.store.dueWatches(this.now());
    const pending = [];
    for (const watch of due) {
      if (this.runningWatches.has(watch.id)) continue;
      this.runningWatches.add(watch.id);
      pending.push(this.chain(`watch:${watch.id}`, () => this.executeWatch(watch),
        () => this.runningWatches.delete(watch.id)));
    }
    // Once this tick's checks settle, report everything in one message. The
    // flush is not awaited by the poll loop, but shutdown still drains it.
    if (pending.length) {
      const key = Symbol("watch-alerts");
      const work = Promise.allSettled(pending)
        .then(() => this.stopping ? null : this.flushAlerts())
        .catch((err) => this.log(`alert flush failed: ${err.message}`))
        .finally(() => this.chains.delete(key));
      this.chains.set(key, work);
    }
    return due.length;
  }

  /**
   * Sends one composed message covering every change from the last check.
   * Falls back to plain text if the model is unavailable, so a change is
   * never silently dropped.
   */
  async flushAlerts() {
    if (this.flushing || (!this.pendingAlert && !this.alertQueue.length)) return null;
    this.flushing = true;
    try {
      if (!this.pendingAlert) {
        const changes = this.alertQueue.splice(0, MAX_ALERT_CHANGES);
        // Install the plain fallback before composition, so even a composition
        // error leaves a complete batch available for subsequent delivery.
        const prepared = { changes, message: renderAlertFallback(changes), mode: "fallback" };
        this.pendingAlert = prepared;
        if (this.config.watchAlertLlm !== false) {
          try {
            const prompt = buildAlertPrompt({
              username: this.config.username,
              agentName: this.config.agentName,
              changes,
              template: this.config.watchAlertPrompt,
            });
            const text = String((await this.runPrompt(prompt, { purpose: "alert", changes })) || "").trim();
            if (text) { prepared.message = text; prepared.mode = "composed"; }
          } catch (err) {
            this.log(`alert composition failed (${err.message}); sending plain text`);
          }
        }
        this.log(
          `alert (${prepared.mode}) covering ${changes.length} change(s): ${prepared.message.replace(/\s+/g, " ").slice(0, 120)}`
        );
      }
      const prepared = this.pendingAlert;
      await this.deliver(prepared.message, { watch: prepared.changes[0].watch });
      this.pendingAlert = null;
      return prepared.mode;
    } finally {
      this.flushing = false;
    }
  }

  queueAlert(change) {
    const index = this.alertQueue.findIndex(entry => entry.watch.id === change.watch.id);
    if (index !== -1) {
      const previous = this.alertQueue[index].previous;
      this.alertQueue[index] = { ...change, previous, delta: numericDelta(previous, change.value) };
      return;
    }
    if (this.alertQueue.length >= MAX_ALERT_CHANGES) {
      const dropped = this.alertQueue.shift();
      this.log(`alert backlog full; replacing oldest pending change for ${dropped.watch.id}`);
    }
    this.alertQueue.push(change);
  }

  async executeWatch(watch) {
    let result;
    try {
      result = await this.checker(watch, { cwd: process.cwd(), config: this.config });
    } catch (err) {
      result = { error: err.message };
    } finally {
      this.runningWatches.delete(watch.id);
    }
    const recorded = this.store.recordWatchCheck(watch.id, {
      value: result.value ?? null,
      text: result.text ?? null,
      error: result.error ?? null,
    });
    if (result.error) {
      this.log(`watch ${watch.id}: ${result.error}`);
      return;
    }
    if (recorded?.changed && watch.notify) {
      if (!this.store.shouldAlert(recorded.watched, this.now())) {
        this.log(`watch ${watch.id} moved but is inside its alert cooldown`);
        return;
      }
      this.stats.changesAlerted++;
      this.store.markAlerted(watch.id, this.now().toISOString());
      // Queue it: the tick reports every change in one message.
      this.queueAlert({
        watch: recorded.watched,
        previous: recorded.previous ?? null,
        value: recorded.value ?? null,
        delta: recorded.delta ?? null,
      });
    }
  }

  /** Dispatch and wait - used by tests. */
  async checkDueWatches() {
    const queued = this.dispatchWatches();
    await this.drain();
    return { checked: queued, alerted: 0 };
  }

  /* -------------------------------- inbox -------------------------------- */

  async handleJob(job, options) {
    return ChannelRuntime.prototype.handleJob.call(this.channelRuntime, job.channel ? job : telegramEnvelope(job), options);
  }

  async speakBack(chatId, text) {
    return speakChannelReply(this.channelRuntime.adapter, telegramEnvelope({ chatId }), text, this.config, this.log);
  }

  async pollInbox() {
    if (this.stopping || !this.bot || !this.telegramChannelSettings().enabled) return 0;
    const runtime = this.channelRuntime, adapter = runtime.adapter;
    adapter.bot = this.bot; adapter.offset = this.offset; adapter.offsetReady = this.offsetReady;
    const count = await adapter.tick({
      signal: runtime.abort.signal,
      receive: ref => runtime.receive(ref),
      status: status => { if (status.error) this.log(status.error); },
    });
    this.offset = adapter.offset; this.offsetReady = adapter.offsetReady;
    return count;
  }

  async cancelChatJob(job) {
    return this.channelRuntime.cancelJob(job.channel ? job : telegramEnvelope(job));
  }

  dispatch(job) {
    const ref = job.channel ? job : telegramEnvelope(job);
    const key = `chat:${ref.chatId}`;
    const work = this._dispatchChannel(ref);
    this.chains.set(key, work);
    void work.finally(() => { if (this.chains.get(key) === work) this.chains.delete(key); }).catch(() => {});
    return work;
  }

  /** Global concurrency gate for agent turns. */
  async acquire() {
    if (this.stopping) return false;
    if (this.active < this.maxConcurrent) {
      this.active++;
      return true;
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  release() {
    this.active--;
    const next = this.waiting.shift();
    if (next) {
      this.active++;
      next(true);
    }
  }

  /**
   * Serialises work per key without blocking the poll loop, and caps how many
   * keys run at once. The poll itself is never gated.
   */
  chain(key, work, cancelled = () => {}) {
    const gated = async () => {
      if (!(await this.acquire())) {
        cancelled();
        return;
      }
      try {
        // Stop may arrive after acquiring a slot but before this continuation.
        if (this.stopping) {
          cancelled();
          return;
        }
        return await work();
      } finally {
        this.release();
      }
    };
    const previous = this.chains.get(key) || Promise.resolve();
    const next = previous
      .then(gated)
      .catch((err) => {
        this.stats.errors++;
        this.log(`${key} failed: ${err.message}`);
      })
      .finally(() => {
        if (this.chains.get(key) === next) this.chains.delete(key);
      });
    this.chains.set(key, next);
    return next;
  }

  /**
   * Waits for in-flight turns, but never forever: a turn parked on an
   * approval would otherwise hold shutdown open until it times out.
   */
  async drain(timeoutMs = 10000) {
    const pending = [...this.chains.values(), ...[...this.channelRuntimes.values()].flatMap(runtime => [...runtime.inbox.chains.values()])];
    if (!pending.length) return false;
    let timer;
    try {
      const finished = await Promise.race([
        Promise.allSettled(pending).then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
          timer.unref?.();
        }),
      ]);
      if (!finished) this.log(`${this.chains.size} turn(s) still running after ${timeoutMs}ms`);
      return finished;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Start the low-priority memory sweep, but only while nothing else runs. */
  maybeConsolidate() {
    if (this.stopping || !this.consolidator?.due() || this.chains.has('consolidation') || this.active !== 0 || this.waiting.length !== 0 ||
        [...this.chains.keys()].some(key => key !== 'notifications')) return;
    const work = this.consolidator.run()
      .then(async result => {
        if (result.processed) {
          this.log(`memory: consolidated ${result.processed} transcript part(s)`);
          const { warmRecall } = await import('../../tools/personal/recall.mjs');
          void warmRecall({ config: this.config });
        }
      })
      .catch(err => { this.stats.errors++; this.log(`memory consolidation failed: ${err.message}`); })
      .finally(() => this.chains.delete('consolidation'));
    this.chains.set('consolidation', work);
  }

  /** One pass of everything. Exposed so tests can step the loop deterministically. */
  async tickOnce() {
    if (this.stopping) return { routines: 0, checked: 0, messages: 0 };
    // Re-read state first: routines and watches can be added from the REPL or
    // by the agent itself while this daemon is already running.
    try {
      this.store.load();
    } catch (err) {
      this.log(`could not reload state: ${err.message}`);
    }
    if (this.routinesOnly) {
      this.maybeConsolidate();
      return { routines: this.dispatchRoutines(), checked: 0, messages: 0 };
    }
    // Bring MCP connections in line with the store, so `/mcp add` in another
    // window reaches a running daemon without a restart. Same reasoning as
    // reloading routines and watches above.
    if (this.mcp) {
      try {
        await this.mcp.reconcile(new McpStore(MCP_FILE).load());
        if (this.config.composioApiKey || this.config.composioBrokerUrl) {
          await this.mcp.ensureComposio(this.config, new ComposioStore(COMPOSIO_FILE).load());
        }
      } catch (err) {
        this.log(`mcp reconcile failed: ${err.message}`);
      }
    }

    const routines = this.dispatchRoutines();
    const checked = this.dispatchWatches();
    if (!checked && (this.pendingAlert || this.alertQueue.length) && !this.flushing && !this.chains.has('alert-retry')) {
      this.chain('alert-retry', () => this.flushAlerts());
    }
    // Receive interactive work before deciding whether maintenance can start.
    const messages = await this.pollInbox();
    this.maybeConsolidate();
    if (!this.stopping && this.flushNotifications && !this.chains.has('notifications')) {
      const work = Promise.resolve().then(this.flushNotifications)
        .catch(err => this.log(`notification flush failed: ${err.message}`))
        .finally(() => this.chains.delete('notifications'));
      this.chains.set('notifications', work);
    }
    // Only the poll is awaited: it is the sleep, and it must keep running so a
    // Telegram approval can be received while a routine is parked.
    return { routines, checked, messages };
  }

  async run() {
    if (this.channelHost) {
      for (const manifest of this.channelHost.registry.list()) {
        if (this.stopping) break;
        if (manifest.id === TELEGRAM_CHANNEL_ID || !this.channelHost.settingsFor(manifest.id).enabled) continue;
        const runtime = await this.channelHost.runtime(manifest.id);
        if (this.stopping) break;
        await runtime.start();
      }
    }
    if (this.stopping) { await this.channelStop; return; }
    if (!this.bot) {
      this.log("no TELEGRAM_BOT_TOKEN: running schedules and watches with configured notification fallbacks");
    } else {
      try {
        const me = await this.bot.whoami();
        this.log(`telegram: @${me.username} - inbox open`);
      } catch (err) {
        this.log(`telegram login failed: ${err.message}`);
        this.bot = null;
      }
    }

    this.log(
      `daemon up - ${this.store.routines.length} routine(s), ${this.store.watches.length} watch(es), tick ${Math.round(this.tickMs / 1000)}s`
    );

    while (!this.stopping) {
      let result = null;
      try {
        result = await this.tickOnce();
      } catch (err) {
        this.stats.errors++;
        this.log(`tick failed: ${err.message}`);
      }

      if (this.stopping) break;
      // A Telegram long-poll already waits ~25s; otherwise sleep the tick.
      if (!this.bot) await this.pause(this.tickMs);
      else if (result && result.routines === 0 && result.checked === 0 && result.messages === 0) {
        await this.pause(2000);
      }
    }
    this.log("waiting for in-flight turns to finish");
    await this.drain();
    if (this.flushNotifications) await this.flushNotifications();
    for (const chatId of this.chatAgents.keys()) this.saveChat(chatId);
    this.log(`daemon stopping - ${JSON.stringify(this.stats)}`);
  }

  /** A tick delay that stop() can wake immediately. */
  pause(ms) {
    if (this.stopping) return Promise.resolve();
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer);
        if (this.wake === wake) this.wake = null;
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.wake = wake;
    });
  }
}
