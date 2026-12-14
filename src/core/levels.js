// levels.js
// Every number the bot uses to read you lives in this file, so tuning on a
// real webcam means editing this file and nothing else. See docs/TUNING.md.

// How long things take, in milliseconds.
export const TIMING = {
  baselineMs: 20_000,     // sit-still baseline before the first hand
  resettleMs: 8_000,      // short re-baseline at the start of levels 2 and 3
  lockTimeoutMs: 45_000,  // give up waiting for a camera lock after this long
  readWindowMs: 5_000,    // the bot reads you for this long after you announce
  settleMs: 1_200,        // extra wait for late samples before the bot decides
  preDealRefMs: 2_000,    // pulse reference: the 2 s before the card is dealt
  pulseEndMs: 1_500,      // pulse "now": the last 1.5 s of the read window
};

// What counts as a usable reading.
export const QUALITY = {
  pulseMinConfidence: 20,   // SDK confidence is 0-100; below this a pulse sample is ignored
  minBlinkCoverage: 0.6,    // need face samples over 60% of the read window to count blinks
  minBreathSamples: 10,     // need at least this many breathing-trace samples in the window
  minBreathSpanMs: 3_000,   // ...spread over at least 3 seconds
  minFaceSamples: 5,        // expression samples needed in the window
  maxBadFrameShare: 0.5,    // if the SDK says "no face / too much motion" for over half
                            // the window, nothing in that window is readable
  blinkDebounceMs: 200,     // two closures closer than this count as one blink
  stableShareForGating: 0.2 // if a channel reports stable=true less than 20% of the time
                            // during the baseline, ignore its stable flag (see TUNING.md)
};

// Scoring, shown on the table.
export const PAYOUT = {
  high: { believed: 3, calledHonest: 4 },
  low: { believed: 1, calledHonest: 2 },
  caughtLying: -3,
};

// The three opponents. Lower thresholds = sharper bot.
//   pulseRise:    bpm the 12 s average pulse must climb, from just before the deal
//                 to the end of the read window
//   blinkOdds:    the bot calls a blink burst when you blink more in the window than
//                 a calm you would only do 1 time in this many (from your own baseline
//                 blink rate, treating calm blinks as random). Bigger = harder to trip.
//   blinkMin:     ...and never for fewer blinks than this
//   breathLow:    breathing trace spread in the window, as a share of your baseline
//                 spread, below which the bot calls it a held breath
//   breathHigh:   ...above which it calls it a gulp
//   face:         watch for a flash of a smile or surprise (null = not watched)
export const LEVELS = [
  {
    id: 1,
    name: 'The Rookie',
    blurb: 'Only notices the obvious. A good place to learn your tells.',
    goal: 18,
    hands: 8,
    pulseRise: 7,
    blinkOdds: 50,
    blinkMin: 3,
    breathLow: 0.22,
    breathHigh: 3.0,
    face: null,
  },
  {
    id: 2,
    name: 'The Regular',
    blurb: 'Has seen a few bluffs. Smaller tells start to count.',
    goal: 20,
    hands: 8,
    pulseRise: 5,
    blinkOdds: 20,
    blinkMin: 3,
    breathLow: 0.32,
    breathHigh: 2.5,
    face: null,
  },
  {
    id: 3,
    name: 'The Reader',
    blurb: 'Sharp, and also watches for a flicker of a smile or surprise.',
    goal: 20,
    hands: 8,
    pulseRise: 3.5,
    blinkOdds: 10,
    blinkMin: 2,
    breathLow: 0.42,
    breathHigh: 2.1,
    face: { rise: 35, min: 50 }, // confidence points (0-100) above your baseline, and floor
  },
];

// The bot's coin when it can't read you, and when there is no camera at all.
export const GUESS = {
  unreadableCallChance: 0.5,
  noCameraCallChance: 0.35,
};
