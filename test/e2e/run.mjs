// End-to-end checks: plays the real UI in headless Chromium.
// Uses the developer simulator (?sim=1) and the no-camera mode, so it needs
// no camera and no API key. Run with: npm run test:e2e
// Needs Playwright with Chromium (npm i -D playwright && npx playwright install chromium).

import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pageUrl = (q) => `${pathToFileURL(path.join(root, 'index.html')).href}?${q}`;
const shotsDir = process.env.TELL_SHOTS || null;

const results = [];
async function check(name, fn) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const t = Date.now();
  try {
    await fn(page);
    assert.deepEqual(errors, [], 'no page errors');
    results.push([name, 'ok', Date.now() - t]);
  } catch (err) {
    results.push([name, 'FAIL', Date.now() - t, err.message]);
  } finally {
    await browser.close();
  }
}

const tell = (page, expr) => page.evaluate(`window.__tell.${expr}`);
const waitPanel = (page, name, timeout = 30000) =>
  page.waitForFunction((n) => window.__tell.panel === n, name, { timeout });
const shot = async (page, name) => {
  if (!shotsDir) return;
  await page.waitForTimeout(450); // let the panel fade in
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};

async function calibrateSim(page, seed = 7) {
  await page.goto(pageUrl(`sim=1&fast=1&seed=${seed}`));
  await page.keyboard.press('Enter');
  await waitPanel(page, 'calibrate');
  await waitPanel(page, 'baseline-done');
  const b = await tell(page, 'baseline');
  assert.ok(b.pulse.ok && b.blink.ok && b.breath.ok && b.face.ok, 'all channels calibrated');
  await page.keyboard.press('Space');
  await waitPanel(page, 'level-intro');
}

// Play one hand, starting from the level intro or the previous reveal. inject: '2' blink burst, '3' hold breath, '4' smile, '5' leave frame.
async function playHand(page, claimFor, inject) {
  await page.keyboard.press('Space');
  await waitPanel(page, 'hand');
  await page.waitForFunction(() => window.__tell.phase === 'awaitClaim');
  const card = Number(await page.textContent('#card .card-num'));
  const claim = claimFor(card);
  await page.keyboard.press(claim === 'high' ? 'h' : 'l');
  if (inject) {
    await page.waitForTimeout(300);
    await page.keyboard.press(inject);
  }
  await waitPanel(page, 'reveal', 15000);
  const hist = await tell(page, 'history');
  return { card, claim, rec: hist[hist.length - 1] };
}

await check('sim: a full level plays out, tells decide the calls', async (page) => {
  await calibrateSim(page, 7);
  await shot(page, 'e2e-intro');
  const plays = [];
  for (let i = 0; i < 8; i++) {
    // Say HIGH every hand (bluffing on the low cards) and sit still.
    plays.push(await playHand(page, () => 'high'));
    if (i === 0) await shot(page, 'e2e-reveal-calm');
  }
  for (const p of plays) {
    assert.equal(p.rec.reason, p.rec.call ? 'tell' : 'calm', 'calm sim player: no guessing');
  }
  const chips = await tell(page, 'chips');
  const sum = plays.reduce((a, p) => a + p.rec.delta, 0);
  assert.equal(chips, sum, 'chips match the hand results');
  await page.keyboard.press('Space');
  await waitPanel(page, 'level-end');
  await shot(page, 'e2e-level-end');
});

await check('sim: blink burst and held breath get caught, calm bluff passes', async (page) => {
  await calibrateSim(page, 11);
  const seen = { blink: false, breath: false };
  for (let i = 0; i < 8; i++) {
    const inject = i % 3 === 0 ? '2' : i % 3 === 1 ? '3' : undefined;
    const r = await playHand(page, () => 'high', inject);
    if (inject === '2') {
      assert.ok(r.rec.call && r.rec.fired.includes('blink'), `hand ${i + 1}: blink burst caught`);
      seen.blink = true;
      if (!r.rec.honest) await shot(page, 'e2e-reveal-caught');
    }
    if (inject === '3') {
      assert.ok(r.rec.call && r.rec.fired.includes('breath'), `hand ${i + 1}: held breath caught`);
      seen.breath = true;
    }
    // the replay canvas has been drawn
    const drawn = await page.evaluate(() => {
      const c = document.getElementById('replay');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let k = 3; k < d.length; k += 4) if (d[k]) n++;
      return n;
    });
    assert.ok(drawn > 1000, 'replay drawn');
  }
  assert.ok(seen.blink && seen.breath);
});

await check('sim: leaving the frame makes the bot say it could not read you', async (page) => {
  await calibrateSim(page, 5);
  const r = await playHand(page, () => 'high', '5');
  assert.equal(r.rec.reason, 'unreadable');
  const speech = await page.textContent('#speech');
  assert.match(speech, /couldn't read you/i);
  await shot(page, 'e2e-unreadable');
});

await check('sim: level 3 watches for a smile, level 1 does not', async (page) => {
  await calibrateSim(page, 9);
  assert.equal(await page.textContent('.pill[data-ch="face"] .pill-val'), 'lvl 3 only');
  const r1 = await playHand(page, () => 'high', '4');
  assert.ok(!r1.rec.fired.includes('face'), 'level 1 ignores the face');

  await page.goto(pageUrl('sim=1&fast=1&seed=9&level=3'));
  await page.keyboard.press('Enter');
  await waitPanel(page, 'baseline-done');
  await page.keyboard.press('Space');
  await waitPanel(page, 'level-intro');
  assert.match(await page.textContent('#intro-name'), /The Reader/);
  assert.match(await page.textContent('#intro-watch'), /smile/);
  const r3 = await playHand(page, () => 'high', '4');
  assert.ok(r3.rec.call && r3.rec.fired.includes('face'), 'level 3 catches the smile');
  await shot(page, 'e2e-level3-smile');
});

await check('no camera: the bot guesses and the game still works', async (page) => {
  await page.goto(pageUrl('seed=3'));
  await page.keyboard.press('n');
  await waitPanel(page, 'level-intro');
  const watch = await page.textContent('#intro-watch');
  assert.match(watch, /no camera/);
  const r = await playHand(page, (c) => (c >= 6 ? 'high' : 'low'));
  assert.equal(r.rec.reason, 'nocamera');
  const list = await page.textContent('#tell-list');
  assert.match(list, /No camera/);
  await shot(page, 'e2e-nocamera');
});

await check('browser page without the desktop app falls back cleanly', async (page) => {
  await page.goto(pageUrl('seed=4'));
  await page.keyboard.press('Enter');
  await waitPanel(page, 'failed');
  const msg = await page.textContent('#failed-detail');
  assert.match(msg, /desktop app/);
  await page.keyboard.press('n');
  await waitPanel(page, 'level-intro');
});

await check('quit & clear wipes the readings and returns to consent', async (page) => {
  await calibrateSim(page, 6);
  assert.ok((await tell(page, 'storeSize')) > 100);
  await page.click('#btn-quit');
  await page.waitForFunction(() => window.__tell.phase === 'consent');
  assert.equal(await tell(page, 'storeSize'), 0);
  assert.equal(await tell(page, 'baseline'), null);
  assert.equal(await page.isVisible('#consent'), true);
});

let failed = 0;
for (const [name, status, ms, msg] of results) {
  console.log(`${status === 'ok' ? 'ok  ' : 'FAIL'} ${name} (${(ms / 1000).toFixed(1)} s)${msg ? `\n     ${msg}` : ''}`);
  if (status !== 'ok') failed++;
}
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
