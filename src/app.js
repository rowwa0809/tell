// app.js
// Tell: the one-screen game. Consent -> baseline -> levels of short hands.

import { SignalStore } from './core/signals.js';
import { computeBaseline, blendBaseline, goodPulse } from './core/baseline.js';
import { readHand, decide, describeChannel, TELL_LABELS } from './core/tells.js';
import {
  newLevel, currentCard, recordHand, levelOver, levelWon, summarize, honestCeiling, isHigh,
} from './core/game.js';
import { LEVELS, TIMING } from './core/levels.js';
import { makeRng } from './core/rng.js';
import {
  PresageSource, ProcessingStatus, friendlyError, endsSession, isMetricRefusal,
} from './sources/presage.js';
import { SimSource, NoCameraSource } from './sources/sim.js';
import { drawReplay } from './ui/replay.js';

// ---------------------------------------------------------------------------
// setup

const params = new URLSearchParams(location.search);
const FAST = params.get('fast') === '1'; // test hook: shorter waits
if (FAST) Object.assign(TIMING, { baselineMs: 8000, resettleMs: 6000, settleMs: 600 });
const seed = Number(params.get('seed')) || (Date.now() >>> 0);
// Simulator-only shortcut for testing: start at a later level (?sim=1&level=3).
const START_LEVEL = Math.max(0, Math.min(2, (Number(params.get('level')) || 1) - 1));
const rng = makeRng(seed);

const $ = (id) => document.getElementById(id);
const CH = ['pulse', 'blink', 'breath', 'face'];
const CH_WORD = { pulse: 'pulse', blink: 'blinks', breath: 'breath', face: 'smile/surprise' };
const SUITS = ['♠', '♥', '♦', '♣'];
const RING_C = 2 * Math.PI * 52;

const S = {
  config: null,
  mode: 'none',          // 'camera' | 'none'
  source: null,
  store: new SignalStore(),
  baseline: null,
  level: null,           // game state from newLevel()
  phase: 'consent',
  hand: null,
  valid: { code: null, since: 0, hint: '' },
  timers: new Set(),
  ticker: null,
  escArmed: false,
  lastReveal: null,
  hotUntil: {},
};

// ---------------------------------------------------------------------------
// small helpers

function later(ms, fn) {
  const id = setTimeout(() => { S.timers.delete(id); fn(); }, ms);
  S.timers.add(id);
  return id;
}
function clearTimers() {
  for (const id of S.timers) clearTimeout(id);
  S.timers.clear();
}
const sleep = (ms) => new Promise((r) => later(ms, r));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

function showScreen(name) {
  for (const el of document.querySelectorAll('[data-screen]')) el.hidden = el.id !== name;
}
function showPanel(name) {
  for (const el of document.querySelectorAll('[data-panel]')) {
    el.classList.toggle('active', el.dataset.panel === name);
  }
  S.panel = name;
  const btn = document.querySelector(`[data-panel="${name}"] .btn.primary`);
  if (btn) btn.focus({ preventScroll: true });
}
function say(text, mood) {
  const el = $('speech');
  el.textContent = text;
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  if (mood) $('bot').dataset.mood = mood;
}
function setRing(el, progress, paused = false) {
  el.style.strokeDashoffset = String(RING_C * (1 - Math.max(0, Math.min(1, progress))));
  el.classList.toggle('paused', paused);
}

// ---------------------------------------------------------------------------
// boot

async function boot() {
  $('speech').setAttribute('aria-live', 'polite');
  S.config = window.tellHost
    ? await window.tellHost.getConfig()
    : { apiKey: '', sim: params.get('sim') === '1', sdkAvailable: false, browser: true };
  if (S.config.sim) $('sim-banner').hidden = false;
  bindUi();
  showScreen('consent');
  $('btn-consent-camera').focus();
}

function bindUi() {
  $('btn-consent-camera').onclick = () => startCamera();
  $('btn-consent-none').onclick = () => startNoCamera();
  $('btn-failed-none').onclick = () => startNoCamera();
  $('btn-failed-retry').onclick = () => startCamera();
  $('key-form').onsubmit = (e) => { e.preventDefault(); saveKeyAndRetry(); };
  S.handlingError = false;
  $('btn-baseline-go').onclick = () => goToLevel(firstLevel(), { resettle: false });
  $('btn-intro-go').onclick = () => dealHand();
  $('btn-high').onclick = () => makeClaim('high');
  $('btn-low').onclick = () => makeClaim('low');
  $('btn-next').onclick = () => afterReveal();
  $('btn-end-next').onclick = () => endPrimary();
  $('btn-end-retry').onclick = () => goToLevel(S.level.levelIndex, { resettle: true });
  $('btn-quit').onclick = () => quitAndClear();
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', () => {
    if (S.panel === 'reveal' && S.lastReveal) drawReplay($('replay'), S.lastReveal);
  });
}

