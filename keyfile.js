// keyfile.js
// Reading and saving the Presage API key in a local .env file. Kept apart
// from main.js so it can be unit tested without Electron.

'use strict';

const fs = require('fs');
const path = require('path');

const KEY_RE = /^[^\s"'`=]{8,300}$/;

// Accepts what people actually paste: the bare key, "PRESAGE_API_KEY=...",
// with or without quotes and stray spaces.
function cleanKey(input) {
  const k = String(input || '')
    .trim()
    .replace(/^PRESAGE_API_KEY\s*=\s*/i, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
  return KEY_RE.test(k) ? k : '';
}

// Reads a .env file. Handles UTF-8, UTF-8 with BOM and UTF-16 (what
// PowerShell's `echo ... > .env` writes), and a file holding only the key.
function parseEnvFile(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return ''; }
  let text = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
    ? buf.toString('utf16le')
    : buf.toString('utf8');
  text = text.replace(/^﻿/, '');
  const m = text.match(/^\s*PRESAGE_API_KEY\s*=\s*(.+?)\s*$/m);
  if (m) return cleanKey(m[1]);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return lines.length === 1 ? cleanKey(lines[0]) : '';
}

function saveKey(file, key) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `PRESAGE_API_KEY=${key}\n`, { encoding: 'utf8', mode: 0o600 });
}

module.exports = { cleanKey, parseEnvFile, saveKey };
