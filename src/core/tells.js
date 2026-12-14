// tells.js
// The bot's whole brain. After you announce, it compares the read window to
// your own baseline with four plain rules. No model, no AI service: the same
// rules are printed in the README and shown in the replay.

import { QUALITY, TIMING, GUESS } from './levels.js';
import { goodPulse } from './baseline.js';
import { mean, detrendedStd, blinkEvents, coverage, badFrameShare } from './signals.js';

export const TELL_LABELS = {
  pulse: 'Pulse jump',
  blink: 'Blink burst',
  breath: 'Breath change',
  face: 'Face flicker',
};

// times: { dealT, announceT }   (wall-clock ms)
// available: which channels the signal source can produce at all
export function readHand(store, baseline, level, times, available = {}) {
  const announceT = times.announceT;
  const windowEnd = announceT + TIMING.readWindowMs;
  const dealT = times.dealT ?? announceT;
  const result = {
    announceT, windowEnd, dealT,
    badShare: badFrameShare(store, announceT, windowEnd),
    channels: {},
    fired: [],
    readable: false,
  };
  const framesBad = result.badShare > QUALITY.maxBadFrameShare;

  result.channels.pulse = readPulse(store, baseline, level, dealT, windowEnd, available.pulse !== false);
  result.channels.blink = readBlinks(store, baseline, level, announceT, windowEnd, available.blink !== false);
  result.channels.breath = readBreath(store, baseline, level, announceT, windowEnd, available.breath !== false);
  result.channels.face = readFace(store, baseline, level, announceT, windowEnd, available.face !== false);

  for (const [name, ch] of Object.entries(result.channels)) {
    if (framesBad && ch.readable) {
      ch.readable = false;
      ch.fired = false;
      ch.reason = 'face lost or moving';
    }
    if (ch.readable) result.readable = true;
    if (ch.readable && ch.fired) result.fired.push(name);
  }
  return result;
}

function readPulse(store, baseline, level, dealT, windowEnd, available) {
  const ch = { enabled: available && !!baseline?.pulse?.ok, readable: false, fired: false, threshold: level.pulseRise };
  if (!available) return { ...ch, reason: 'not available' };
  if (!baseline?.pulse?.ok) return { ...ch, reason: 'no pulse baseline' };
  const useStable = baseline.gating?.pulse !== false;
  let refSamples = goodPulse(store.range('pulse', dealT - TIMING.preDealRefMs, dealT), { useStable });
  if (!refSamples.length) {
    // Fall back to the most recent good sample in the 4 s before the deal.
    const wider = goodPulse(store.range('pulse', dealT - 4000, dealT), { useStable });
    if (wider.length) refSamples = [wider[wider.length - 1]];
  }
  const nowSamples = goodPulse(store.range('pulse', windowEnd - TIMING.pulseEndMs, windowEnd), { useStable });
  if (!refSamples.length || !nowSamples.length) return { ...ch, reason: 'pulse dropped out' };
  const ref = mean(refSamples.map((s) => s.v));
  const now = mean(nowSamples.map((s) => s.v));
  const rise = now - ref;
  return {
    ...ch,
    readable: true,
    fired: rise >= level.pulseRise,
    ref, now, value: rise,
    resting: baseline.pulse.bpm,
  };
}

function readBlinks(store, baseline, level, announceT, windowEnd, available) {
  const ch = { enabled: available && !!baseline?.blink?.ok, readable: false, fired: false };
  if (!available) return { ...ch, reason: 'not available' };
  if (!baseline?.blink?.ok) return { ...ch, reason: 'no blink baseline' };
  const useStable = baseline.gating?.blink !== false;
  const samples = store.range('blink', announceT, windowEnd);
  const cov = coverage(samples, announceT, windowEnd, { useStable });
  if (cov < QUALITY.minBlinkCoverage) return { ...ch, coverage: cov, reason: 'eyes not tracked' };
  const events = blinkEvents(samples, { debounceMs: QUALITY.blinkDebounceMs, useStable });
  const expected = baseline.blink.perSec * (TIMING.readWindowMs / 1000) * cov;
  const threshold = Math.max(level.blinkMin, poissonThreshold(expected, 1 / level.blinkOdds));
  return {
    ...ch,
    readable: true,
    fired: events.length >= threshold,
    value: events.length,
    expected,
    threshold,
    events,
    coverage: cov,
  };
}

