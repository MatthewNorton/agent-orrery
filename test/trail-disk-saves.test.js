'use strict';

// src/main/trail/disk.js: when the load runs, and what a save makes and deletes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LOCK_FILE } = require('../src/main/trail/lock');
const { tempDir } = require('./support/main-wiring');
const { fail } = require('./support/fake-links');
const { createWorld } = require('./support/transcripts');
const { SEC, DAY, T0, TODAY, ref, sessionOf, dayOfTs, read, at, end, dayFile, cutoffsFile, open, listed } = require('./support/trail');

test('trail disk: a Tracker reads its log at its start, before the first scan, and not when it is made', (t) => {
  const world = createWorld(t);
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: T0 });
  const trailDir = path.join(path.dirname(world.statePath), 'trail');
  fs.mkdirSync(trailDir, { recursive: true });
  fs.writeFileSync(path.join(trailDir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  const { tracker } = world.live({ trail: true });
  assert.deepEqual([tracker.trail.store.size, fs.existsSync(path.join(trailDir, LOCK_FILE))], [0, false]);
  const scan = tracker.scan.bind(tracker);
  const held = [];
  tracker.scan = (...args) => {
    held.push(tracker.trail.store.size);
    return scan(...args);
  };
  tracker.start();
  assert.deepEqual([held[0], fs.existsSync(path.join(trailDir, LOCK_FILE))], [1, true]);
});

test('trail disk: a folder that could not be made at the load is loaded in full at a later save, its files read before any is written', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  let denied = true;
  const fsImpl = { ...fs, mkdirSync: (...args) => {
    if (denied) {
      denied = false;
      fail('EACCES');
    }
    return fs.mkdirSync(...args);
  } };
  const log = open(dir, { fsImpl });
  // Meanwhile the folder is there, with a day file.
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, `${TODAY}.json`), dayFile(TODAY, [sessionOf([end(T0 - 60 * SEC)], 's-old')]));
  log.store.end(log.store.session(ref()), T0 + 1 * SEC, 'done');
  log.save(T0 + 30 * SEC);
  assert.deepEqual(read(path.join(dir, `${TODAY}.json`)).sessions.map((each) => each.session), ['s-1', 's-old']);
});

test('trail disk: a day with only spans whose delete failed is tried again at the next save', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const gone = dayOfTs(T0 - 180 * DAY);
  fs.writeFileSync(path.join(dir, `${gone}.json`), dayFile(gone, [], [[at(gone, 8), at(gone, 9)]]));
  let busy = true;
  const fsImpl = { ...fs, unlinkSync: (target) => {
    if (busy && path.basename(target) === `${gone}.json`) {
      busy = false;
      fail('EBUSY');
    }
    return fs.unlinkSync(target);
  } };
  const log = open(dir, { fsImpl });
  log.save(T0 + 30 * SEC);
  assert.deepEqual([listed(dir), log.warnings], [[`${gone}.json`], ['a file of the log could not be deleted (EBUSY)']]);
  log.save(T0 + 60 * SEC);
  assert.deepEqual(listed(dir), []);
});

test('trail disk: a set-aside copy of a dropped day that could not be deleted holds no cutoff back', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [sessionOf([end(at('2026-07-19', 9))], 's-2', 'vega-ui')]));
  fs.writeFileSync(path.join(dir, '2026-07-19.json.unreadable'), '{');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(at('2026-07-20', 9))])]));
  fs.writeFileSync(path.join(dir, 'forgotten.json'), cutoffsFile({ 'orion-api': at('2026-07-19', 10) }));
  const fsImpl = { ...fs, unlinkSync: (target) => {
    if (path.basename(target) === '2026-07-19.json.unreadable') fail('EBUSY');
    return fs.unlinkSync(target);
  } };
  // The log keeps one day with crumbs: 2026-07-19 goes, and its set-aside copy stays.
  const log = open(dir, { limits: { days: 1 }, fsImpl });
  log.save(T0 + 30 * SEC);
  assert.deepEqual([listed(dir), read(path.join(dir, 'forgotten.json')).projects, log.warnings],
    [['2026-07-19.json.unreadable', '2026-07-20.json', 'forgotten.json'], {}, ['a file of the log could not be deleted (EBUSY)']]);
});

test('trail disk: a save makes the folder only when it is gone', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  let made = 0;
  const fsImpl = { ...fs, mkdirSync: (...args) => {
    made++;
    return fs.mkdirSync(...args);
  } };
  const log = open(dir, { fsImpl });
  for (const i of [1, 2]) {
    log.store.end(log.store.session(ref()), T0 + i * SEC, 'done');
    log.save(T0 + i * 30 * SEC);
  }
  assert.equal(made, 1);
  fs.rmSync(dir, { recursive: true });
  log.store.end(log.store.session(ref()), T0 + 3 * SEC, 'done');
  log.save(T0 + 90 * SEC);
  assert.deepEqual([made, listed(dir)], [2, [`${TODAY}.json`]]);
});