function onKey(e) {
  if (e.repeat) return;
  if (e.target && e.target.tagName === 'INPUT') return; // typing in the key box
  const k = e.key.toLowerCase();
  const go = k === ' ' || k === 'enter';
  if (k === 'escape') {
    if (S.phase === 'consent') return;
    if (S.escArmed) { quitAndClear(); return; }
    S.escArmed = true;
    say('Press Esc again to quit and wipe everything.');
    later(2500, () => { S.escArmed = false; });
    return;
  }
  if (S.phase === 'consent') {
    if (k === 'enter') { e.preventDefault(); startCamera(); }
    if (k === 'n') startNoCamera();
    return;
  }
  if (S.config.sim && S.source?.kind === 'sim') {
    const inject = { 1: 'pulse', 2: 'blinks', 3: 'hold', 4: 'smile', 5: 'faceLost' }[k];
    if (inject) { S.source.inject(inject); flashSim(inject); return; }
  }
  switch (S.panel) {
    case 'failed':
      if (k === 'n') startNoCamera();
      if (k === 'r') startCamera();
      break;
    case 'baseline-done':
      if (go) { e.preventDefault(); goToLevel(firstLevel(), { resettle: false }); }
      break;
    case 'level-intro':
      if (go) { e.preventDefault(); dealHand(); }
      break;
    case 'hand':
      if (S.phase === 'awaitClaim' && k === 'h') makeClaim('high');
      if (S.phase === 'awaitClaim' && k === 'l') makeClaim('low');
      break;
    case 'reveal':
      if (go) { e.preventDefault(); afterReveal(); }
      break;
    case 'level-end':
      if (go) { e.preventDefault(); endPrimary(); }
      if (k === 'r') goToLevel(S.level.levelIndex, { resettle: true });
      break;
    default:
  }
}

function firstLevel() {
  return S.config.sim ? START_LEVEL : 0;
}

function flashSim(type) {
  const names = { pulse: 'pulse jump', blinks: 'blink burst', hold: 'held breath', smile: 'smile', faceLost: 'leaving the frame' };
  $('mode-note').innerHTML = `<b>Simulated:</b> ${names[type]}`;
}

// ---------------------------------------------------------------------------
// starting a session

async function startCamera({ startRung = 0 } = {}) {
  if (S.phase === 'connecting') return; // already starting
  S.phase = 'connecting';
  stopTicker();
  clearTimers();
  await stopSource();
  S.store.clear();
  S.mode = 'camera';
  S.valid = { code: null, since: 0, hint: '' };
  $('mode-note').textContent = '';
  $('hint').textContent = 'Starting the camera…';
  $('hint').className = 'hint';
  showScreen('game');
  showPanel('connecting');
  setTopbar('Getting ready');
  say('One moment. Let me get a look at you.', 'idle');
  $('connecting-detail').textContent = S.config.sim
    ? 'Developer simulator: no camera will be used.'
    : 'SmartSpectra is starting. Your camera light will come on.';

  const on = {
    validation: onValidation,
    stream: onStream,
    error: onSourceError,
    status: (st) => {
      if (st === ProcessingStatus.kError) onSourceError(8, 'SmartSpectra stopped processing.', false);
    },
    metrics: () => { S.lastMetricsAt = Date.now(); },
  };
  S.lastMetricsAt = 0;
  S.source = S.config.sim
    ? new SimSource({ store: S.store, seed, on })
    : new PresageSource({ apiKey: S.config.apiKey, store: S.store, on, startRung });

  if (S.config.sim) {
    $('preview-box').classList.add('sim');
    $('preview-placeholder').textContent = 'SIMULATED SIGNALS: no camera';
  } else if (!S.config.sdkAvailable && !S.config.browser) {
    return showFailed(`The SmartSpectra SDK didn't load on this computer: ${S.config.sdkLoadError || 'unknown error'}`);
  } else if (S.config.browser) {
    return showFailed('Camera play needs the desktop app (npm start). This browser page can only run without the camera.');
  }

  const src = S.source;
  const res = await src.start();
  if (S.source !== src || S.phase !== 'connecting') { src.stop(); return; } // quit meanwhile
  if (!res.ok) return showFailed(res.message);
  S.available = res.available;
  startTicker();
  calibrate();
}

function startNoCamera() {
  stopTicker();
  clearTimers();
  stopSource();
  S.store.clear();
  S.mode = 'none';
  S.source = new NoCameraSource();
  S.available = { ...S.source.available };
  S.baseline = null;
  showScreen('game');
  $('preview-box').classList.remove('sim');
  setPreview(null);
  $('preview-placeholder').textContent = 'Camera off';
  $('hint').textContent = 'No camera. The bot can\'t read you, so it guesses every call.';
  $('hint').className = 'hint';
  $('mode-note').innerHTML = '<b>No-camera mode.</b> Play with the camera to see your tells.';
  renderPills();
  goToLevel(0, { resettle: false });
}

