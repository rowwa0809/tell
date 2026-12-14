import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SignalStore, blinkEvents, coverage, badFrameShare, detrendedStd, median,
} from '../../src/core/signals.js';
import { computeBaseline, blendBaseline } from '../../src/core/baseline.js';
import { readHand, decide, describeChannel, poissonThreshold } from '../../src/core/tells.js';
import {
  makeDeck, settle, honestCeiling, newLevel, recordHand, levelOver, levelWon, summarize,
  goalStillReachable, isHigh,
} from '../../src/core/game.js';
import { LEVELS, TIMING, PAYOUT } from '../../src/core/levels.js';
import { ingestMetrics, Clock, tsToMs } from '../../src/core/ingest.js';
import { makeRng } from '../../src/core/rng.js';
import { Synth } from '../../src/sources/synth.js';

const T0 = 1_765_000_000_000; // a fixed wall-clock start

// Warm up 14 s (pulse window fills), baseline 20 s, then return everything.
function calibrated(seed, synthOpts = {}) {
  const store = new SignalStore();
  const synth = new Synth(store, { t0: T0, rng: makeRng(seed), ...synthOpts });
  const bStart = T0 + 14_000;
  const bEnd = bStart + TIMING.baselineMs;
  synth.advanceTo(bEnd);
  const baseline = computeBaseline(store, bStart, bEnd);
  return { store, synth, baseline, now: bEnd };
}

// Play one hand: deal at `deal`, announce 2 s later, apply optional tell events.
function playHand(ctx, level, events = []) {
  const dealT = ctx.now + 2000;
  const announceT = dealT + 2000;
  for (const [type, offset, opts] of events) ctx.synth.addEvent(type, announceT + offset, opts);
  ctx.synth.advanceTo(announceT + TIMING.readWindowMs + 500);
  ctx.now = announceT + TIMING.readWindowMs + 3000;
  ctx.synth.advanceTo(ctx.now);
  return readHand(ctx.store, ctx.baseline, level, { dealT, announceT });
}

// ---- signals --------------------------------------------------------------

test('store keeps samples ordered and answers ranges', () => {
  const s = new SignalStore();
  s.push('pulse', { t: 10, v: 1 });
  s.push('pulse', { t: 30, v: 3 });
  s.push('pulse', { t: 20, v: 2 }); // out of order
  s.push('pulse', { t: 30, v: 4 }); // duplicate timestamp replaces
  assert.deepEqual(s.series.pulse.map((x) => x.v), [1, 2, 4]);
  assert.deepEqual(s.range('pulse', 15, 31).map((x) => x.t), [20, 30]);
  assert.equal(s.before('pulse', 20).t, 10);
  assert.equal(s.last('pulse').v, 4);
  s.clear();
  assert.equal(s.count('pulse'), 0);
});

test('blinks are counted on open-to-closed edges with debounce', () => {
  const frames = [];
  const closed = new Set([3, 4, 5, 6, 20, 21, 22, 24, 25]); // 24-25 is within 200 ms of 22
  for (let i = 0; i < 40; i++) frames.push({ t: i * 33, d: closed.has(i), stable: true });
  assert.equal(blinkEvents(frames).length, 2);
  assert.equal(blinkEvents(frames, { debounceMs: 0 }).length, 3);
});

test('coverage and bad-frame share', () => {
  const frames = [];
  for (let t = 0; t < 2500; t += 33) frames.push({ t, d: false, stable: true });
  // the last frame covers up to 500 ms past itself: (2475 + 500) / 5000
  assert.ok(Math.abs(coverage(frames, 0, 5000) - 0.595) < 0.01);

  const s = new SignalStore();
  s.push('valid', { t: 0, code: 0 });
  s.push('valid', { t: 1000, code: 1 }); // no face
  s.push('valid', { t: 4000, code: 0 });
  assert.ok(Math.abs(badFrameShare(s, 0, 5000) - 0.6) < 1e-9);
});

test('detrended spread ignores a straight-line drift', () => {
  const drift = [];
  for (let i = 0; i < 100; i++) drift.push({ t: i * 50, v: i * 0.3 });
  assert.ok(detrendedStd(drift) < 1e-9);
  assert.equal(median([3, 1, 2]), 2);
});

// ---- baseline ---------------------------------------------------------------

test('baseline learns resting pulse, blink rate and breathing spread', () => {
  const { baseline } = calibrated(1);
  assert.ok(baseline.pulse.ok, 'pulse ok');
  assert.ok(Math.abs(baseline.pulse.bpm - 72) < 3, `bpm ${baseline.pulse.bpm}`);
  assert.ok(baseline.blink.ok, 'blink ok');
  assert.ok(baseline.blink.perSec > 0.08 && baseline.blink.perSec < 0.7, `blink ${baseline.blink.perSec}`);
  assert.ok(baseline.breath.ok, 'breath ok');
  assert.ok(baseline.face.ok, 'face ok');
  assert.deepEqual(baseline.readableChannels, ['pulse', 'blink', 'breath', 'face']);
});

