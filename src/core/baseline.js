// baseline.js
// Learns what "calm" looks like for this player from a sit-still stretch.

import { QUALITY, TIMING } from './levels.js';
import {
  median, mean, detrendedStd, blinkEvents, coverage, stableShare, badFrameShare,
} from './signals.js';

export const PULSE_VALID_RANGE = [40, 110]; // SmartSpectra model card operating range

export function goodPulse(samples, { useStable = true, minConf = QUALITY.pulseMinConfidence } = {}) {
  return samples.filter((s) =>
    Number.isFinite(s.v) &&
    s.v >= PULSE_VALID_RANGE[0] && s.v <= PULSE_VALID_RANGE[1] &&
    (s.conf ?? 0) >= minConf &&
    (!useStable || s.stable !== false));
}

export function computeBaseline(store, t0, t1, available = {}) {
  const spanMs = t1 - t0;
  const out = {
    t0, t1,
    gating: { pulse: true, blink: true, face: true },
    pulse: { ok: false },
    blink: { ok: false },
    breath: { ok: false },
    face: { ok: false },
    badShare: badFrameShare(store, t0, t1),
  };

  // Pulse ------------------------------------------------------------------
  if (available.pulse !== false) {
    const raw = store.range('pulse', t0, t1);
    out.gating.pulse = stableShare(raw) >= QUALITY.stableShareForGating;
    const good = goodPulse(raw, { useStable: out.gating.pulse });
    if (good.length >= 3) {
      const vals = good.map((s) => s.v);
      out.pulse = { ok: true, bpm: median(vals), n: good.length };
    } else {
      out.pulse = { ok: false, n: good.length, reason: raw.length ? 'low confidence' : 'no samples' };
    }
  }

  // Blinks -------------------------------------------------------------------
  if (available.blink !== false) {
    const raw = store.range('blink', t0, t1);
    out.gating.blink = stableShare(raw) >= QUALITY.stableShareForGating;
    const cov = coverage(raw, t0, t1, { useStable: out.gating.blink });
    const events = blinkEvents(raw, { debounceMs: QUALITY.blinkDebounceMs, useStable: out.gating.blink });
    if (cov >= 0.5) {
      const coveredSec = (cov * spanMs) / 1000;
      // Clamp to a plausible range so one odd baseline can't make the bot absurd.
      const perSec = clamp(events.length / coveredSec, 0.08, 1.2);
      out.blink = { ok: true, perSec, perMin: perSec * 60, count: events.length, coverage: cov };
    } else {
      out.blink = { ok: false, coverage: cov, reason: raw.length ? 'face not tracked' : 'no samples' };
    }
  }

  // Breathing ------------------------------------------------------------------
  if (available.breath !== false) {
    const win = TIMING.readWindowMs;
    const spreads = [];
    for (let a = t0; a + win <= t1; a += 1000) {
      const s = store.range('breath', a, a + win);
      if (s.length >= QUALITY.minBreathSamples && s[s.length - 1].t - s[0].t >= QUALITY.minBreathSpanMs) {
        const sd = detrendedStd(s);
        if (Number.isFinite(sd)) spreads.push(sd);
      }
    }
    const spread = median(spreads);
    if (spreads.length >= 3 && spread > 0) {
      out.breath = { ok: true, spread, windows: spreads.length };
    } else {
      out.breath = { ok: false, windows: spreads.length, reason: 'not enough breathing trace' };
    }
  }

  // Face (smile / surprise) ----------------------------------------------------
  if (available.face !== false) {
    const raw = store.range('face', t0, t1);
    out.gating.face = stableShare(raw) >= QUALITY.stableShareForGating;
    const use = out.gating.face ? raw.filter((s) => s.stable !== false) : raw;
    if (use.length >= 10) {
      out.face = {
        ok: true,
        happy: mean(use.map((s) => s.happy || 0)),
        surprise: mean(use.map((s) => s.surprise || 0)),
        n: use.length,
      };
    } else {
      out.face = { ok: false, n: use.length, reason: raw.length ? 'face not tracked' : 'no samples' };
    }
  }

  out.readableChannels = ['pulse', 'blink', 'breath', 'face'].filter((c) => out[c].ok);
  return out;
}

// Blend a short re-settle baseline into the existing one (used between levels,
// so a player who has warmed up isn't read as nervous for the rest of the game).
export function blendBaseline(prev, next, weight = 0.5) {
  const merged = { ...prev, gating: prev.gating, t1: next.t1 };
  if (next.pulse.ok && prev.pulse.ok) {
    merged.pulse = { ...prev.pulse, bpm: prev.pulse.bpm * (1 - weight) + next.pulse.bpm * weight };
  } else if (next.pulse.ok) merged.pulse = next.pulse;
  if (next.blink.ok && prev.blink.ok) {
    merged.blink = { ...prev.blink, perSec: prev.blink.perSec * (1 - weight) + next.blink.perSec * weight };
    merged.blink.perMin = merged.blink.perSec * 60;
  } else if (next.blink.ok) merged.blink = next.blink;
  if (next.breath.ok && prev.breath.ok) {
    merged.breath = { ...prev.breath, spread: prev.breath.spread * (1 - weight) + next.breath.spread * weight };
  } else if (next.breath.ok) merged.breath = next.breath;
  if (next.face.ok && prev.face.ok) {
    merged.face = {
      ...prev.face,
      happy: prev.face.happy * (1 - weight) + next.face.happy * weight,
      surprise: prev.face.surprise * (1 - weight) + next.face.surprise * weight,
    };
  } else if (next.face.ok) merged.face = next.face;
  merged.readableChannels = ['pulse', 'blink', 'breath', 'face'].filter((c) => merged[c].ok);
  return merged;
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}
