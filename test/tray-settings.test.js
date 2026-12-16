'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./support/main-wiring');
const {
  DEFAULT_SETTINGS, normalizeSettings, readTraySettings, writeTraySettings,
} = require('../src/main/tray/settings');

test('a missing settings file gives the defaults: keep running off, notify on', (t) => {
  const dir = tempDir(t, 'orrery-tray-');
  assert.deepEqual(readTraySettings(path.join(dir, 'tray.json')), { keepRunning: false, notify: true });
  assert.deepEqual(DEFAULT_SETTINGS, { keepRunning: false, notify: true });
});

test('a file that is not JSON, or not an object, gives the defaults', (t) => {
  const dir = tempDir(t, 'orrery-tray-');
  const file = path.join(dir, 'tray.json');
  for (const text of ['{ keepRunning: true', '', 'null', '[true]', '"keepRunning"', '42']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readTraySettings(file), DEFAULT_SETTINGS, text);
  }
});

test('a field of the wrong type falls back to its default alone', () => {
  for (const bad of ['true', 1, null, {}, []]) {
    assert.deepEqual(normalizeSettings({ keepRunning: bad, notify: false }), { keepRunning: false, notify: false }, String(bad));
    assert.deepEqual(normalizeSettings({ keepRunning: true, notify: bad }), { keepRunning: true, notify: true }, String(bad));
  }
  assert.deepEqual(normalizeSettings({ keepRunning: true, extra: 'dropped' }), { keepRunning: true, notify: true },
    'a file from before the notify choice keeps notifications on');
});

test('an oversized file is not parsed', (t) => {
  const dir = tempDir(t, 'orrery-tray-');
  const file = path.join(dir, 'tray.json');
  fs.writeFileSync(file, JSON.stringify({ keepRunning: true, pad: 'x'.repeat(70 * 1024) }));
  assert.deepEqual(readTraySettings(file), DEFAULT_SETTINGS);
});

test('a folder where the file should be gives the defaults', (t) => {
  const dir = tempDir(t, 'orrery-tray-');
  const file = path.join(dir, 'tray.json');
  fs.mkdirSync(file);
  assert.deepEqual(readTraySettings(file), DEFAULT_SETTINGS);
});

test('a written choice reads back, into a folder that did not exist yet', (t) => {
  const dir = tempDir(t, 'orrery-tray-');
  const file = path.join(dir, 'user-data', 'tray.json');
  writeTraySettings(file, { keepRunning: true, notify: false });
  assert.deepEqual(readTraySettings(file), { keepRunning: true, notify: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { keepRunning: true, notify: false });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['tray.json'], 'no temp file is left behind');
});