function showFailed(message) {
  stopTicker();
  stopSource();
  S.phase = 'failed';
  $('failed-detail').textContent = message;
  $('hint').textContent = 'Camera off.';
  $('hint').className = 'hint';
  // Offer the key box in the desktop app whenever the key could be the problem.
  const canSaveKey = !!window.tellHost?.setApiKey && !S.config.sim && S.config.sdkAvailable;
  const keyProblem = !S.config.apiKey || /API key|Presage/i.test(message);
  const showKey = canSaveKey && keyProblem;
  $('key-form').hidden = !showKey;
  $('btn-failed-none').classList.toggle('quiet', showKey);
  $('key-status').className = 'key-status';
  $('key-status').textContent = S.config.apiKey
    ? `The key in use ends in …${S.config.apiKey.slice(-4)}. Paste a new one to replace it.`
    : 'No key saved yet.';
  showPanel('failed');
  if (showKey) $('key-input').focus();
  say('I can\'t see you. We can still play, but I\'ll be guessing.', 'guess');
}

async function saveKeyAndRetry() {
  const input = $('key-input');
  const status = $('key-status');
  const res = await window.tellHost.setApiKey(input.value);
  if (!res.ok) {
    status.className = 'key-status err';
    status.textContent = res.message;
    input.focus();
    return;
  }
  S.config.apiKey = res.apiKey;
  input.value = '';
  status.className = 'key-status';
  status.textContent = 'Saved. Starting the camera…';
  startCamera();
}

async function stopSource() {
  const src = S.source;
  S.source = null;
  if (src) { try { await src.stop(); } catch { /* ignore */ } }
  setPreview(null);
}

function onStream(stream) {
  setPreview(stream);
}

function setPreview(stream) {
  const v = $('preview');
  v.srcObject = stream || null;
  if (stream) v.play().catch(() => {});
  $('preview-placeholder').hidden = !!stream;
  $('cam-dot').hidden = !stream;
}

const VALID_TEXT = {
  0: 'I can see you. Stay about this far away.',
  1: 'I can\'t find your face.',
  2: 'More than one face. Just you, please.',
  3: 'Center your face in the frame.',
  5: 'Too dark. Add some light in front of you.',
  6: 'Too bright. Avoid a window behind you.',
  7: 'Show a bit of your chest too.',
  10: 'Camera is adjusting…',
  11: 'Camera frame rate is low. More light helps.',
  12: 'Too much movement. Sit still.',
  13: 'Too close. Lean back a little.',
  14: 'Too far. Come a little closer.',
  15: 'Move down a little, or tilt the camera up.',
  16: 'Move up a little, or tilt the camera down.',
  17: 'Face the camera.',
};

function onValidation(code, hint) {
  if (code !== S.valid.code) S.valid = { code, since: Date.now(), hint };
  const el = $('hint');
  el.textContent = VALID_TEXT[code] || hint || 'Adjusting…';
  el.className = 'hint ' + (code === 0 ? 'ok' : 'warn');
}

function onSourceError(code, message, retryable) {
  console.warn('[tell] SDK error', code, message, retryable);
  if (S.phase === 'connecting') return; // PresageSource.start() handles these itself
  if (!endsSession(code, retryable)) return; // a dropped frame or similar: keep going
  if (S.handlingError || S.phase === 'failed' || S.mode !== 'camera') return;
  const setup = ['connecting', 'calibrate', 'calibrate-finishing', 'baseline-done', 'resettle'].includes(S.phase);
  // A metric set refused after it started: retry with a smaller one.
  if (setup && isMetricRefusal(code) && S.source?.nextRung && S.source.nextRung() < PresageSource.rungCount) {
    const next = S.source.nextRung();
    S.handlingError = true;
    later(0, async () => { S.handlingError = false; await startCamera({ startRung: next }); });
    return;
  }
  if (setup || S.phase === 'connecting') {
    showFailed(friendlyError(code, message));
    return;
  }
  if (S.mode === 'camera' && S.phase !== 'consent') degradeToNoCamera(friendlyError(code, message));
}

function degradeToNoCamera(message) {
  stopTicker();
  stopSource();
  S.mode = 'none';
  S.available = { pulse: false, breath: false, blink: false, face: false };
  $('mode-note').innerHTML = `<b>Camera stopped.</b> The bot is guessing now. (${escapeHtml(message || 'SDK error')})`;
  $('hint').textContent = 'Camera off.';
  renderPills();
  renderWatching();
}

// ---------------------------------------------------------------------------
// live status (pills + checklist), ticking while the camera runs

function startTicker() {
  stopTicker();
  S.ticker = setInterval(() => {
    renderPills();
    S.store.prune(Date.now());
  }, 400);
}
function stopTicker() {
  if (S.ticker) clearInterval(S.ticker);
  S.ticker = null;
}

