// synth.js
// A synthetic signal generator. Used ONLY by the unit tests and by the
// developer simulator (TELL_SIM=1), which is labelled on screen as simulated.
// It is never used when a real camera session is running.

const TWO_PI = Math.PI * 2;

export class Synth {
  constructor(store, opts = {}) {
    this.store = store;
    this.rng = opts.rng || Math.random;
    this.fps = opts.fps ?? 30;
    this.pulseHz = opts.pulseHz ?? 2;
    this.baseBpm = opts.baseBpm ?? 72;
    this.breathPeriodS = opts.breathPeriodS ?? 4.2;
    this.breathAmp = opts.breathAmp ?? 1.0;
    this.blinkPerSec = opts.blinkPerSec ?? 0.28;
    this.channels = { pulse: true, breath: true, blink: true, face: true, ...(opts.channels || {}) };
    this.startT = opts.t0 ?? Date.now();
    this.t = this.startT;
    this.events = [];
    this.hrHistory = []; // [t, hr] at 10 Hz for the 12 s average
    this.nextHrT = this.startT;
    this.nextFrameT = this.startT;
    this.nextPulseT = this.startT;
    this.nextBlinkT = this.startT + this.expo(this.blinkPerSec);
    this.blinks = []; // [start, end]
    this.lastValid = null;
  }

  expo(rate) {
    return (-Math.log(1 - this.rng()) / rate) * 1000;
  }

  noise(scale) {
    return (this.rng() - 0.5) * 2 * scale;
  }

  // type: 'pulse' | 'blinks' | 'hold' | 'gulp' | 'smile' | 'surprise' | 'faceLost'
  addEvent(type, t, opts = {}) {
    const ev = { type, t, dur: opts.dur ?? 3000, amount: opts.amount ?? 12, count: opts.count ?? 4 };
    this.events.push(ev);
    if (type === 'blinks') {
      for (let i = 0; i < ev.count; i++) {
        const s = t + (i + 0.3) * (ev.dur / ev.count);
        this.blinks.push([s, s + 160]);
      }
    }
    return ev;
  }

  active(type, t) {
    return this.events.find((e) => e.type === type && t >= e.t && t < e.t + e.dur);
  }

  instantHr(t) {
    let hr = this.baseBpm + 1.5 * Math.sin((TWO_PI * (t - this.startT)) / 30_000);
    for (const e of this.events) {
      if (e.type !== 'pulse' || t < e.t) continue;
      const dt = t - e.t;
      const rampUp = Math.min(1, dt / 1500);
      const decay = dt > e.dur ? Math.exp(-(dt - e.dur) / 5000) : 1;
      hr += e.amount * rampUp * decay;
    }
    return hr + this.noise(0.8);
  }

  advanceTo(tEnd) {
    const st = this.store;
    while (this.nextHrT <= tEnd) {
      this.hrHistory.push([this.nextHrT, this.instantHr(this.nextHrT)]);
      this.nextHrT += 100;
    }
    const cutoff = tEnd - 13_000;
    while (this.hrHistory.length && this.hrHistory[0][0] < cutoff) this.hrHistory.shift();

    while (this.nextBlinkT <= tEnd) {
      this.blinks.push([this.nextBlinkT, this.nextBlinkT + 150]);
      this.nextBlinkT += Math.max(400, this.expo(this.blinkPerSec));
    }

    while (this.nextFrameT <= tEnd) {
      const t = this.nextFrameT;
      const lost = !!this.active('faceLost', t);
      const code = lost ? 1 : 0;
      if (code !== this.lastValid) {
        st.push('valid', { t, code });
        this.lastValid = code;
      }
      if (this.channels.breath) {
        let amp = this.breathAmp;
        if (this.active('gulp', t)) amp *= 3.5;
        const phaseAt = (tt) => (TWO_PI * (tt - this.startT)) / (this.breathPeriodS * 1000);
        const hold = this.active('hold', t);
        // A held breath freezes the chest where it was, rather than dropping to zero.
        const v = lost ? this.noise(3)
          : hold ? amp * Math.sin(phaseAt(hold.t)) + this.noise(0.05)
            : amp * Math.sin(phaseAt(t)) + this.noise(0.05);
        st.push('breath', { t, v });
      }
      if (this.channels.blink && !lost) {
        const d = this.blinks.some(([a, b]) => t >= a && t < b);
        st.push('blink', { t, d, stable: true });
      }
      if (this.channels.face && !lost) {
        const smile = this.active('smile', t);
        const surprise = this.active('surprise', t);
        st.push('face', {
          t,
          happy: smile ? 85 + this.noise(5) : Math.max(0, 6 + this.noise(4)),
          surprise: surprise ? 80 + this.noise(5) : Math.max(0, 3 + this.noise(2)),
          stable: true,
        });
      }
      this.nextFrameT += 1000 / this.fps;
    }

    while (this.nextPulseT <= tEnd) {
      const t = this.nextPulseT;
      if (this.channels.pulse) {
        const win = this.hrHistory.filter(([ht]) => ht > t - 12_000 && ht <= t);
        if (win.length) {
          const v = win.reduce((a, [, hr]) => a + hr, 0) / win.length;
          const age = t - this.startT;
          const lost = !!this.active('faceLost', t);
          const conf = lost ? 5 : Math.min(85, (age / 12_000) * 85);
          st.push('pulse', { t, v, conf, stable: !lost && age > 12_000 });
        }
      }
      this.nextPulseT += 1000 / this.pulseHz;
    }
    this.t = tEnd;
  }
}
