// ingest.js
// Turns one decoded SmartSpectra Metrics payload into samples in the store.
// Kept separate from the SDK wrapper so it can be unit tested without a camera.

export const EXPRESSION = { HAPPY: 5, SURPRISE: 8 };

export function tsToMs(ts) {
  if (ts == null) return NaN;
  if (typeof ts === 'number') return ts / 1000;
  if (typeof ts === 'bigint') return Number(ts) / 1000;
  if (typeof ts.toNumber === 'function') return ts.toNumber() / 1000; // protobufjs Long
  return Number(ts) / 1000;
}

// The SDK stamps frames with wall-clock epoch microseconds. If a build ever
// used a different clock, measure the offset once and apply it everywhere.
export class Clock {
  constructor() { this.offsetMs = null; }
  map(tMs, nowMs = Date.now()) {
    if (!Number.isFinite(tMs)) return NaN;
    if (this.offsetMs === null) {
      this.offsetMs = Math.abs(nowMs - tMs) > 30_000 ? nowMs - tMs : 0;
    }
    return tMs + this.offsetMs;
  }
}

function scoreOf(scores, type, name) {
  if (!Array.isArray(scores)) return 0;
  const hit = scores.find((s) => s.type === type || s.type === name);
  return hit ? Number(hit.confidence) || 0 : 0;
}

// Returns how many samples were added per channel (handy for status pills).
export function ingestMetrics(store, m, clock = new Clock(), nowMs = Date.now()) {
  const added = { pulse: 0, breath: 0, blink: 0, face: 0 };
  if (!m || typeof m !== 'object') return added;

  for (const s of m.cardio?.pulseRate || []) {
    const t = clock.map(tsToMs(s.timestamp), nowMs);
    if (!Number.isFinite(t)) continue;
    store.push('pulse', { t, v: Number(s.value), conf: Number(s.confidence) || 0, stable: !!s.stable });
    added.pulse++;
  }
  for (const s of m.breathing?.upperTrace || []) {
    const t = clock.map(tsToMs(s.timestamp), nowMs);
    if (!Number.isFinite(t)) continue;
    store.push('breath', { t, v: Number(s.value) });
    added.breath++;
  }
  for (const s of m.face?.blinking || []) {
    const t = clock.map(tsToMs(s.timestamp), nowMs);
    if (!Number.isFinite(t)) continue;
    store.push('blink', { t, d: !!s.detected, stable: !!s.stable });
    added.blink++;
  }
  for (const s of m.face?.expression || []) {
    const t = clock.map(tsToMs(s.timestamp), nowMs);
    if (!Number.isFinite(t)) continue;
    store.push('face', {
      t,
      happy: scoreOf(s.scores, EXPRESSION.HAPPY, 'HAPPY'),
      surprise: scoreOf(s.scores, EXPRESSION.SURPRISE, 'SURPRISE'),
      stable: !!s.stable,
    });
    added.face++;
  }
  return added;
}
