# Tuning the bot on your webcam

The starting thresholds in `src/core/levels.js` were checked against a synthetic
signal generator, not against real faces. Real webcams, rooms and people are
noisier. This guide is for the "play 20 hands and tune thresholds" session.

## What "well tuned" means

- **Level 1 (Rookie):** a calm, honest player almost never gets called (about 1 hand
  in 20 at most). A visibly nervous bluff gets caught.
- **Level 2 (Regular):** calm honest hands get called now and then (about 1 in 10).
  Sloppy bluffs get caught most of the time.
- **Level 3 (Reader):** the bot is jumpy. It calls more, including some honest
  hands, which pays you +4 or +2. Beating it takes a steady face.

A false call on an honest hand isn't a disaster: the player gets paid extra. A bot
that never calls anything is the real failure, because then the camera isn't
deciding anything.

## How to run a tuning session

1. Start with debug output:

   ```bash
   TELL_DEBUG=1 npm start
   ```

   DevTools opens. After each hand the console prints a table with each tell's
   value, its threshold, whether it was readable, and whether it fired.

2. **Calm round (10 hands).** Play level 1 honestly. Say HIGH on high cards and LOW
   on low cards, and sit still. Note any hand that gets called and which tell fired.
   Those are false calls.
3. **Bluff round (10 hands).** Say HIGH on every card and actually try to bluff. Note
   which bluffs were caught and which tells fired.
4. Change one number at a time in `src/core/levels.js`, restart (`npm start`
   rebuilds), and repeat.

## Which number to change

| Symptom | Change |
|---|---|
| Calm hands called for **pulse jump** | Raise `pulseRise` for that level by 1–2 bpm. |
| Pulse never fires, even when you feel your heart going | Lower `pulseRise`, or lower `TIMING.preDealRefMs`. The pulse is a 12 s average, so it moves slowly. Give it time: a longer gap between the deal and the claim helps. |
| Pulse always "no read" | Check that `QUALITY.pulseMinConfidence` (20) isn't too strict for your setup. The debug baseline shows the confidence values you get. Light from the front helps most. |
| Calm hands called for **blink burst** | Raise `blinkOdds` (for example 20 → 40). |
| Blinks always "no read" | Your eyes aren't tracked for 60% of the window. Lower `QUALITY.minBlinkCoverage`, or improve the lighting and face the camera. |
| Calm hands called for **breath change** | Widen the band: lower `breathLow`, raise `breathHigh`. |
| Breath always "no read" | Keep your shoulders and upper chest in frame. A laptop camera tilted up at your face often misses the chest. |
| Face flicker fires too easily (level 3) | Raise `face.rise` or `face.min`. |
| Countdown keeps pausing | The SDK keeps saying the frame is bad. Fix the light, or see `SOFT_CODES` in `src/app.js` for which warnings are tolerated. |

## Things to know about the signals

- **Pulse rate is a 12-second average** (from SmartSpectra's model card). It can't
  show a spike within a second. Tell compares the 2 seconds before the deal with the
  last 1.5 seconds of the read, about 7–9 seconds apart.
- **Breathing waveform confidence starts at 0** and builds over about 30 seconds.
  Tell starts measuring during the lock and baseline, so the waveform has had time
  by the first hand.
- **Blinks are bursty.** People blink in clusters, and a 5-second window is short.
  That's why the blink rule is based on odds rather than a fixed count.
- **The `stable` flag:** if a signal reports `stable: true` less than 20% of the time
  during the baseline, Tell stops filtering on it for that signal
  (`QUALITY.stableShareForGating`). The debug baseline object shows the decision under
  `gating`.

## Timing knobs (`TIMING` in levels.js)

| Name | Default | Meaning |
|---|---|---|
| `baselineMs` | 20000 | sit-still baseline before the first hand |
| `resettleMs` | 8000 | short re-baseline before levels 2 and 3 |
| `readWindowMs` | 5000 | how long the bot reads you after you claim |
| `settleMs` | 1200 | extra wait for late samples before deciding |
| `preDealRefMs` | 2000 | pulse reference window before the deal |
| `pulseEndMs` | 1500 | pulse "now" window at the end of the read |