test('baseline reports missing channels honestly', () => {
  const { baseline } = calibrated(2, { channels: { pulse: false, face: false } });
  assert.equal(baseline.pulse.ok, false);
  assert.equal(baseline.face.ok, false);
  assert.ok(baseline.blink.ok && baseline.breath.ok);
});

test('blendBaseline moves halfway toward a re-settle', () => {
  const a = { gating: {}, pulse: { ok: true, bpm: 70 }, blink: { ok: true, perSec: 0.2 }, breath: { ok: true, spread: 1 }, face: { ok: false } };
  const b = { t1: 5, pulse: { ok: true, bpm: 80 }, blink: { ok: false }, breath: { ok: true, spread: 2 }, face: { ok: false } };
  const m = blendBaseline(a, b);
  assert.equal(m.pulse.bpm, 75);
  assert.equal(m.blink.perSec, 0.2);
  assert.equal(m.breath.spread, 1.5);
});

// ---- tells --------------------------------------------------------------------

test('a calm hand is believed', () => {
  const ctx = calibrated(3);
  const read = playHand(ctx, LEVELS[0]);
  assert.ok(read.readable);
  assert.deepEqual(read.fired, []);
  assert.equal(decide(read, makeRng(1)).call, false);
});

test('a blink burst after announcing is caught', () => {
  const ctx = calibrated(4);
  const read = playHand(ctx, LEVELS[0], [['blinks', 300, { count: 5, dur: 3000 }]]);
  assert.ok(read.channels.blink.fired, describeChannel('blink', read.channels.blink));
  assert.ok(read.fired.includes('blink'));
  const d = decide(read, makeRng(1));
  assert.equal(d.call, true);
  assert.equal(d.reason, 'tell');
});

test('a held breath is caught', () => {
  const ctx = calibrated(5);
  const read = playHand(ctx, LEVELS[0], [['hold', 0, { dur: 6000 }]]);
  assert.equal(read.channels.breath.kind, 'held');
  assert.ok(read.fired.includes('breath'));
});

test('a pulse jump that starts at the deal is caught', () => {
  const ctx = calibrated(6);
  // The surge starts 2 s before announcing (when the card is dealt).
  const read = playHand(ctx, LEVELS[0], [['pulse', -2000, { amount: 22, dur: 8000 }]]);
  assert.ok(read.channels.pulse.readable);
  assert.ok(read.channels.pulse.fired, describeChannel('pulse', read.channels.pulse));
});

test('the face is only watched at level 3', () => {
  const ctx1 = calibrated(7);
  const r1 = playHand(ctx1, LEVELS[0], [['smile', 500, { dur: 1200 }]]);
  assert.equal(r1.channels.face.readable, false);
  assert.equal(r1.channels.face.watched, false);
  const ctx3 = calibrated(7);
  const r3 = playHand(ctx3, LEVELS[2], [['smile', 500, { dur: 1200 }]]);
  assert.equal(r3.channels.face.kind, 'smile');
  assert.ok(r3.fired.includes('face'));
});

test('losing the face makes the hand unreadable, and the bot guesses', () => {
  const ctx = calibrated(8);
  const read = playHand(ctx, LEVELS[1], [['faceLost', 0, { dur: 4000 }]]);
  assert.equal(read.readable, false);
  assert.ok(read.badShare > 0.5);
  const calls = [];
  const rng = makeRng(42);
  for (let i = 0; i < 400; i++) calls.push(decide(read, rng).call);
  const share = calls.filter(Boolean).length / calls.length;
  assert.ok(share > 0.4 && share < 0.6, `coin flip share ${share}`);
  assert.equal(decide(read, rng).reason, 'unreadable');
});

test('blink threshold comes from the player\'s own blink rate', () => {
  // A calm player at 1.4 blinks per 5 s does 3+ blinks 17% of the time,
  // 4+ about 5% and 5+ about 1.4%.
  assert.equal(poissonThreshold(1.4, 1 / 10), 4);
  assert.equal(poissonThreshold(1.4, 1 / 20), 5);
  assert.equal(poissonThreshold(1.4, 1 / 50), 5);
  assert.equal(poissonThreshold(0.5, 1 / 50), 3);
  assert.ok(poissonThreshold(3, 1 / 20) > poissonThreshold(1, 1 / 20));
});

test('no-camera mode always guesses', () => {
  const d = decide(null, () => 0.1, 'none');
  assert.equal(d.reason, 'nocamera');
  assert.equal(d.call, true);
  assert.equal(decide(null, () => 0.9, 'none').call, false);
});

test('a calm player is rarely called, even by the sharpest bot (synthetic check)', () => {
  // This checks the rules against the synthetic generator only. Real webcam
  // tuning is a manual step: see docs/TUNING.md.
  for (const level of LEVELS) {
    let calls = 0, hands = 0;
    const byTell = {};
    for (let seed = 100; seed < 130; seed++) {
      const ctx = calibrated(seed);
      for (let h = 0; h < 3; h++) {
        const read = playHand(ctx, level);
        if (read.fired.length) calls++;
        for (const f of read.fired) byTell[f] = (byTell[f] || 0) + 1;
        hands++;
      }
    }
    const rate = calls / hands;
    if (process.env.TELL_VERBOSE) console.log(level.name, Math.round(rate * 100) + '%', byTell);
    assert.ok(rate <= 0.2, `${level.name}: calm players called ${Math.round(rate * 100)}% of the time`);
  }
});