function readBreath(store, baseline, level, announceT, windowEnd, available) {
  const ch = {
    enabled: available && !!baseline?.breath?.ok, readable: false, fired: false,
    low: level.breathLow, high: level.breathHigh,
  };
  if (!available) return { ...ch, reason: 'not available' };
  if (!baseline?.breath?.ok) return { ...ch, reason: 'no breathing baseline' };
  const samples = store.range('breath', announceT, windowEnd);
  if (samples.length < QUALITY.minBreathSamples ||
      samples[samples.length - 1].t - samples[0].t < QUALITY.minBreathSpanMs) {
    return { ...ch, reason: 'breathing trace dropped out' };
  }
  const ratio = detrendedStd(samples) / baseline.breath.spread;
  if (!Number.isFinite(ratio)) return { ...ch, reason: 'breathing trace dropped out' };
  const kind = ratio < level.breathLow ? 'held' : ratio > level.breathHigh ? 'gulp' : null;
  return { ...ch, readable: true, fired: kind !== null, value: ratio, kind };
}

function readFace(store, baseline, level, announceT, windowEnd, available) {
  const watched = !!level.face;
  const ch = { enabled: watched && available && !!baseline?.face?.ok, readable: false, fired: false, watched };
  if (!watched) return { ...ch, reason: 'not watched at this level' };
  if (!available) return { ...ch, reason: 'not available' };
  if (!baseline?.face?.ok) return { ...ch, reason: 'no face baseline' };
  const useStable = baseline.gating?.face !== false;
  const samples = store.range('face', announceT, windowEnd).filter((s) => !useStable || s.stable !== false);
  if (samples.length < QUALITY.minFaceSamples) return { ...ch, reason: 'face not tracked' };
  const happyPeak = Math.max(...samples.map((s) => s.happy || 0));
  const surprisePeak = Math.max(...samples.map((s) => s.surprise || 0));
  const { rise, min } = level.face;
  const smile = happyPeak >= min && happyPeak - baseline.face.happy >= rise;
  const surprise = surprisePeak >= min && surprisePeak - baseline.face.surprise >= rise;
  return {
    ...ch,
    readable: true,
    fired: smile || surprise,
    kind: smile ? 'smile' : surprise ? 'surprise' : null,
    value: { happyPeak, surprisePeak },
    threshold: { rise, min },
  };
}

// Smallest k such that a calm player blinking at their usual rate (lambda per
// window, treated as random) would blink k or more times with probability <= alpha.
export function poissonThreshold(lambda, alpha) {
  if (!(lambda > 0)) return 1;
  let p = Math.exp(-lambda); // P(X = 0)
  let cdf = p;
  let k = 0;
  while (1 - cdf > alpha && k < 60) {
    k++;
    p *= lambda / k;
    cdf += p;
  }
  return k + 1; // P(X >= k+1) = 1 - cdf <= alpha
}

// mode: 'camera' | 'none'
export function decide(read, rng, mode = 'camera') {
  if (mode === 'none') {
    return { call: rng() < GUESS.noCameraCallChance, reason: 'nocamera', fired: [] };
  }
  if (!read || !read.readable) {
    return { call: rng() < GUESS.unreadableCallChance, reason: 'unreadable', fired: [] };
  }
  if (read.fired.length) return { call: true, reason: 'tell', fired: [...read.fired] };
  return { call: false, reason: 'calm', fired: [] };
}

// One plain sentence per channel, for the replay.
export function describeChannel(name, ch) {
  if (!ch.readable) {
    if (name === 'face' && !ch.watched) return 'Not watched until level 3.';
    return `No read: ${ch.reason || 'signal unstable'}.`;
  }
  switch (name) {
    case 'pulse': {
      const sign = ch.value >= 0 ? '+' : '';
      return `${Math.round(ch.ref)} → ${Math.round(ch.now)} bpm (${sign}${ch.value.toFixed(1)}). ` +
        `Tell at +${ch.threshold}.`;
    }
    case 'blink': {
      const usual = ch.expected < 1 ? 'under 1' : `about ${Math.round(ch.expected)}`;
      return `${ch.value} blink${ch.value === 1 ? '' : 's'} in 5 s (you usually do ${usual}). ` +
        `Tell at ${ch.threshold}.`;
    }
    case 'breath': {
      const pct = Math.round(ch.value * 100);
      if (ch.kind === 'held') return `Breathing went flat: ${pct}% of your usual movement.`;
      if (ch.kind === 'gulp') return `Big breath: ${pct}% of your usual movement.`;
      return `Steady: ${pct}% of your usual movement.`;
    }
    case 'face': {
      if (ch.kind === 'smile') return `A flash of a smile (${Math.round(ch.value.happyPeak)}%).`;
      if (ch.kind === 'surprise') return `A flash of surprise (${Math.round(ch.value.surprisePeak)}%).`;
      return 'Poker face held.';
    }
    default:
      return '';
  }
}