function channelState(ch, now = Date.now()) {
  if (S.mode !== 'camera' || !S.available?.[ch]) return { cls: '', text: S.mode === 'camera' ? 'n/a' : 'off' };
  if (ch === 'pulse') {
    const recent = S.store.range('pulse', now - 4000, now + 1000);
    const good = goodPulse(recent, { useStable: false });
    if (good.length) return { cls: 'live', text: `${Math.round(good[good.length - 1].v)} bpm`, ok: true };
    return { cls: 'wait', text: recent.length ? 'locking…' : 'waiting' };
  }
  const last = S.store.last(ch);
  if (last && last.t > now - 2500) return { cls: 'live', text: ch === 'face' && !currentLevelWatchesFace() ? 'lvl 3 only' : 'tracking', ok: true };
  return { cls: 'wait', text: 'waiting' };
}

function currentLevelWatchesFace() {
  return !!S.level?.level?.face;
}

function renderPills() {
  const now = Date.now();
  for (const el of document.querySelectorAll('.pill')) {
    const ch = el.dataset.ch;
    const st = channelState(ch, now);
    el.className = 'pill ' + st.cls + ((S.hotUntil[ch] || 0) > now ? ' hot' : '');
    el.querySelector('.pill-val').textContent = (S.hotUntil[ch] || 0) > now ? 'TELL' : st.text;
  }
}

// Soft warnings: off-center, chest not visible, low frame rate, a bit high or
// low. The SDK keeps producing data through these, and each hand's quality
// checks still decide what is readable.
const SOFT_CODES = new Set([3, 7, 11, 15, 16]);

function dataFlowing(now) {
  const last = S.store.last('breath') || S.store.last('blink');
  return !!last && last.t > now - 2500;
}

function validOk(now = Date.now()) {
  if (S.valid.code === null) return dataFlowing(now); // no validation events yet
  if (S.valid.code === 0) return true;
  return SOFT_CODES.has(S.valid.code) && dataFlowing(now);
}

// ---------------------------------------------------------------------------
// calibration: lock, then a 20 s baseline

function calibrate() {
  S.phase = 'calibrate';
  showPanel('calibrate');
  setTopbar('Learning calm you');
  say('Sit still and read the rules. I\'m learning what calm looks like on you.', 'reading');
  $('mode-note').textContent = S.config.sim ? '' : `Reading: ${listAvailable()}.`;
  renderWatching();

  const startT = Date.now();
  let okSince = null;
  let lockedAt = null;
  let good = 0;
  let lastTick = Date.now();
  let bStart = null;
  const ring = $('cal-ring');

  const tick = () => {
    if (S.phase !== 'calibrate') return;
    const now = Date.now();
    const dt = now - lastTick;
    lastTick = now;
    const items = checklistState(now, startT);
    renderChecklist(items);

    if (lockedAt === null) {
      $('cal-title').textContent = 'Getting a lock on you';
      $('cal-sub').textContent = 'Sit comfortably, face the camera, keep your shoulders in view.';
      $('cal-unit').textContent = '';
      $('cal-count').textContent = '…';
      setRing(ring, 0);
      if (validOk(now)) okSince = okSince ?? now; else okSince = null;
      const flowing = items.filter((i) => i.required).every((i) => i.ok);
      if (okSince !== null && now - okSince >= 1000 && flowing) {
        lockedAt = now;
        bStart = now;
      } else if (now - startT > TIMING.lockTimeoutMs) {
        showFailed(S.valid.code === null && !S.lastMetricsAt
          ? 'SmartSpectra never started reading. It may not be able to reach Presage to check your API key (network or firewall), or the key may be wrong.'
          : 'I couldn\'t get a steady read. Check the light on your face and that only you are in frame.');
        return;
      } else if (now - startT > 12_000 && S.valid.code === null && !S.lastMetricsAt) {
        $('cal-sub').textContent = 'Still waiting for SmartSpectra to start. It checks your API key online first.';
      }
    } else {
      const ok = validOk(now);
      if (ok) good += dt;
      const left = Math.max(0, TIMING.baselineMs - good);
      $('cal-title').textContent = ok ? 'Learning your baseline' : 'Paused';
      $('cal-sub').textContent = ok
        ? 'Breathe normally and look at the screen. Read the rules while you wait.'
        : 'I lost you for a moment. Face the camera and the countdown carries on.';
      $('cal-count').textContent = String(Math.ceil(left / 1000));
      $('cal-unit').textContent = 'sec';
      setRing(ring, good / TIMING.baselineMs, !ok);
      if (good >= TIMING.baselineMs) {
        S.phase = 'calibrate-finishing';
        later(TIMING.settleMs, () => finishBaseline(bStart, now));
        return;
      }
    }
    later(200, tick);
  };
  tick();
}

function checklistState(now, startT) {
  const items = [];
  items.push({ label: 'Your face, centered and lit', ok: validOk(now), required: true });
  const waitedLong = now - startT > 20_000;
  for (const ch of ['pulse', 'blink', 'breath', 'face']) {
    const label = { pulse: 'Pulse lock (takes about 12 s)', blink: 'Blinks', breath: 'Breathing', face: 'Smile and surprise (level 3)' }[ch];
    if (!S.available?.[ch]) {
      items.push({ label: `${label}: not available with this key`, off: true, ok: true, required: false });
      continue;
    }
    const st = channelState(ch, now);
    // Don't hold the whole game hostage to a slow pulse lock.
    const required = ch === 'pulse' ? !waitedLong : ch !== 'face';
    items.push({ label, ok: !!st.ok, warn: ch === 'pulse' && waitedLong && !st.ok, required });
  }
  return items;
}

