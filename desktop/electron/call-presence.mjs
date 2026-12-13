// Where Krish is right now, used only to route an alert: a card at the laptop,
// a card or a ring on the phone when away. A transition never cancels a call.

const SAMPLE_MS = 60_000; // Milliseconds between idle/focus samples.
const AWAY_IDLE_S = 600; // Ten quiet minutes count as away when unlocked.
const PRESENT_IDLE_S = 120; // Back at the keyboard within two minutes.

export class CallPresence {
  constructor({ powerMonitor = null, focused = () => false, idleSeconds = null, sampleMs = SAMPLE_MS, awayIdleS = AWAY_IDLE_S, presentIdleS = PRESENT_IDLE_S } = {}) {
    this.focused = focused;
    this.idleSeconds = idleSeconds || (() => powerMonitor?.getSystemIdleTime?.() ?? 0);
    this.sampleMs = sampleMs; this.awayIdleS = awayIdleS; this.presentIdleS = presentIdleS;
    this.state = 'present'; this.locked = false; this.awayStreak = 0; this.timer = null; this.listeners = new Set();
  }

  on(listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.sample(), this.sampleMs);
    this.timer.unref?.();
    this.sample();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  setLocked(locked) { this.locked = locked === true; this.sample(); }

  sample() {
    const idle = Number(this.idleSeconds()) || 0;
    if (this.state === 'away') {
      if (!this.locked && idle < this.presentIdleS) this.#set('present');
      return;
    }
    // Being in another window is not being away: activity keeps idle low.
    this.awayStreak = this.locked || idle >= this.awayIdleS ? this.awayStreak + 1 : 0;
    // A locked screen is conclusive immediately; idle/focus needs two samples.
    if (this.locked || this.awayStreak >= 2) this.#set('away');
  }

  #set(state) {
    if (state === this.state) return;
    this.state = state; this.awayStreak = 0;
    for (const listener of this.listeners) { try { listener(state); } catch { /* One listener never blocks routing. */ } }
  }
}
