// main.js
// Electron main process for Tell. Based on Presage's electron-quickstart:
// one window, the SmartSpectra IPC bridge, camera permission limited to our
// own bundled page, and no navigation away from it.

'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { cleanKey, parseEnvFile, saveKey } = require('./keyfile');

// Packaged builds ship the native runtime as an extra resource (see the
// quickstart). Point the binding at it before it loads.
if (app.isPackaged) {
  const LIB = {
    darwin: 'libsmartspectra_capi.dylib',
    win32: 'smartspectra_capi.dll',
    linux: 'libsmartspectra_capi.so',
  }[process.platform];
  if (LIB) process.env.SMARTSPECTRA_CAPI_PATH = path.join(process.resourcesPath, 'smartspectra', LIB);
}

// Test hook only: lets the automated Electron test feed Chromium's fake camera.
if (process.env.TELL_FAKE_CAMERA === '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');

// The SDK is only loaded for real camera play. In simulator mode we skip it,
// so the simulator also runs on machines the SDK doesn't support.
const SIM = process.env.TELL_SIM === '1';
let bindSmartSpectraIpc = null;
let sdkLoadError = null;
if (!SIM) {
  try {
    ({ bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main'));
  } catch (err) {
    sdkLoadError = err.message || String(err);
    console.error('[tell] SmartSpectra SDK failed to load:', sdkLoadError);
  }
}

// API key: PRESAGE_API_KEY from the environment, or from a .env file next to
// this script (the game can also save one there when you paste the key into
// it). The key never leaves this machine except to Presage's own
// authentication service, which the SDK talks to.
function keyFile() {
  if (process.env.TELL_ENV_FILE) return process.env.TELL_ENV_FILE; // tests
  return app.isPackaged ? path.join(app.getPath('userData'), '.env') : path.join(__dirname, '.env');
}

function readApiKey() {
  if (process.env.PRESAGE_API_KEY) return cleanKey(process.env.PRESAGE_API_KEY);
  const files = [keyFile(), path.join(__dirname, '.env'), path.join(process.cwd(), '.env')];
  for (const file of files) {
    const k = parseEnvFile(file);
    if (k) return k;
  }
  return '';
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#0d1210',
    title: 'Tell',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'dist', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  if (bindSmartSpectraIpc) bindSmartSpectraIpc(win);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html'));
  if (process.env.TELL_DEVTOOLS === '1' || process.env.TELL_DEBUG === '1') {
    win.webContents.openDevTools({ mode: 'detach' });
  }
  return win;
}

ipcMain.handle('tell:config', () => ({
  apiKey: readApiKey(),
  sim: SIM,
  debug: process.env.TELL_DEBUG === '1',
  sdkAvailable: !!bindSmartSpectraIpc,
  sdkLoadError,
  platform: process.platform,
  version: app.getVersion(),
}));

// Save a key pasted into the game window.
ipcMain.handle('tell:set-key', (_event, input) => {
  const key = cleanKey(input);
  if (!key) {
    return { ok: false, message: 'That doesn\'t look like an API key. Copy it again from your Presage dashboard.' };
  }
  try {
    saveKey(keyFile(), key);
  } catch (err) {
    return { ok: false, message: `Couldn't save the key: ${err.message}` };
  }
  process.env.PRESAGE_API_KEY = key; // use it right away
  return { ok: true, apiKey: key };
});

ipcMain.on('tell:quit', () => app.quit());

app.whenReady().then(() => {
  // Camera only, video only, and only for our own bundled page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    const mediaTypes = (details && details.mediaTypes) || [];
    const cameraOnly = mediaTypes.length === 1 && mediaTypes[0] === 'video';
    callback(permission === 'media' && cameraOnly && url.startsWith('file://'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) =>
    permission === 'media' && String(origin || '').startsWith('file://'));

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Everything Tell knows about you lives in the window's memory. Closing the
// window ends the SDK session (bindSmartSpectraIpc tears it down) and drops it.
app.on('window-all-closed', () => app.quit());
