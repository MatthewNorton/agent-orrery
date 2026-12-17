'use strict';

// src/main/trail/settings.js: the ship's log's recording level in trail-settings.json. Anything but
// a level 2 this app saved reads as level 1, signals only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SETTINGS_FILE, createTrailSettings } = require('../src/main/trail/settings');
const { tempDir } = require('./support/main-wiring');

function fileIn(t) {
  const dir = tempDir(t, 'au-trail-settings-');
  return { dir, file: path.join(dir, SETTINGS_FILE) };
}

const quiet = (t) => t.mock.method(console, 'warn', () => {});
const levelOf = (file) => createTrailSettings({ file }).level();

test('trail settings: no file is level 1, said nothing about; a saved level is read back by the next run', (t) => {
  const warned = quiet(t);
  const { file } = fileIn(t);
  const settings = createTrailSettings({ file });
  assert.equal(settings.level(), 1);
  assert.equal(warned.mock.callCount(), 0, 'the first run has no file');
  settings.set(2);
  assert.equal(settings.level(), 2);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"level":2}\n');
  assert.equal(levelOf(file), 2);
  settings.set(1);
  assert.equal(levelOf(file), 1);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [SETTINGS_FILE], 'no temp file is left');
});

test('trail settings: a file that is not JSON, or holds no level this version reads, is level 1 and warned about', (t) => {
  const warned = quiet(t);
  const { file } = fileIn(t);
  const texts = ['', '{', 'level 2', '2', '[2]', 'null', '{"level":"2"}', '{"level":3}', '{"level":2.5}', '{"level":0}', '{"Level":2}'];
  for (const text of texts) {
    fs.writeFileSync(file, text);
    assert.equal(levelOf(file), 1, JSON.stringify(text));
  }
  assert.equal(warned.mock.callCount(), texts.length);
  assert.match(String(warned.mock.calls[0].arguments[0]), /^\[trail\] the log's settings hold no level this version reads/);
  // Fields a later version adds do not hide the level.
  fs.writeFileSync(file, '{"level":2,"later":true}');
  assert.equal(levelOf(file), 2);
});

test('trail settings: a file over 4 KB, a folder or a link in the file\'s place is level 1, and is not read', (t) => {
  const warned = quiet(t);
  const { dir, file } = fileIn(t);
  fs.writeFileSync(file, JSON.stringify({ level: 2, pad: 'x'.repeat(4096) }));
  assert.equal(levelOf(file), 1);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.equal(levelOf(file), 1);
  fs.rmdirSync(file);
  // A junction needs no rights on Windows; elsewhere it is a link to a folder.
  const elsewhere = path.join(dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, file, 'junction');
  assert.equal(levelOf(file), 1);
  assert.deepEqual(warned.mock.calls.map((call) => /\((too-big|not-file)\)/.exec(call.arguments[0])?.[1]), ['too-big', 'not-file', 'not-file']);
});

test('trail settings: a link to a file that holds level 2 is level 1', (t) => {
  quiet(t);
  const { dir, file } = fileIn(t);
  const outside = path.join(dir, 'outside.json');
  fs.writeFileSync(outside, '{"level":2}');
  try {
    fs.symlinkSync(outside, file, 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('making a file link needs Developer Mode or admin rights here');
    throw error;
  }
  assert.equal(levelOf(file), 1);
});

test('trail settings: a save that fails throws and leaves the level as it was; a level that is not 1 or 2 is never saved', (t) => {
  quiet(t);
  const { file } = fileIn(t);
  const settings = createTrailSettings({ file });
  fs.mkdirSync(file);
  assert.throws(() => settings.set(2));
  assert.equal(settings.level(), 1);
  fs.rmdirSync(file);
  for (const bad of [0, 3, '2', null, undefined, 2.5]) {
    assert.throws(() => settings.set(/** @type {any} */ (bad)), TypeError, String(bad));
  }
  assert.equal(settings.level(), 1);
  assert.equal(fs.existsSync(file), false);
});

test('trail settings: with no file the level is held in memory only', (t) => {
  const writes = t.mock.method(fs, 'writeFileSync');
  const settings = createTrailSettings({ file: null });
  assert.equal(settings.level(), 1);
  settings.set(2);
  assert.equal(settings.level(), 2);
  assert.equal(writes.mock.callCount(), 0);
});
