<!--
DRAFT for the DEV submission. Fill the [brackets], read it in your own voice,
and change anything that doesn't sound like you.
Before posting, check: the presagechallenge tag, the video, the repo link, the
consent section, and search for "detects lies", "stress" or "heart health".
-->

*This is a submission for the Presage SmartSpectra Challenge, round two.*

## What I Built

**Tell is a bluffing game where the bot reads your tells from your webcam.**

You get one card and announce HIGH or LOW, and you're allowed to lie. For five
seconds after you speak, the bot watches your pulse, breathing and blinks through
SmartSpectra and compares them with your own calm baseline. If something jumps, it
calls your bluff. Then a tell replay shows exactly what gave you away.

[Optional trading-pit angle: "Anyone who's held a losing position knows the feeling:
can you keep your nerve when you're bluffing? Tell turns that into a card game you
can practise."]

## Demo

{% embed [YouTube link, unlisted] %}

[Screenshot: the reveal screen after a caught bluff, with the replay]

[Screenshot: the consent screen]

[GIF: one caught bluff, from pressing H to the replay]

## Code

[GitHub repo link]. The README has setup steps: `npm install`, put your Presage API
key in `.env`, `npm start`. There's also a no-camera mode, and a developer simulator
for working on the UI without a camera.

## How It Responds to Human Signals

Every call the bot makes comes from the camera signals. While it can read you, it
never guesses, and there's no AI model involved. It's four plain rules against your
own baseline.

**Signals:** SmartSpectra's pulse rate (`PULSE_RATE`, a 12-second average with
confidence), the chest breathing waveform (`CHEST_BREATHING`), per-frame blink
detection (`BLINKING`), and smile and surprise scores (`EXPRESSIONS`, level 3 only).
All of it runs through the Node.js/Electron SDK.

**Baseline:** Tell first waits for a lock: face in frame and every signal flowing.
Then it records 20 seconds of you sitting still, and the countdown pauses if it loses
your face. From that it learns your resting pulse, your blink rate and how much your
chest normally moves. Before levels 2 and 3 it takes a short 8-second re-read and
blends it in.

**The rule the bot uses.** After you announce, it reads the next 5 seconds and calls
if any of these fire:

| Tell | Rule | Level 1 | Level 2 | Level 3 |
|---|---|---|---|---|
| Pulse jump | average pulse at the end of the read minus the 2 s before the deal | +7 bpm | +5 | +3.5 |
| Blink burst | more blinks than a calm you would do, from your own blink rate | rarer than 1 in 50 | 1 in 20 | 1 in 10 |
| Breath change | breathing movement vs. your usual: held or gulped | <22% / >300% | <32% / >250% | <42% / >210% |
| Face flicker | smile or surprise jumps 35+ points above your baseline | – | – | watched |

Two details came from reading SmartSpectra's model cards. The pulse rate is a
12-second average, so the pulse rule measures from just before the card is dealt
rather than from the moment you speak. And blinks are bursty, so the blink rule uses
odds against your own rate (a Poisson tail) instead of a fixed count. A fast blinker
isn't punished for blinking fast.

**When the signal is weak:** a tell only counts if its data is good. Pulse samples
must be inside the model's validated 40–110 bpm range with confidence of at least
20/100. Blinks need your eyes tracked for 60% of the window. Breathing needs enough
trace. If SmartSpectra reports no face or too much motion for over half the window,
nothing counts. When nothing is readable, the bot says **"I couldn't read you"** and
flips a fair coin, and the replay marks the hand "no read". If an API key isn't
allowed a signal, Tell drops that tell and says so. With no camera at all, the game
still works and the bot just guesses.

**The replay** after each hand plots pulse, breathing and blinks from 2 seconds
before the deal to the end of the read. The announcement is marked, the read window
is shaded, and each lane shows the line it had to cross, labelled TELL, CALM or
NO READ.

## Prize Categories

Best Game or Interactive Experience.

## Consent and Data Handling

- **Consent screen first.** It says what the camera reads, where the data goes and
  what the game isn't. The camera turns on only after you click "Turn on camera and
  play", and you can play the whole game without it.
- **Always visible.** A live preview and a "camera on" marker stay on screen while
  the camera runs.
- **Nothing saved, nothing sent.** Video is processed on your computer by the
  SmartSpectra SDK and never saved or uploaded. The readings stay in memory for the
  replay (last 3 minutes only) and are never written to disk. **Quit & clear** stops
  the camera and wipes them, and so does closing the window.
- **SDK telemetry is off** (`enableTelemetry: false`). The SDK contacts Presage to
  check the API key; Tell itself makes no network requests.
- **No AI service.** The bot is the fixed rules above.
- **A game, not a lie detector or a health tool.** Tell looks for short changes from
  your own baseline. A nervous honest player looks the same to it as a bluffer, and
  that's part of the game. It makes no claims about your health.
- **Narrow camera permission.** Electron grants video-only camera access to the app's
  own page and nothing else.

## Agent Session

I built Tell with Claude Code. I wrote a one-page plan (the game, the judging
criteria, the privacy rules), and Claude Code read Presage's SDK docs and
electron-quickstart, then built the app on top of it. That covered the signal rules
with unit tests, a synthetic signal generator for testing without a camera, the UI,
and end-to-end tests that play the game in a headless browser and launch the real
Electron app. My part was the decisions, testing on my own webcam, and tuning the
thresholds. [Add a sentence about what you changed after playing it yourself, e.g.
"the blink rule was too jumpy on my webcam, so I raised level 2 from 1-in-20 to
1-in-30".]
