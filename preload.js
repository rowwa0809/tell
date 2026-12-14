// preload.js
// Bundled by esbuild into dist/preload.js (a sandboxed preload can only
// require 'electron', so the SmartSpectra bridge is inlined at build time).

'use strict';

// SmartSpectra's own bridge: exposes window.__smartspectraBridge.
require('@smartspectra/node-sdk/preload');

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tellHost', {
  getConfig: () => ipcRenderer.invoke('tell:config'),
  setApiKey: (key) => ipcRenderer.invoke('tell:set-key', String(key || '')),
  quit: () => ipcRenderer.send('tell:quit'),
});
