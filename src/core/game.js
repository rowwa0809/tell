// game.js
// Cards, scoring and level progress. Pure functions, no DOM.

import { LEVELS, PAYOUT } from './levels.js';

export const HIGH_MIN = 6; // 6-10 is HIGH, 1-5 is LOW

export function isHigh(card) {
  return card >= HIGH_MIN;
}

// 8 cards per level: 4 high and 4 low, shuffled, so honest play has a known ceiling.
export function makeDeck(rng, hands = 8) {
  const half = Math.floor(hands / 2);
  const highs = shuffle([6, 7, 8, 9, 10], rng).slice(0, half);
  const lows = shuffle([1, 2, 3, 4, 5], rng).slice(0, hands - half);
  return shuffle([...highs, ...lows], rng);
}

export function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// claim: 'high' | 'low'; call: boolean
export function settle(card, claim, call) {
  const honest = isHigh(card) === (claim === 'high');
  const pay = PAYOUT[claim];
  if (!call) return { honest, outcome: 'believed', delta: pay.believed };
  if (honest) return { honest, outcome: 'calledHonest', delta: pay.calledHonest };
  return { honest, outcome: 'caught', delta: PAYOUT.caughtLying };
}

// The most an honest player can make in a level if the bot never calls.
export function honestCeiling(deck) {
  return deck.reduce((sum, c) => sum + (isHigh(c) ? PAYOUT.high.believed : PAYOUT.low.believed), 0);
}

export function newLevel(levelIndex, rng) {
  const level = LEVELS[levelIndex];
  const deck = makeDeck(rng, level.hands);
  return { levelIndex, level, deck, hand: 0, chips: 0, history: [] };
}

export function currentCard(state) {
  return state.deck[state.hand];
}

export function recordHand(state, entry) {
  const result = settle(entry.card, entry.claim, entry.call);
  const record = { ...entry, ...result, hand: state.hand + 1 };
  state.history.push(record);
  state.chips += result.delta;
  state.hand += 1;
  return record;
}

export function levelOver(state) {
  return state.hand >= state.level.hands;
}

export function levelWon(state) {
  return state.chips >= state.level.goal;
}

// Can the goal still be reached? (Best case: every remaining hand believed as HIGH.)
export function goalStillReachable(state) {
  const remaining = state.level.hands - state.hand;
  return state.chips + remaining * PAYOUT.high.believed >= state.level.goal;
}

// End-of-level summary: how bluffing went and which tells gave you away.
export function summarize(state) {
  const s = {
    bluffs: 0, bluffsPassed: 0, caught: 0, honestCalled: 0, unreadable: 0,
    tellCounts: { pulse: 0, blink: 0, breath: 0, face: 0 },
    chips: state.chips, goal: state.level.goal, won: levelWon(state),
  };
  for (const h of state.history) {
    if (!h.honest) {
      s.bluffs++;
      if (h.outcome === 'believed') s.bluffsPassed++;
      if (h.outcome === 'caught') s.caught++;
    } else if (h.outcome === 'calledHonest') {
      s.honestCalled++;
    }
    if (h.reason === 'unreadable') s.unreadable++;
    for (const t of h.fired || []) s.tellCounts[t]++;
  }
  const top = Object.entries(s.tellCounts).sort((a, b) => b[1] - a[1])[0];
  s.biggestTell = top && top[1] > 0 ? top[0] : null;
  return s;
}