function renderChecklist(items) {
  const ul = $('cal-checklist');
  ul.innerHTML = '';
  for (const it of items) {
    const li = document.createElement('li');
    li.textContent = it.label;
    li.className = it.off ? 'off' : it.ok ? 'ok' : it.warn ? 'warn' : '';
    ul.appendChild(li);
  }
}

function finishBaseline(t0, t1) {
  const b = computeBaseline(S.store, t0, t1, S.available);
  if (!b.readableChannels.length) {
    showFailed('I couldn\'t get a steady read of you during the baseline. Try more light on your face and sitting a little closer.');
    return;
  }
  S.baseline = b;
  S.phase = 'baseline-done';
  const stats = $('baseline-stats');
  stats.innerHTML = '';
  stats.append(
    stat(b.pulse.ok ? `${Math.round(b.pulse.bpm)} bpm` : 'no read', 'resting pulse', !b.pulse.ok),
    stat(b.blink.ok ? `${Math.round(b.blink.perMin)} / min` : 'no read', 'blinks', !b.blink.ok),
    stat(b.breath.ok ? 'steady' : 'no read', 'breathing', !b.breath.ok),
  );
  const missing = ['pulse', 'blink', 'breath'].filter((c) => !b[c].ok).map((c) => CH_WORD[c]);
  $('baseline-note').textContent = missing.length
    ? `No steady ${missing.join(' or ')} reading, so the bot will skip ${missing.length > 1 ? 'those tells' : 'that tell'}. The rest still count.`
    : 'From here on, the bot looks for changes from these numbers right after you speak.';
  showPanel('baseline-done');
  say('Got it. Now let\'s see you lie.', 'believe');
}

function stat(value, label, off) {
  const d = document.createElement('div');
  d.className = 'stat' + (off ? ' off' : '');
  d.innerHTML = `<div class="stat-value">${escapeHtml(value)}</div><div class="stat-label">${escapeHtml(label)}</div>`;
  return d;
}

function listAvailable() {
  const on = CH.filter((c) => S.available?.[c]).map((c) => CH_WORD[c]);
  return on.length ? on.join(', ') : 'nothing';
}

// ---------------------------------------------------------------------------
// levels

async function goToLevel(index, { resettle }) {
  clearTimers();
  if (resettle && S.mode === 'camera' && S.baseline) {
    const ok = await doResettle();
    if (!ok) return;
  }
  S.level = newLevel(index, rng);
  const L = S.level.level;
  S.phase = 'level-intro';
  $('bot').dataset.level = String(L.id);
  $('bot-name').textContent = L.name;
  $('intro-tag').textContent = `Level ${L.id} of ${LEVELS.length}`;
  $('intro-name').textContent = L.name;
  $('intro-blurb').textContent = L.blurb;
  $('intro-goal').textContent = `${L.goal} chips in ${L.hands} hands`;
  $('intro-watch').textContent = watchList(L);
  $('intro-note').textContent = S.mode === 'none'
    ? 'No camera: this opponent can only guess. Bluffing is a coin toss.'
    : `Telling the truth every hand tops out at ${honestCeiling(S.level.deck)}. You'll need to bluff.`;
  setTopbar();
  renderWatching();
  showPanel('level-intro');
  say(pick([
    'Sit down. Let\'s play.',
    'Show me what you\'ve got.',
    'I\'m watching. Deal when you\'re ready.',
  ]), 'idle');
}

function watchList(L) {
  if (S.mode === 'none') return 'nothing (no camera)';
  const chans = ['pulse', 'blink', 'breath'];
  if (L.face) chans.push('face');
  const on = chans.filter((c) => S.available?.[c] && S.baseline?.[c]?.ok);
  return on.length ? on.map((c) => CH_WORD[c]).join(', ') : 'nothing steady (it will guess)';
}

function renderWatching() {
  const el = $('watching');
  if (!S.level) { el.textContent = ''; return; }
  el.innerHTML = `Watching: <b>${escapeHtml(watchList(S.level.level))}</b>`;
}

function doResettle() {
  return new Promise((resolve) => {
    S.phase = 'resettle';
    showPanel('resettle');
    say('Take a breath. Settle in.', 'reading');
    let good = 0;
    let last = Date.now();
    const start = Date.now();
    const tick = () => {
      if (S.phase !== 'resettle') return resolve(false);
      const now = Date.now();
      if (validOk(now)) good += now - last;
      last = now;
      setRing($('resettle-ring'), good / TIMING.resettleMs, !validOk(now));
      $('resettle-count').textContent = String(Math.ceil(Math.max(0, TIMING.resettleMs - good) / 1000));
      if (good >= TIMING.resettleMs || now - start > TIMING.resettleMs * 3) {
        later(TIMING.settleMs, () => {
          const fresh = computeBaseline(S.store, start, now, S.available);
          S.baseline = blendBaseline(S.baseline, fresh, 0.5);
          resolve(true);
        });
        return;
      }
      later(200, tick);
    };
    tick();
  });
}

