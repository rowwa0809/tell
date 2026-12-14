import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { cleanKey, parseEnvFile, saveKey } = require('../../keyfile.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tell-key-'));
const file = (name, content) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
};

test('cleanKey accepts what people paste', () => {
  assert.equal(cleanKey('abcDEF123456'), 'abcDEF123456');
  assert.equal(cleanKey('  abcDEF123456 \r\n'), 'abcDEF123456');
  assert.equal(cleanKey('PRESAGE_API_KEY=abcDEF123456'), 'abcDEF123456');
  assert.equal(cleanKey('"abcDEF123456"'), 'abcDEF123456');
  assert.equal(cleanKey('abc'), '', 'too short');
  assert.equal(cleanKey('two words here'), '', 'spaces');
  assert.equal(cleanKey(''), '');
});

test('reads a normal .env, with Windows line endings', () => {
  assert.equal(parseEnvFile(file('a.env', 'PRESAGE_API_KEY=abcDEF123456\r\n')), 'abcDEF123456');
  assert.equal(parseEnvFile(file('b.env', '# comment\nOTHER=1\nPRESAGE_API_KEY = "abcDEF123456"\n')), 'abcDEF123456');
});

test('reads a file holding only the key (PowerShell Set-Content without the name)', () => {
  assert.equal(parseEnvFile(file('c.env', 'abcDEF123456\r\n')), 'abcDEF123456');
});

test('reads UTF-16 and BOM files (PowerShell echo > .env)', () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('PRESAGE_API_KEY=abcDEF123456\r\n', 'utf16le')]);
  assert.equal(parseEnvFile(file('d.env', utf16)), 'abcDEF123456');
  assert.equal(parseEnvFile(file('e.env', '﻿PRESAGE_API_KEY=abcDEF123456\n')), 'abcDEF123456');
});

test('missing or unrelated files give no key', () => {
  assert.equal(parseEnvFile(path.join(dir, 'nope.env')), '');
  assert.equal(parseEnvFile(file('f.env', 'OTHER=1\nMORE=2\n')), '');
});

test('saveKey writes a file parseEnvFile reads back', () => {
  const p = path.join(dir, 'sub', '.env');
  saveKey(p, 'abcDEF123456');
  assert.equal(fs.readFileSync(p, 'utf8'), 'PRESAGE_API_KEY=abcDEF123456\n');
  assert.equal(parseEnvFile(p), 'abcDEF123456');
});
