// Launches the real Electron app (main process, preload, SmartSpectra native
// runtime) and checks the paths that don't need a real API key or camera.
// Linux needs a display: run under xvfb-run. Usage: xvfb-run -a node test/e2e/electron.mjs

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const electronBin = require(path.join(root, 'node_modules', 'electron'));
const shotsDir = process.env.TELL_SHOTS || null;

async function launch(env) {
  const app = await electron.launch({
    executablePath: electronBin,
    args: ['--no-sandbox', root],
    cwd: root,
    env: { ...process.env, PRESAGE_API_KEY: '', ...env },
  });
  const page = await app.firstWindow();
  const logs = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  await page.waitForFunction(() => !!window.__tell);
  return { app, page, logs };
}

const results = [];
async function check(name, env, fn) {
  const t = Date.now();
  let ctx;
  try {
    ctx = await launch(env);
    await fn(ctx);
    results.push([name, 'ok', Date.now() - t]);
  } catch (err) {
    results.push([name, 'FAIL', Date.now() - t, err.message + (ctx ? `\n     logs: ${ctx.logs.slice(-8).join(' | ')}` : '')]);
  } finally {
    if (ctx) await ctx.app.close().catch(() => {});
  }
}

await check('preload bridge and config reach the page', { TELL_SIM: '1' }, async ({ page }) => {
  const info = await page.evaluate(async () => ({
    bridge: typeof window.__smartspectraBridge,
    host: typeof window.tellHost,
    config: await window.tellHost.getConfig(),
    node: typeof window.require,
  }));
  assert.equal(info.bridge, 'object', 'SmartSpectra bridge exposed');
  assert.equal(info.host, 'object');
  assert.equal(info.config.sim, true);
  assert.equal(info.node, 'undefined', 'no Node.js in the page');
});

await check('simulator runs inside Electron', { TELL_SIM: '1' }, async ({ page }) => {
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__tell.panel === 'calibrate', null, { timeout: 15000 });
  assert.equal(await page.isVisible('#sim-banner'), true, 'simulated banner shown');
});

await check('real SDK loads; missing API key falls back with a clear message', {}, async ({ page }) => {
  const cfg = await page.evaluate(() => window.tellHost.getConfig());
  assert.equal(cfg.sdkAvailable, true, `SDK loaded (${cfg.sdkLoadError || ''})`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__tell.panel === 'failed', null, { timeout: 15000 });
  assert.match(await page.textContent('#failed-detail'), /API key/);
  await page.keyboard.press('n');
  await page.waitForFunction(() => window.__tell.panel === 'level-intro');
});

await check('real SDK with a fake camera and a bogus key fails safely', { PRESAGE_API_KEY: 'not-a-real-key', TELL_FAKE_CAMERA: '1' }, async ({ page }) => {
  await page.keyboard.press('Enter');
  // Depending on the network, the SDK reports a rejected key or an unreachable
  // server. Either way the player must land on the fallback screen.
  await page.waitForFunction(() => window.__tell.panel === 'failed', null, { timeout: 90000 });
  const detail = await page.textContent('#failed-detail');
  console.log(`     SDK said: "${detail}"`);
  assert.match(detail, /API key|Presage/);
  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'electron-bogus-key.png') });
  await page.keyboard.press('n');
  await page.waitForFunction(() => window.__tell.panel === 'level-intro');
});

let failed = 0;
for (const [name, status, ms, msg] of results) {
  console.log(`${status === 'ok' ? 'ok  ' : 'FAIL'} ${name} (${(ms / 1000).toFixed(1)} s)${msg ? `\n     ${msg}` : ''}`);
  if (status !== 'ok') failed++;
}
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
