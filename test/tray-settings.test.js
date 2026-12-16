'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./support/main-wiring');
const {
  DEFAULT_SETTINGS, normalizeSettings, readTraySettings, writeTraySettings,
} = require('../src/main/tray/settings');

test('a missing settings file gives the defaults, keep running off and notify on, without a warning', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const dir = tempDir(t, 'orrery-tray-');
  assert.deepEqual(readTraySettings(path.join(dir, 'tray.json')), { keepRunning: false, notify: true });
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(DEFAULT_SETTINGS, { keepRunning: false, notify: true });
});

test('a file that is not JSON, or not an object, gives the defaults', (t) => {
  t.mock.method(console, 'warn', () => {});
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

test('an oversized file is not read: the defaults, with one warning', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let reads = 0;
  const fsImpl = { lstatSync: () => ({ size: 70 * 1024, isFile: () => true }), readFileSync: () => { reads++; return JSON.stringify({ keepRunning: true }); } };
  assert.deepEqual(readTraySettings('tray.json', { fsImpl }), DEFAULT_SETTINGS);
  assert.equal(reads, 0);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /^\[tray\] the tray settings are 71680 bytes/);
});

test('a file that cannot be read gives the defaults, with one warning', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  const fsImpl = { lstatSync: () => ({ size: 20, isFile: () => true }), readFileSync: () => { throw denied; } };
  assert.deepEqual(readTraySettings('tray.json', { fsImpl }), DEFAULT_SETTINGS);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[0], '[tray] could not read the tray settings: EACCES: permission denied');
});

test('a folder where the file should be gives the defaults', (t) => {
  t.mock.method(console, 'warn', () => {});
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

test('a link, a folder or a device where the file should be is never opened: the defaults, with one warning', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let reads = 0;
  const fsImpl = { lstatSync: () => ({ size: 0, isFile: () => false }), readFileSync: () => { reads++; return '{"keepRunning":true}'; } };
  assert.deepEqual(readTraySettings('tray.json', { fsImpl }), DEFAULT_SETTINGS);
  assert.deepEqual([reads, warn.mock.callCount()], [0, 1]);
  assert.equal(warn.mock.calls[0].arguments[0], '[tray] the tray settings are not a plain file: using the defaults');
});
