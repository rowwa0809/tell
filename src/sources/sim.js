// sim.js
// Developer simulator (TELL_SIM=1 or ?sim=1). Generates synthetic signals so
// the game can be built and tested without a camera or API credits. The UI
// shows a permanent "SIMULATED SIGNALS" banner whenever this source is used.
// Never record the demo video with it.

import { Synth } from './synth.js';
import { makeRng } from '../core/rng.js';

export class SimSource {
  constructor({ store, seed = Date.now(), on = {} }) {
    this.kind = 'sim';
    this.store = store;
    this.on = on;
    this.seed = seed;
    this.available = { pulse: true, breath: true, blink: true, face: true };
    this.timer = null;
    this.synth = null;
    this.lagMs = 250; // pretend processing latency, like the real pipeline
  }

  async start() {
    const now = Date.now();
    // Pre-warm 15 s of history so the pulse window is already full.
    this.synth = new Synth(this.store, { t0: now - 15_000, rng: makeRng(this.seed) });
    this.synth.advanceTo(now - this.lagMs);
    this.on.validation?.(0, 'Simulated face in frame');
    this.timer = setInterval(() => {
      const before = this.store.latestT;
      this.synth.advanceTo(Date.now() - this.lagMs);
      if (this.store.latestT > before) this.on.metrics?.({ pulse: 1, breath: 1, blink: 1, face: 1 });
      const lost = this.synth.active('faceLost', Date.now() - this.lagMs);
      if (lost !== this.wasLost) {
        this.on.validation?.(lost ? 1 : 0, lost ? 'Simulated: no face found' : 'Simulated face in frame');
        this.wasLost = lost;
      }
    }, 100);
    return { ok: true, available: { ...this.available }, ladder: 'sim' };
  }

  // Dev hotkeys: fake a tell starting now.
  inject(type) {
    if (!this.synth) return;
    const t = Date.now();
    const presets = {
      pulse: { amount: 25, dur: 9000 },
      blinks: { count: 7, dur: 3500 },
      hold: { dur: 6000 },
      smile: { dur: 1200 },
      faceLost: { dur: 4500 },
    };
    // The pulse surge starts a little in the past, like a reaction to the card.
    this.synth.addEvent(type, type === 'pulse' ? t - 2500 : t, presets[type] || {});
  }

  isRunning() { return !!this.timer; }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  destroy() { this.stop(); }
}

export class NoCameraSource {
  constructor() {
    this.kind = 'none';
    this.available = { pulse: false, breath: false, blink: false, face: false };
  }
  async start() { return { ok: true, available: { ...this.available }, ladder: 'none' }; }
  isRunning() { return false; }
  async stop() {}
  destroy() {}
}
