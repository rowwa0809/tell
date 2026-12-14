# Tell

**A bluffing game where a bot reads your tells from your webcam.**

You get one card and say HIGH or LOW. You can lie. For five seconds after you
speak, the bot watches your pulse, breathing and blinks through the
[Presage SmartSpectra SDK](https://smartspectra.presagetech.com) and compares them
with your own calm baseline. If something jumps, it calls your bluff. After every
hand, a tell replay shows exactly what it saw.

It's a game for practising a poker face. It is not a lie detector and it says
nothing about your health.

---

## How to play

1. Sit still for about 20 seconds while Tell learns what calm looks like on you.
   (The rules are on screen while you wait.)
2. You're dealt a card from 1 to 10. **6–10 is HIGH, 1–5 is LOW.**
3. Press **H** to say HIGH or **L** to say LOW. Lying is allowed.
4. The bot reads you for 5 seconds, then believes you or calls.
5. The card is revealed, chips change hands, and the tell replay shows why.

|          | Believed | Called, you were honest | Called, you lied |
|----------|---------:|------------------------:|-----------------:|
| Say HIGH | +3 | +4 | −3 |
| Say LOW  | +1 | +2 | −3 |

Each level is 8 hands: 4 high cards and 4 low. Telling the truth every time tops
out at 16 chips, and every goal is higher than that, so you have to bluff HIGH on a
low card and keep a straight face. There are three opponents, and each one reads
smaller changes:

| Level | Opponent | Goal | Watches |
|---|---|---|---|
| 1 | The Rookie | 18 | pulse, blinks, breath (only big changes) |
| 2 | The Regular | 20 | the same, smaller changes |
| 3 | The Reader | 20 | the same, plus a flash of a smile or surprise |

Keys: **H** / **L** to claim, **Space** to continue, **Esc** twice to quit and clear.

---

## Setup

### You need

- **Node.js 22.12 or newer** (Node 24 LTS recommended).
- A computer the SmartSpectra Node SDK supports: **macOS on Apple Silicon**,
  **Windows x64**, or **Linux x64/arm64** with glibc 2.35+ (Ubuntu 22.04 or newer).
- A webcam, and a well lit spot where your face and shoulders are in view.
- A **Presage API key**. Make a free developer account at
  [physiology.presagetech.com](https://physiology.presagetech.com/auth/login) and copy your key.

### Install and run

```bash
git clone <this repo>
cd tell
npm install
```

`npm install` is large (a few hundred MB), because the SDK ships its native runtime for
every platform. Only the one for your machine is loaded.

Start the game:

```bash
npm start
```

The first time, click **Turn on camera and play**. The game asks for your Presage API
key: paste it into the box and click **Save and try again**. It's saved in a `.env`
file in the project folder, which is git-ignored, so you only do this once. You can
also create that file yourself with one line, `PRESAGE_API_KEY=your-key-here` (see
`.env.example`), or set the `PRESAGE_API_KEY` environment variable.

If you launch from a VS Code terminal and the app exits at once, VS Code has set
`ELECTRON_RUN_AS_NODE`. Run `env -u ELECTRON_RUN_AS_NODE npm start` instead, or use a
regular terminal. If Electron itself is missing after install, run
`node node_modules/electron/install.js`.

### Other ways to run it

| Command | What it does |
|---|---|
| `npm start` | The real game, with your camera. |
| Choose **Play without camera** on the first screen | Fallback mode. The bot can't read you, so it guesses (calls 35% of the time). The game still works. |
| `npm run sim` | **Developer simulator.** No camera. Feeds made-up signals so you can test the UI without using credits. Keys 1–5 fake a tell. A striped "SIMULATED SIGNALS" banner stays on screen. Never use it for the demo. |
| `TELL_DEBUG=1 npm start` | Opens DevTools and prints each hand's numbers, for tuning thresholds. See [docs/TUNING.md](docs/TUNING.md). |

---

## How it responds to human signals

The camera signals make every decision the bot takes. There is no randomness while it
can read you, and there is no AI model in the loop. The rules are four comparisons
against your own baseline, written out in full here and in
[`src/core/tells.js`](src/core/tells.js). Every threshold is in
[`src/core/levels.js`](src/core/levels.js).

**Signals used** (requested from SmartSpectra as `PULSE_RATE`, `CHEST_BREATHING` /
`ABDOMEN_BREATHING` / `BREATHING_RATE`, `BLINKING` and `EXPRESSIONS`):

- **Pulse rate.** SmartSpectra's 12-second average, with a confidence score.
- **Breathing.** The chest breathing waveform.
- **Blinks.** Per-frame eyes-closed detection, counted as blinks.
- **Expressions.** Smile and surprise scores (level 3 only).

**Baseline.** Before the first hand, Tell waits for a lock (face in frame and every
signal flowing; the pulse takes about 12 seconds to fill its window), then records
20 seconds of you sitting still. The countdown pauses if it loses your face. From
that stretch it learns your resting pulse, your blinks per minute, and how much your
chest normally moves in a 5-second stretch. Before levels 2 and 3 it takes another
8 seconds and blends that in, so a player who has warmed up isn't read as nervous
for the rest of the game.

**The rules.** You announce, and the bot reads the next 5 seconds:

| Tell | Rule | Rookie | Regular | Reader |
|---|---|---|---|---|
| Pulse jump | Average pulse at the end of the read, minus the average in the 2 s before the card was dealt | ≥ +7 bpm | ≥ +5 | ≥ +3.5 |
| Blink burst | Blinks in the read window are more than a calm you would do, judged from your own blink rate | rarer than 1 in 50 | 1 in 20 | 1 in 10 |
| Breath change | Spread of the breathing trace in the window as a share of your usual spread: below = held breath, above = gulp | < 22% or > 300% | < 32% or > 250% | < 42% or > 210% |
| Face flicker | Smile or surprise score rises 35+ points above your baseline and passes 50 | not watched | not watched | watched |

If any readable tell fires, the bot calls. If none fire, it believes you.

The pulse rule looks back to just before the deal because SmartSpectra's pulse is a
12-second average and moves slowly. Reacting to the card shows up over the seconds
between seeing it and the end of the read. The blink rule treats calm blinks as random
(Poisson) at your own rate. It calls when the count would happen less than 1 time in
50 (or 20, or 10) for a calm you, so a fast blinker isn't punished for blinking fast.

**When the signal is weak.** A tell only counts if its data is good:

- Pulse samples must be within SmartSpectra's validated range (40–110 bpm) and have a
  confidence of at least 20 out of 100.
- Blinks need the eyes tracked for at least 60% of the window.
- Breathing needs at least 10 trace samples spread over 3 seconds or more.
- If the SDK reports no face, several faces, too much motion, or the face turned
  away for more than half the window, nothing in that window counts.

If no tell is readable, the bot says **"I couldn't read you"** and flips a fair coin.
It never pretends it read you. The replay marks that hand "no read".

If your API key isn't allowed one of the signals, Tell drops it and tells you which
tells are switched off. If the camera can't start at all (no key, no camera, no
network), it offers no-camera mode.

**The tell replay.** After each hand you see your pulse, breathing and blinks from
2 seconds before the deal to the end of the read. The moment you announced is marked,
the read window is shaded, and each lane has the line it had to cross, labelled
TELL, CALM or NO READ.

---

## Consent and data handling

- **Consent first.** The first screen says what the camera reads, where data goes,
  and what the game isn't. The camera turns on only after you click
  "Turn on camera and play". You can play the whole game without it.
- **You can always see it.** A live preview and a "camera on" marker are on screen
  the whole time the camera runs.
- **Video stays on your computer.** Frames go from the camera to the SmartSpectra SDK
  running locally. Tell never saves or uploads video or images.
- **Readings live in memory only.** Pulse, breathing, blink and expression numbers are
  kept in memory for the replay, trimmed to the last 3 minutes, and never written to
  disk. **Quit & clear** stops the camera and wipes them. So does closing the window.
- **SDK telemetry is off.** Tell starts the SDK with `enableTelemetry: false`.
- **Network.** The SDK contacts Presage to check your API key. Per Presage's
  documentation, no video frames or measured values are sent. Tell itself makes no
  network requests.
- **No AI service.** The bot is the fixed set of rules above. Nothing is sent to a
  language model.
- **Not a lie detector, not a health tool.** Tell looks for short changes from your
  own baseline in a game. Nervousness, excitement or a deep breath on an honest hand
  look the same as a bluff to it, and that's part of the game.
- **The camera permission is narrow.** Electron grants camera access (video only, no
  microphone) to the app's own bundled page and nothing else. Navigation and pop-ups
  are blocked.

---

## Tuning and tests

- Thresholds: [`src/core/levels.js`](src/core/levels.js), how-to in
  [docs/TUNING.md](docs/TUNING.md).
- `npm test` runs the unit tests for the signal rules, scoring and SDK decoding
  (no camera needed).
- `npm run test:e2e` plays the UI in headless Chromium, using the simulator and
  no-camera mode. It needs Playwright with Chromium
  (`npm i -D playwright && npx playwright install chromium`).
- `xvfb-run -a node test/e2e/electron.mjs` (Linux) launches the real Electron app and
  checks the preload bridge, the SDK loading, and the fallbacks for a missing or bad key.

## Project layout

```
main.js              Electron main process: window, camera permission, API key, SDK IPC
keyfile.js           reading and saving the API key in .env
preload.js           SmartSpectra's preload bridge + a tiny config bridge (bundled)
index.html           the one screen
styles.css           one color scheme
src/app.js           game flow: consent, baseline, hands, reveal, levels, quit & clear
src/core/levels.js   every threshold and timing (tune here)
src/core/tells.js    the bot's rules
src/core/baseline.js learning calm you
src/core/signals.js  in-memory signal buffer and small stats helpers
src/core/ingest.js   SmartSpectra metrics -> samples
src/core/game.js     cards, scoring, levels
src/sources/         SmartSpectra session, no-camera mode, developer simulator
src/ui/replay.js     the tell replay chart
test/                unit and end-to-end tests
```

## Credits

Built on the [SmartSpectra Node.js and Electron SDK](https://github.com/Presage-Security/SmartSpectra/tree/main/nodejs)
by Presage Technologies. `main.js` follows the integration pattern from Presage's
electron-quickstart sample. The SDK is distributed under Presage's own license.
Tell's code is MIT licensed (see [LICENSE](LICENSE)).
