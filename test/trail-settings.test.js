'use strict';

// src/main/trail/settings.js: the ship's log's recording level in trail-settings.json. Anything but
// a level 2 this app saved reads as level 1, signals only; a move to level 1 holds whether or not it saves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SETTINGS_FILE, createTrailSettings } = require('../src/main/trail/settings');
const { MAX_FILE_BYTES } = require('../src/main/trail/versioned');
const { tempDir } = require('./support/main-wiring');

/** The file as this app writes it, with whatever else a test adds. */
const saved = (level, more = {}) => JSON.stringify({ format: 'agent-orrery-trail-settings', version: 1, level, ...more });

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
  assert.equal(fs.readFileSync(file, 'utf8'), `${saved(2)}\n`);
  assert.equal(levelOf(file), 2);
  settings.set(1);
  assert.equal(levelOf(file), 1);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [SETTINGS_FILE], 'no temp file is left');
});

test('trail settings: a file that is not this app\'s settings, is from a later version, or holds no level this version reads, is level 1 and warned about', (t) => {
  const warned = quiet(t);
  const { file } = fileIn(t);
  const texts = ['', '{', 'level 2', '2', '[2]', 'null', '{"level":2}', JSON.stringify({ format: 'another-app', version: 1, level: 2 }),
    saved(2, { version: 2 }), saved(2, { version: 0 }), saved('2'), saved(3), saved(2.5), saved(0), saved(undefined, { Level: 2 })];
  for (const text of texts) {
    fs.writeFileSync(file, text);
    assert.equal(levelOf(file), 1, JSON.stringify(text));
  }
  assert.deepEqual(warned.mock.calls.map((call) => /^\[trail\] the log's settings could not be used \(([^)]+)\): recording signals only$/.exec(call.arguments[0])?.[1]),
    texts.map((text, i) => (i < 8 || i === 9 ? 'unreadable' : i === 8 ? 'newer' : 'no level')));
  // Fields a later version adds do not hide the level.
  fs.writeFileSync(file, saved(2, { later: true }));
  assert.equal(levelOf(file), 2);
});

test('trail settings: a file over the log\'s size cap, a folder or a link in the file\'s place is level 1, and is not read', (t) => {
  const warned = quiet(t);
  const { dir, file } = fileIn(t);
  fs.writeFileSync(file, saved(2, { pad: 'x'.repeat(MAX_FILE_BYTES) }));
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
  fs.writeFileSync(outside, saved(2));
  try {
    fs.symlinkSync(outside, file, 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('making a file link needs Developer Mode or admin rights here');
    throw error;
  }
  assert.equal(levelOf(file), 1);
});

test('trail settings: a move to level 2 that cannot be saved throws and leaves level 1; a level that is not 1 or 2 is never saved', (t) => {
  quiet(t);
  const { file } = fileIn(t);
  const settings = createTrailSettings({ file });
  fs.mkdirSync(file);
  assert.throws(() => settings.set(2));
  assert.equal(settings.level(), 1);
  fs.rmdirSync(file);
  for (const bad of [0, 3, '2', null, undefined, 2.5]) {
    assert.throws(() => settings.set(bad), TypeError, String(bad));
  }
  assert.equal(settings.level(), 1);
  assert.equal(fs.existsSync(file), false);
});

test('trail settings: a move to level 1 that cannot be saved throws, and level 1 holds all the same', (t) => {
  quiet(t);
  const { file } = fileIn(t);
  const settings = createTrailSettings({ file });
  settings.set(2);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => settings.set(1));
  assert.equal(settings.level(), 1, 'recording less does not wait on the disk');
});

test('trail settings: with no file the level is held in memory only', (t) => {
  const writes = t.mock.method(fs, 'writeFileSync');
  const settings = createTrailSettings({ file: null });
  assert.equal(settings.level(), 1);
  settings.set(2);
  assert.equal(settings.level(), 2);
  assert.equal(writes.mock.callCount(), 0);
});

test('trail settings: a file that could not be read now is level 1 with the level not known, until a read works or a level is set', (t) => {
  quiet(t);
  const { file } = fileIn(t);
  fs.writeFileSync(file, saved(2));
  let busy = true;
  const lstatSync = (at, ...rest) => {
    if (busy && at === file) throw Object.assign(new Error('held by another program'), { code: 'EBUSY' });
    return fs.lstatSync(at, ...rest);
  };
  const fsImpl = { ...fs, lstatSync };
  const settings = createTrailSettings({ file, fsImpl });
  assert.deepEqual([settings.level(), settings.pending(), settings.retry()], [1, 'EBUSY', false]);
  busy = false;
  assert.deepEqual([settings.retry(), settings.level(), settings.pending()], [true, 2, null]);
  // A level set is a level known: the choice replaces whatever the file held.
  for (const [next, level] of [[1, 1], [2, 2]]) {
    busy = true;
    const chosen = createTrailSettings({ file, fsImpl });
    assert.equal(chosen.pending(), 'EBUSY');
    chosen.set(next);
    assert.deepEqual([chosen.level(), chosen.pending(), chosen.retry()], [level, null, true]);
  }
  // A move to level 1 that cannot be saved is known all the same; a move to level 2 changes nothing.
  busy = true;
  const unsaved = { ...fsImpl, renameSync: () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); } };
  for (const [next, level, pending] of [[2, 1, 'EBUSY'], [1, 1, null]]) {
    const chosen = createTrailSettings({ file, fsImpl: unsaved });
    assert.throws(() => chosen.set(next));
    assert.deepEqual([chosen.level(), chosen.pending()], [level, pending]);
  }
  // A file read as it is, missing or not this app's, leaves nothing to wait for.
  fs.writeFileSync(file, 'not json');
  busy = false;
  assert.deepEqual([createTrailSettings({ file }).pending(), createTrailSettings({ file: null }).pending()], [null, null]);
});
