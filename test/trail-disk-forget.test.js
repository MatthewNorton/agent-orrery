'use strict';

// src/main/trail/disk.js forgetProjects and trail/cutoffs.js's cap: which forgets the record keeps,
// and that it never grows past what the log reads back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./support/main-wiring');
const { createTrailStore } = require('../src/main/trail/store');
const { createTrailDisk, MAX_FILE_BYTES } = require('../src/main/trail/disk');
const { MIN, DAY, T0, sessionOf, read, at, end, dayFile, cutoffsFile, busy, open } = require('./support/trail');

const projectsOf = (store) => store.list().map((trail) => trail.project).sort();
const twoProjects = (day, ts) => dayFile(day, [sessionOf([end(ts)]), sessionOf([end(ts)], 's-2', 'vega-ui')]);
// 10,000 ids of 256 characters, about 760 bytes each in the record: past its cap together.
const FAKE_IDS = Array.from({ length: 10_000 }, (_, i) => '\u4e00'.repeat(250) + String(i).padStart(6, '0'));
const recordOf = (dir) => path.join(dir, 'forgotten.json');
/** A file system whose open of `name` fails with EBUSY while `locked()` says so. */
const lockedOpen = (name, locked = () => true) => ({ ...fs, openSync: (target, ...rest) => {
  if (locked() && path.basename(target) === name) throw busy('EBUSY');
  return fs.openSync(target, ...rest);
} });

test('trail disk forget: ids no day file holds leave no cutoff, so a forget of 10,000 keeps the log on', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  const first = open(dir);
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  assert.deepEqual([read(recordOf(dir)).projects, first.warnings], [{ 'orion-api': T0 }, []]);
  const next = open(dir, { now: T0 + 1 * MIN });
  assert.deepEqual([projectsOf(next.store), next.warnings], [['vega-ui'], []]);
});

test('trail disk forget: a forget before the first load reads the day files first, so only a project in them is kept', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  const disk = createTrailDisk(dir, { forgotten: () => ({}), log: () => {}, pid: 4242, alive: () => false });
  const store = createTrailStore({ onChange: disk.touch, now: () => T0 });
  disk.forgetProjects(store, ['orion-api', 'lyra-db'], T0);
  assert.deepEqual([read(recordOf(dir)).projects, projectsOf(store)], [{ 'orion-api': T0 }, ['vega-ui']]);
});

test('trail disk forget: while a day file the store lacks is left, every forgotten id is kept', (t) => {
  const cases = [
    ['unread', (dir) => {
      fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
      return { fsImpl: lockedOpen('2026-07-20.json') };
    }],
    ['held past the load\'s budget', (dir) => {
      fs.writeFileSync(path.join(dir, '2026-07-19.json'), twoProjects('2026-07-19', at('2026-07-19', 9)));
      fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
      return { loadBytes: 1 };
    }],
    ['dated ahead', (dir) => {
      fs.writeFileSync(path.join(dir, '2026-07-25.json'), twoProjects('2026-07-25', at('2026-07-25', 9)));
      return {};
    }],
    ['dropped, and its delete failed', (dir) => {
      const old = path.join(dir, '2026-07-19.json');
      fs.writeFileSync(old, twoProjects('2026-07-19', at('2026-07-19', 9)));
      fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
      return { limits: { days: 1 }, fsImpl: { ...fs, unlinkSync: (target) => {
        if (target === old) throw busy('EBUSY');
        return fs.unlinkSync(target);
      } } };
    }],
  ];
  for (const [name, setUp] of cases) {
    const dir = tempDir(t, 'au-trail-');
    const log = open(dir, setUp(dir));
    log.forget('lyra-db');
    assert.deepEqual(read(recordOf(dir)).projects, { 'lyra-db': T0 }, name);
  }
});

test('trail disk forget: a forget while the record cannot be read yet keeps every id, saved once it can be', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  fs.writeFileSync(recordOf(dir), cutoffsFile({}));
  let locked = true;
  const log = open(dir, { fsImpl: lockedOpen('forgotten.json', () => locked) });
  log.forget('lyra-db');
  locked = false;
  log.save(T0 + 1 * MIN);
  assert.deepEqual(read(recordOf(dir)).projects, { 'lyra-db': T0 });
});

test('trail disk forget: a record past the cap is not written; the log stays on, and a stop takes the day it could not read', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  const before = cutoffsFile({ 'lyra-db': T0 - DAY });
  fs.writeFileSync(recordOf(dir), before);
  const first = open(dir, { fsImpl: lockedOpen('2026-07-20.json') });
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  assert.equal(fs.readFileSync(recordOf(dir), 'utf8'), before);
  assert.ok(first.warnings.includes('the log\'s forget record could not be saved (EFBIG)'), first.warnings.join('\n'));
  // With the forget unsaved, the stop takes the day that may hold the project.
  first.save(T0 + 1 * MIN, true);
  assert.equal(fs.existsSync(day), false);
  const next = open(dir, { now: T0 + 2 * MIN });
  assert.deepEqual([next.warnings, projectsOf(next.store), read(recordOf(dir)).projects], [[], [], { 'lyra-db': T0 - DAY }]);
  assert.ok(fs.statSync(recordOf(dir)).size <= MAX_FILE_BYTES);
});
