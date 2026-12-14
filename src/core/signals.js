// signals.js
// In-memory time series for the signals Tell reads. Nothing here is ever
// written to disk or sent anywhere. Times are wall-clock milliseconds.
//
// Channels and their sample shapes:
//   pulse  { t, v, conf, stable }      v = pulse rate in bpm (12 s average)
//   breath { t, v }                    v = chest breathing trace, arbitrary units
//   blink  { t, d, stable }            d = eyes closed in this frame
//   face   { t, happy, surprise, stable }  0-100 confidence per expression
//   valid  { t, code }                 SmartSpectra ValidationCode changes

export const CHANNELS = ['pulse', 'breath', 'blink', 'face', 'valid'];

// ValidationCode values that mean "nothing in this stretch is readable".
// Camera tuning (10) is excluded: it only happens at startup.
export const BAD_FRAME_CODES = new Set([1, 2, 12, 13, 14, 17]);
// 1 NoFaceFound, 2 MultipleFaces, 12 ExcessiveMotion, 13 FaceTooClose,
// 14 FaceTooFar, 17 FaceNotForward

export class SignalStore {
  constructor({ maxAgeMs = 180_000 } = {}) {
    this.maxAgeMs = maxAgeMs;
    this.clear();
  }

  clear() {
    this.series = Object.fromEntries(CHANNELS.map((c) => [c, []]));
    this.latestT = 0;
  }

  push(channel, sample) {
    const arr = this.series[channel];
    if (!arr || !Number.isFinite(sample.t)) return;
    const n = arr.length;
    if (n === 0 || sample.t > arr[n - 1].t) {
      arr.push(sample);
    } else if (sample.t === arr[n - 1].t) {
      arr[n - 1] = sample; // same timestamp twice: keep the newer copy
    } else {
      // Rare out-of-order sample: insert in place.
      let i = n - 1;
      while (i >= 0 && arr[i].t > sample.t) i--;
      if (i >= 0 && arr[i].t === sample.t) arr[i] = sample;
      else arr.splice(i + 1, 0, sample);
    }
    if (channel !== 'valid' && sample.t > this.latestT) this.latestT = sample.t;
  }

  // Samples with t0 <= t < t1.
  range(channel, t0, t1) {
    const arr = this.series[channel] || [];
    let lo = lowerBound(arr, t0);
    const out = [];
    for (; lo < arr.length && arr[lo].t < t1; lo++) out.push(arr[lo]);
    return out;
  }

  // Last sample strictly before t (useful for step-function channels).
  before(channel, t) {
    const arr = this.series[channel] || [];
    const i = lowerBound(arr, t) - 1;
    return i >= 0 ? arr[i] : null;
  }

  last(channel) {
    const arr = this.series[channel] || [];
    return arr.length ? arr[arr.length - 1] : null;
  }

  count(channel) {
    return (this.series[channel] || []).length;
  }

  prune(nowMs) {
    const cutoff = nowMs - this.maxAgeMs;
    for (const c of CHANNELS) {
      const arr = this.series[c];
      const i = lowerBound(arr, cutoff);
      // keep one sample before the cutoff for step-function lookups
      if (i > 1) arr.splice(0, i - 1);
    }
  }

  // A copy of every channel between t0 and t1, for the hand replay.
  snapshot(t0, t1) {
    const snap = {};
    for (const c of CHANNELS) snap[c] = this.range(c, t0, t1).map((s) => ({ ...s }));
    const v = this.before('valid', t0);
    if (v) snap.valid.unshift({ ...v, t: t0 });
    return snap;
  }
}

function lowerBound(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// ---- small stats helpers -------------------------------------------------

export function mean(xs) {
  if (!xs.length) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

export function median(xs) {
  if (!xs.length) return NaN;
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Standard deviation after removing a straight-line trend, so a slow drift
// in the breathing trace doesn't look like a big breath.
export function detrendedStd(samples) {
  const n = samples.length;
  if (n < 3) return NaN;
  const t0 = samples[0].t;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const s of samples) {
    const x = (s.t - t0) / 1000;
    sx += x; sy += s.v; sxx += x * x; sxy += x * s.v;
  }
  const den = n * sxx - sx * sx;
  const slope = den === 0 ? 0 : (n * sxy - sx * sy) / den;
  const icpt = (sy - slope * sx) / n;
  let ss = 0;
  for (const s of samples) {
    const r = s.v - (icpt + slope * ((s.t - t0) / 1000));
    ss += r * r;
  }
  return Math.sqrt(ss / n);
}

// Blink events from per-frame eyes-closed samples: a blink is an
// open -> closed transition, debounced.
export function blinkEvents(samples, { debounceMs = 200, useStable = true } = {}) {
  const events = [];
  let prev = false;
  let lastEdge = -Infinity;
  for (const s of samples) {
    if (useStable && s.stable === false) continue; // unreliable frame: skip it
    if (s.d && !prev && s.t - lastEdge >= debounceMs) {
      events.push(s.t);
      lastEdge = s.t;
    }
    if (s.d) lastEdge = Math.max(lastEdge, s.t);
    prev = !!s.d;
  }
  return events;
}

// How much of [t0, t1) is covered by usable samples, as a share of the span.
// A sample "covers" the time until the next sample, capped at maxGapMs.
export function coverage(samples, t0, t1, { maxGapMs = 500, useStable = true } = {}) {
  const span = t1 - t0;
  if (span <= 0 || samples.length === 0) return 0;
  let covered = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (useStable && s.stable === false) continue;
    const next = i + 1 < samples.length ? samples[i + 1].t : t1;
    covered += Math.max(0, Math.min(next, t1, s.t + maxGapMs) - Math.max(s.t, t0));
  }
  return Math.min(1, covered / span);
}

// Share of [t0, t1) during which the SDK reported a bad-frame code.
// Validation codes arrive as changes, so treat them as a step function.
export function badFrameShare(store, t0, t1) {
  const span = t1 - t0;
  if (span <= 0) return 0;
  const steps = store.range('valid', t0, t1);
  const first = store.before('valid', t0);
  let cur = first ? first.code : null;
  let curT = t0;
  let bad = 0;
  for (const s of steps) {
    if (cur !== null && BAD_FRAME_CODES.has(cur)) bad += s.t - curT;
    cur = s.code;
    curT = s.t;
  }
  if (cur !== null && BAD_FRAME_CODES.has(cur)) bad += t1 - curT;
  return bad / span;
}

// Which share of a channel's samples carry stable=true.
export function stableShare(samples) {
  if (!samples.length) return 0;
  let n = 0;
  for (const s of samples) if (s.stable) n++;
  return n / samples.length;
}