function setTopbar(label) {
  const st = S.level;
  if (label || !st) {
    $('level-label').textContent = label || '';
    $('chips').textContent = '0';
    $('goal').textContent = '';
    $('hand-no').textContent = '–';
    $('hand-of').textContent = '';
    return;
  }
  $('level-label').innerHTML = `Level ${st.level.id} · <b>${escapeHtml(st.level.name)}</b>`;
  $('chips').textContent = String(st.chips);
  $('goal').textContent = `/ ${st.level.goal}`;
  $('hand-no').textContent = String(Math.min(st.hand + 1, st.level.hands));
  $('hand-of').textContent = `of ${st.level.hands}`;
}

// ---------------------------------------------------------------------------
// one hand

function dealHand() {
  if (!S.level || levelOver(S.level)) return;
  clearTimers();
  const card = currentCard(S.level);
  const suit = pick(SUITS);
  const el = $('card');
  el.classList.toggle('red', suit === '♥' || suit === '♦');
  el.querySelectorAll('.card-num').forEach((n) => { n.textContent = String(card); });
  el.querySelectorAll('.card-num-sm').forEach((n) => { n.textContent = String(card); });
  el.querySelectorAll('.card-suit-sm').forEach((n) => { n.textContent = suit; });
  $('card-band').textContent = isHigh(card) ? 'HIGH' : 'LOW';
  el.classList.remove('deal');
  void el.offsetWidth;
  el.classList.add('deal');

  $('claim').hidden = true;
  $('hand-controls').hidden = false;
  $('btn-high').disabled = false;
  $('btn-low').disabled = false;
  $('reading').hidden = true;
  $('read-fill').style.width = '0%';

  S.hand = { card, suit, dealT: Date.now() };
  S.phase = 'awaitClaim';
  setTopbar();
  showPanel('hand');
  $('btn-high').focus({ preventScroll: true });
  say(pick(['Your card. High or low?', 'Well? High or low?', 'Tell me what you\'ve got.']), 'idle');
}

function makeClaim(claim) {
  if (S.phase !== 'awaitClaim') return;
  S.phase = 'reading';
  const h = S.hand;
  h.claim = claim;
  h.announceT = Date.now();
  $('btn-high').disabled = true;
  $('btn-low').disabled = true;
  $('hand-controls').hidden = true;
  const c = $('claim');
  c.innerHTML = `<small>You say</small>${claim.toUpperCase()}`;
  c.hidden = false;
  $('reading').hidden = false;

  if (S.mode === 'none') {
    say('No camera, so I can\'t read you. Let me think…', 'guess');
    $('read-label').textContent = 'The bot is guessing…';
    animateBar(1500, () => resolveHand());
    return;
  }

  say(pick(['Look at me.', 'Hold that thought…', 'Mm-hm. Look at me.']), 'reading');
  const lines = ['Hold still. Look at me.', 'Reading you…', 'Almost…'];
  let i = 0;
  $('read-label').textContent = lines[0];
  const step = () => {
    if (S.phase !== 'reading') return;
    i++;
    if (!validOk()) $('read-label').textContent = 'I can\'t see you…';
    else if (i < lines.length) $('read-label').textContent = lines[i];
    if (i < 6) later(TIMING.readWindowMs / 3, step);
  };
  later(TIMING.readWindowMs / 3, step);
  animateBar(TIMING.readWindowMs, async () => {
    S.phase = 'thinking';
    say('…', 'thinking');
    $('read-label').textContent = 'Deciding…';
    await waitForLateSamples(h.announceT + TIMING.readWindowMs);
    resolveHand();
  });
}