// ---- game ------------------------------------------------------------------------

test('decks are 4 high and 4 low', () => {
  const rng = makeRng(9);
  for (let i = 0; i < 20; i++) {
    const deck = makeDeck(rng);
    assert.equal(deck.length, 8);
    assert.equal(deck.filter(isHigh).length, 4);
    assert.equal(new Set(deck).size, 8);
    assert.equal(honestCeiling(deck), 4 * PAYOUT.high.believed + 4 * PAYOUT.low.believed);
  }
});

test('payouts follow the table', () => {
  assert.deepEqual(settle(8, 'high', false), { honest: true, outcome: 'believed', delta: 3 });
  assert.deepEqual(settle(8, 'high', true), { honest: true, outcome: 'calledHonest', delta: 4 });
  assert.deepEqual(settle(3, 'high', false), { honest: false, outcome: 'believed', delta: 3 });
  assert.deepEqual(settle(3, 'high', true), { honest: false, outcome: 'caught', delta: -3 });
  assert.deepEqual(settle(3, 'low', false), { honest: true, outcome: 'believed', delta: 1 });
  assert.deepEqual(settle(3, 'low', true), { honest: true, outcome: 'calledHonest', delta: 2 });
  assert.deepEqual(settle(9, 'low', true), { honest: false, outcome: 'caught', delta: -3 });
});

test('every level needs at least one bluff to clear', () => {
  const ceiling = 4 * PAYOUT.high.believed + 4 * PAYOUT.low.believed;
  for (const level of LEVELS) assert.ok(level.goal > ceiling, level.name);
});

test('a level plays out and summarizes', () => {
  const state = newLevel(0, makeRng(10));
  while (!levelOver(state)) {
    const card = state.deck[state.hand];
    const bluff = !isHigh(card);
    // Bluff HIGH on every low card; the bot catches the first bluff only.
    const caught = bluff && state.history.filter((h) => !h.honest).length === 0;
    recordHand(state, {
      card, claim: 'high', call: caught,
      reason: caught ? 'tell' : 'calm', fired: caught ? ['blink'] : [],
    });
  }
  const s = summarize(state);
  assert.equal(s.bluffs, 4);
  assert.equal(s.caught, 1);
  assert.equal(s.bluffsPassed, 3);
  assert.equal(state.chips, 4 * 3 + 3 * 3 - 3);
  assert.equal(levelWon(state), true);
  assert.equal(s.biggestTell, 'blink');
});

test('goal reachability', () => {
  const state = newLevel(0, makeRng(11));
  state.hand = 6; state.chips = 11; // 2 hands left, max +6 -> 17 < 18
  assert.equal(goalStillReachable(state), false);
  state.chips = 12;
  assert.equal(goalStillReachable(state), true);
});

// ---- ingest ------------------------------------------------------------------------

test('decoded SDK metrics land in the store', () => {
  const store = new SignalStore();
  const now = 1_765_000_123_000;
  const us = (ms) => ({ toNumber: () => ms * 1000 }); // protobufjs Long look-alike
  const m = {
    cardio: { pulseRate: [{ value: 71.5, confidence: 80, stable: true, timestamp: us(now - 100) }] },
    breathing: { upperTrace: [{ value: 0.2, timestamp: (now - 90) * 1000 }, { value: 0.3, timestamp: BigInt((now - 60) * 1000) }] },
    face: {
      blinking: [{ detected: true, stable: true, timestamp: us(now - 50) }],
      expression: [
        { stable: true, timestamp: us(now - 40), scores: [{ type: 5, confidence: 60 }, { type: 8, confidence: 10 }] },
        { stable: false, timestamp: us(now - 20), scores: [{ type: 'HAPPY', confidence: 30 }] },
      ],
    },
  };
  const clock = new Clock();
  const added = ingestMetrics(store, m, clock, now);
  assert.deepEqual(added, { pulse: 1, breath: 2, blink: 1, face: 2 });
  assert.equal(clock.offsetMs, 0);
  assert.equal(store.last('pulse').v, 71.5);
  assert.equal(store.series.face[0].happy, 60);
  assert.equal(store.series.face[0].surprise, 10);
  assert.equal(store.series.face[1].happy, 30);
  assert.equal(tsToMs(null), NaN);
});

test('a foreign clock is re-anchored once', () => {
  const clock = new Clock();
  const now = 1_765_000_000_000;
  assert.equal(clock.map(5_000, now), now);
  assert.equal(new Clock().map(now - 200, now), now - 200); // wall clock: no shift
  assert.equal(clock.map(6_000, now + 999), now + 1000);
});