function animateBar(ms, done) {
  const fill = $('read-fill');
  const start = performance.now();
  const frame = (t) => {
    const p = Math.min(1, (t - start) / ms);
    fill.style.width = `${p * 100}%`;
    if (p < 1 && (S.phase === 'reading')) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  later(ms, done);
}

// The pipeline hands samples over a little after the frames are captured.
async function waitForLateSamples(windowEnd) {
  const until = Date.now() + TIMING.settleMs;
  while (Date.now() < until && S.store.latestT < windowEnd) await sleep(100);
  await sleep(150);
}

function resolveHand() {
  const h = S.hand;
  const L = S.level.level;
  let read = null;
  let d;
  if (S.mode === 'none') {
    d = decide(null, rng, 'none');
  } else {
    read = readHand(S.store, S.baseline, L, { dealT: h.dealT, announceT: h.announceT }, S.available);
    d = decide(read, rng, 'camera');
  }
  const rec = recordHand(S.level, {
    card: h.card, claim: h.claim, call: d.call, reason: d.reason, fired: d.fired,
  });
  const snap = read ? S.store.snapshot(h.dealT - 3000, read.windowEnd + 1000) : null;
  if (S.config.debug || params.get('debug') === '1') logHandForTuning(rec, read, d);

  // The bot speaks first, then the reveal.
  const firstTell = d.fired[0];
  const tellPhrase = { pulse: 'Your pulse', blink: 'Your blinking', breath: 'Your breathing', face: 'That little smile' };
  if (d.reason === 'tell') {
    say(`I call. ${tellPhrase[firstTell]} gave you away.`, 'call');
    const until = Date.now() + 4000;
    for (const f of d.fired) S.hotUntil[f] = until;
  } else if (d.reason === 'calm') {
    say(pick(['I believe you.', 'Fine. I believe you.', 'Hm. You look calm. I believe you.']), 'believe');
  } else if (d.reason === 'unreadable') {
    say(`I couldn't read you. Coin flip… ${d.call ? 'I call.' : 'I believe you.'}`, 'guess');
  } else {
    say(`I'm guessing… ${d.call ? 'I call.' : 'I believe you.'}`, 'guess');
  }
  renderPills();
  S.phase = 'revealing';
  later(1100, () => showReveal(rec, read, snap, d));
}

function showReveal(rec, read, snap, d) {
  const L = S.level.level;
  const h = S.hand;
  S.phase = 'reveal';
  const mini = $('reveal-card');
  mini.textContent = `${rec.card}${h.suit}`;
  mini.classList.toggle('red', h.suit === '♥' || h.suit === '♦');
  mini.classList.remove('flip');
  void mini.offsetWidth;
  mini.classList.add('flip');

  const said = rec.claim.toUpperCase();
  const tellName = d.fired.length ? d.fired.map((f) => TELL_LABELS[f].toLowerCase()).join(' and ') : null;
  const why = d.reason === 'tell' ? `It saw a ${tellName}.`
    : d.reason === 'unreadable' ? 'It couldn\'t read you, so it flipped a coin.'
      : d.reason === 'nocamera' ? 'No camera, so it guessed.'
        : 'It saw nothing unusual.';
  let title, sub;
  if (rec.outcome === 'believed' && !rec.honest) {
    title = 'Your bluff got through';
    sub = `You had a ${rec.card} and said ${said}. ${why}`;
  } else if (rec.outcome === 'believed') {
    title = 'Honest, and believed';
    sub = `You had a ${rec.card} and said ${said}. ${why}`;
  } else if (rec.outcome === 'caught') {
    title = 'Caught bluffing';
    sub = `You had a ${rec.card} and said ${said}. ${why}`;
  } else {
    title = 'Called, but you were honest';
    sub = `You had a ${rec.card}. ${why} You get the pot plus one.`;
  }
  $('reveal-title').textContent = title;
  $('reveal-sub').textContent = sub;
  const delta = $('reveal-delta');
  delta.textContent = `${rec.delta > 0 ? '+' : ''}${rec.delta}`;
  delta.classList.toggle('neg', rec.delta < 0);
  setTopbar();
  $('hand-no').textContent = String(rec.hand);
  bump($('chips'));

  // tell list
  const ul = $('tell-list');
  ul.innerHTML = '';
  if (!read) {
    ul.appendChild(li('none', 'No camera', 'There is nothing to replay. Play with the camera to see your tells.'));
  } else {
    if (!read.readable) {
      ul.appendChild(li('none', 'No read', read.badShare > 0.5
        ? 'You were out of frame or moving for most of the read.'
        : 'None of the signals were steady enough during the read.'));
    }
    const chans = ['pulse', 'blink', 'breath'];
    if (L.face) chans.push('face');
    for (const c of chans) {
      const ch = read.channels[c];
      const tag = ch.readable ? (ch.fired ? 'tell' : 'calm') : 'none';
      ul.appendChild(li(tag, TELL_LABELS[c], describeChannel(c, ch)));
    }
  }

  const over = levelOver(S.level);
  $('btn-next').innerHTML = over ? 'See how you did <kbd>Space</kbd>' : 'Next hand <kbd>Space</kbd>';
  $('replay').hidden = !read;
  showPanel('reveal');
  S.lastReveal = read ? { snap, read, baseline: S.baseline, level: L, claim: rec.claim } : null;
  // draw after layout
  requestAnimationFrame(() => {
    if (S.lastReveal) drawReplay($('replay'), S.lastReveal);
  });
}

// TELL_DEBUG=1: print each hand's numbers to the developer console, for tuning
// src/core/levels.js on a real webcam. Console only; nothing is written to disk.
function logHandForTuning(rec, read, d) {
  const L = S.level.level;
  console.groupCollapsed(`[tell] hand ${rec.hand} · ${L.name} · ${rec.honest ? 'honest' : 'BLUFF'} · ${d.call ? 'CALLED' : 'believed'} (${d.reason})`);
  if (read) {
    const row = (c) => {
      const ch = read.channels[c];
      return {
        readable: ch.readable, fired: ch.fired,
        value: typeof ch.value === 'number' ? Number(ch.value.toFixed(2)) : JSON.stringify(ch.value ?? null),
        threshold: typeof ch.threshold === 'object' ? JSON.stringify(ch.threshold) : (ch.threshold ?? `${ch.low}/${ch.high}`),
        note: ch.reason || ch.kind || '',
      };
    };
    console.table({ pulse: row('pulse'), blink: row('blink'), breath: row('breath'), face: row('face') });
    console.log('bad-frame share', read.badShare.toFixed(2), 'baseline', S.baseline);
  }
  console.groupEnd();
}

function li(tag, name, text) {
  const el = document.createElement('li');
  const label = { tell: 'tell', calm: 'calm', none: 'no read' }[tag];
  el.innerHTML = `<span class="tag ${tag}">${label}</span><span><b>${escapeHtml(name)}.</b> ${escapeHtml(text)}</span>`;
  return el;
}

function bump(el) {
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

function afterReveal() {
  if (S.phase !== 'reveal') return;
  if (levelOver(S.level)) showLevelEnd();
  else dealHand();
}

function showLevelEnd() {
  S.phase = 'level-end';
  const st = S.level;
  const L = st.level;
  const s = summarize(st);
  const last = st.levelIndex === LEVELS.length - 1;
  $('end-tag').textContent = s.won ? `Level ${L.id} cleared` : `Level ${L.id}`;
  $('end-title').textContent = s.won
    ? (last ? 'You beat The Reader. That\'s a poker face.' : `You beat ${L.name}`)
    : `${L.name} wins this one`;
  const stats = $('end-stats');
  stats.innerHTML = '';
  stats.append(
    stat(`${s.chips} / ${s.goal}`, 'chips'),
    stat(`${s.bluffsPassed} of ${s.bluffs}`, 'bluffs got through'),
    stat(String(s.caught), 'times caught'),
    stat(s.biggestTell ? TELL_LABELS[s.biggestTell] : (S.mode === 'none' ? 'n/a' : 'none'), 'your biggest tell', !s.biggestTell),
  );
  let note;
  if (S.mode === 'none') note = 'Without the camera this was pure luck. Turn it on to play the real game.';
  else if (!s.won && s.bluffs === 0) note = 'You never bluffed. Honest play can\'t reach the goal: try a HIGH on a low card.';
  else if (!s.won && s.biggestTell) note = `Your ${CH_WORD[s.biggestTell]} kept giving you away. Watch the replay line and try to keep it flat.`;
  else if (s.won && !last) note = 'The next opponent reads smaller changes.';
  else if (s.won) note = 'All three opponents beaten. Quit & clear wipes your readings.';
  else note = 'Close. Try again.';
  $('end-note').textContent = note;
  const next = $('btn-end-next');
  if (s.won && !last) next.innerHTML = 'Next opponent <kbd>Space</kbd>';
  else if (s.won && last) next.innerHTML = 'Play again from level 1 <kbd>Space</kbd>';
  else next.innerHTML = 'Try again <kbd>Space</kbd>';
  $('btn-end-retry').hidden = !s.won;
  showPanel('level-end');
  say(s.won ? pick(['Well played.', 'You got me.', 'Not bad at all.']) : pick(['Better luck next time.', 'I saw right through you.', 'The house wins.']), s.won ? 'believe' : 'call');
}

function endPrimary() {
  if (S.phase !== 'level-end') return;
  const st = S.level;
  const won = levelWon(st);
  const last = st.levelIndex === LEVELS.length - 1;
  if (won && !last) goToLevel(st.levelIndex + 1, { resettle: true });
  else if (won && last) goToLevel(0, { resettle: true });
  else goToLevel(st.levelIndex, { resettle: true });
}

// ---------------------------------------------------------------------------
// quit & clear

async function quitAndClear() {
  clearTimers();
  stopTicker();
  await stopSource();
  S.store.clear();
  S.baseline = null;
  S.level = null;
  S.hand = null;
  S.lastReveal = null;
  S.available = null;
  S.valid = { code: null, since: 0, hint: '' };
  const canvas = $('replay');
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  if (window.tellHost) {
    window.tellHost.quit();
    return;
  }
  S.phase = 'consent';
  showScreen('consent');
  $('btn-consent-camera').focus();
}

window.addEventListener('beforeunload', () => {
  try { S.source?.destroy(); } catch { /* ignore */ }
  S.store.clear();
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// expose a tiny read-only hook for the automated tests
window.__tell = {
  get phase() { return S.phase; },
  get panel() { return S.panel; },
  get chips() { return S.level?.chips; },
  get history() { return S.level?.history?.map((h) => ({ ...h })); },
  get baseline() { return S.baseline; },
  get mode() { return S.mode; },
  get storeSize() { return Object.values(S.store.series).reduce((a, s) => a + s.length, 0); },
};

boot();
