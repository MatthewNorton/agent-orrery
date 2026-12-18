'use strict';

// src/main/trail/cutoffs.js: the log's own record of forgets, which outlives the state file's.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./support/main-wiring');
const { createWorld } = require('./support/transcripts');
const { linkTo } = require('./support/system-view');
const { fail } = require('./support/fake-links');
const { tempTarget } = require('../src/main/shared/atomic-write');
const { MIN_TIMESTAMP_MS } = require('../src/main/shared/values');
const { SEC, MIN, DAY, T0, TODAY, ref, sessionOf, read, at, end, dayFile, cutoffsFile, busy, open, listed } = require('./support/trail');

const projectsOf = (store) => store.list().map((trail) => trail.project);
const twoProjects = (day, ts) => dayFile(day, [sessionOf([end(ts)]), sessionOf([end(ts)], 's-2', 'vega-ui')]);

test('trail cutoffs: a forget holds for a day file it could not read, once the state file lifts its record', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, `${TODAY}.json`), twoProjects(TODAY, T0 - 2 * MIN));
  let locked = true;
  const fsImpl = { ...fs, openSync: (target, ...rest) => {
    if (locked && path.basename(target) === `${TODAY}.json`) throw busy('EBUSY');
    return fs.openSync(target, ...rest);
  } };
  const first = open(dir, { fsImpl });
  first.forget('orion-api');
  first.save(T0 + 1 * MIN, true);
  assert.deepEqual(read(path.join(dir, 'forgotten.json')).projects, { 'orion-api': T0 });
  locked = false;
  // The project came back, so the state file holds no record of the forget.
  assert.deepEqual(projectsOf(open(dir, { now: T0 + 2 * MIN }).store), ['vega-ui']);
});

test('trail cutoffs: an app killed after a forget whose day write failed reads none of the project back', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(file, twoProjects('2026-07-20', T0 - DAY));
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (path.basename(to) === '2026-07-20.json') throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl });
  first.forget('orion-api');
  assert.equal(read(file).sessions.length, 2, 'the day still holds the project');
  // No stop: the app was killed.
  assert.deepEqual(projectsOf(open(dir, { now: T0 + 1 * MIN }).store), ['vega-ui']);
  // A stop with the write still failing keeps the day's file for its other crumbs: the record holds the forget.
  first.save(T0 + 1 * MIN, true);
  assert.equal(read(file).sessions.length, 2);
});

test('trail cutoffs: a forget record that cannot be read now holds the log back until it can', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  fs.writeFileSync(path.join(dir, 'forgotten.json'), cutoffsFile({ 'orion-api': T0 - 2 * MIN }));
  let locked = true;
  const fsImpl = { ...fs, openSync: (target, ...rest) => {
    if (locked && path.basename(target) === 'forgotten.json') throw busy('EBUSY');
    return fs.openSync(target, ...rest);
  } };
  const { store, save, warnings } = open(dir, { fsImpl });
  save(T0 + 30 * SEC);
  assert.deepEqual([store.size, listed(dir)], [0, ['2026-07-20.json', 'forgotten.json']], 'nothing read or written');
  locked = false;
  save(T0 + 1 * MIN);
  assert.deepEqual(projectsOf(store), ['vega-ui']);
  assert.deepEqual(warnings, ['the log\'s forget record could not be read (EBUSY); the log is not read or saved until it can']);
});

test('trail cutoffs: a forget record that is a link, over 4 MB or from a later version keeps the log in memory, left as it is', (t) => {
  const cases = [
    ['a link', (file, root) => { fs.mkdirSync(path.join(root, 'elsewhere')); linkTo(path.join(root, 'elsewhere'), file); }, 'not a plain file'],
    ['too big', (file) => fs.writeFileSync(file, ' '.repeat(4 * 1024 * 1024 + 1)), 'over 4 MB'],
    ['later', (file) => fs.writeFileSync(file, cutoffsFile({}, { version: 2 })), 'from a later version'],
  ];
  for (const [name, make, why] of cases) {
    const root = tempDir(t, 'au-trail-');
    const dir = path.join(root, 'trail');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
    const file = path.join(dir, 'forgotten.json');
    make(file, root);
    const before = fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null;
    const { store, save, forget, warnings } = open(dir);
    store.end(store.session(ref('s-3')), T0 + 1 * SEC, 'done');
    forget('vega-ui');
    save(T0 + 1 * MIN, true);
    assert.deepEqual([store.size, listed(dir)], [1, ['2026-07-20.json', 'forgotten.json']], name);
    assert.equal(fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null, before, name);
    assert.deepEqual(warnings, [`the log's forget record is ${why} and is left as it is; the log stays in memory`], name);
  }
});

const STARTED_OVER = 'The ship\'s log could not read its forget record, so it set that record and its day files aside as .unreadable, ' +
  'where they stay until the log\'s retention passes their day, and started a new log.';

test('trail cutoffs: a forget record the log cannot read is set aside after every day file beside it, and a new log starts', (t) => {
  const cases = [
    ['cut off', '{"format":'],
    ['bad time', cutoffsFile({ 'orion-api': 'soon' })],
    ['bad id', cutoffsFile({ '': T0 })],
    ['not the log\'s', cutoffsFile({}, { format: 'other' })],
  ];
  for (const [name, text] of cases) {
    const dir = tempDir(t, 'au-trail-');
    const past = twoProjects('2026-07-20', T0 - DAY);
    const later = twoProjects('2026-07-25', at('2026-07-25', 9));
    fs.writeFileSync(path.join(dir, '2026-07-20.json'), past);
    fs.writeFileSync(path.join(dir, '2026-07-25.json'), later);
    fs.writeFileSync(path.join(dir, 'forgotten.json'), text);
    const { store, save, forget, warnings, notices } = open(dir);
    store.end(store.session(ref('s-3')), T0 + 1 * SEC, 'done');
    store.end(store.session(ref('s-4', 'vega-ui')), T0 + 1 * SEC, 'done');
    forget('vega-ui');
    save(T0 + 1 * MIN, true);
    assert.deepEqual([store.size, listed(dir)], [1, [
      '2026-07-20.json.unreadable', `${TODAY}.json`, '2026-07-25.json.unreadable', 'forgotten.json', 'forgotten.json.unreadable',
    ]], name);
    const aside = (file) => fs.readFileSync(path.join(dir, `${file}.unreadable`), 'utf8');
    assert.deepEqual([aside('forgotten.json'), aside('2026-07-20.json'), aside('2026-07-25.json')], [text, past, later], name);
    assert.deepEqual(read(path.join(dir, 'forgotten.json')).projects, { 'vega-ui': T0 }, name);
    assert.deepEqual([warnings, notices], [[], [STARTED_OVER]], name);
    // The next run reads none of the days set aside.
    assert.deepEqual(projectsOf(open(dir, { now: T0 + 2 * MIN }).store), ['orion-api'], name);
  }
});

test('trail cutoffs: the app tells a log started over in its warnings, its feed and the console, once', (t) => {
  const world = createWorld(t);
  const trailDir = path.join(path.dirname(world.statePath), 'trail');
  fs.mkdirSync(trailDir, { recursive: true });
  fs.writeFileSync(path.join(trailDir, 'forgotten.json'), '{"format":');
  const warn = t.mock.method(console, 'warn', () => {});
  const { tracker } = world.live({ trail: true });
  tracker.trail.load();
  const { warnings, feed } = tracker.snapshot();
  assert.deepEqual([warnings, feed.filter((entry) => entry.kind === 'warning').map((entry) => entry.text)], [[STARTED_OVER], [STARTED_OVER]]);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), [`[trail] ${STARTED_OVER}`]);
  assert.deepEqual(listed(trailDir), ['forgotten.json.unreadable']);
});

test('trail cutoffs: an unreadable forget record beside a day file it cannot set aside stays as it is, and so does the log, in memory', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const past = twoProjects('2026-07-20', T0 - DAY);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), past);
  const copies = ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9'].map((suffix) => `2026-07-20.json.unreadable${suffix}`);
  for (const copy of copies) fs.writeFileSync(path.join(dir, copy), 'x');
  fs.writeFileSync(path.join(dir, 'forgotten.json'), '{"format":');
  const { store, save, warnings, notices } = open(dir);
  store.end(store.session(ref('s-3')), T0 + 1 * SEC, 'done');
  save(T0 + 1 * MIN, true);
  assert.deepEqual([store.size, listed(dir)], [1, ['2026-07-20.json', ...copies, 'forgotten.json'].sort()]);
  assert.deepEqual([fs.readFileSync(path.join(dir, '2026-07-20.json'), 'utf8'), fs.readFileSync(path.join(dir, 'forgotten.json'), 'utf8')],
    [past, '{"format":']);
  assert.deepEqual([warnings, notices], [
    ['the log\'s forget record is unreadable and could not be set aside with its day files (EEXIST); the log stays in memory'],
    ['The ship\'s log could not read its forget record. It set 0 of its 1 day files aside as .unreadable, but not the rest or the record, which stay as they are; this run\'s log is not saved.'],
  ]);
});

test('trail cutoffs: a cutoff goes from the record once no day file kept is as old as it', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [sessionOf([end(at('2026-07-19', 9))])]));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(at('2026-07-20', 9))], 's-2', 'vega-ui')]));
  const cutoffs = { 'lyra-db': at('2026-07-18', 23), 'orion-api': at('2026-07-19', 0), 'vega-ui': at('2026-07-20', 8) };
  const file = path.join(dir, 'forgotten.json');
  fs.writeFileSync(file, cutoffsFile(cutoffs));
  open(dir).save(T0 + 30 * SEC);
  assert.deepEqual(read(file).projects, { 'orion-api': cutoffs['orion-api'], 'vega-ui': cutoffs['vega-ui'] });
  // The log keeps one day with crumbs: 2026-07-19 goes, and the cutoff only it was old enough for.
  const fewer = open(dir, { limits: { days: 1 } });
  fewer.save(T0 + 1 * MIN);
  assert.deepEqual([read(file).projects, listed(dir)],
    [{ 'vega-ui': cutoffs['vega-ui'] }, ['2026-07-20.json', `${TODAY}.json`, 'forgotten.json']]);
});

test('trail cutoffs: a day file the sweep could not delete keeps its cutoffs, and goes at the next save', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const old = path.join(dir, '2026-07-19.json');
  fs.writeFileSync(old, twoProjects('2026-07-19', at('2026-07-19', 9)));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(at('2026-07-20', 9))], 's-3', 'vega-ui')]));
  const file = path.join(dir, 'forgotten.json');
  fs.writeFileSync(file, cutoffsFile({ 'orion-api': at('2026-07-19', 10) }));
  let fails = true;
  const fsImpl = { ...fs, unlinkSync: (target) => {
    if (fails && target === old) {
      fails = false;
      throw busy('EBUSY');
    }
    return fs.unlinkSync(target);
  } };
  // The log keeps one day with crumbs: 2026-07-19 goes, and its delete fails once.
  const first = open(dir, { limits: { days: 1 }, fsImpl });
  first.save(T0 + 30 * SEC);
  assert.deepEqual([fs.existsSync(old), read(file).projects], [true, { 'orion-api': at('2026-07-19', 10) }]);
  assert.deepEqual(first.warnings, ['a file of the log could not be deleted (EBUSY)']);
  // Killed now, the next run reads that day back without the project forgotten. It stops; the
  // first, which was not killed after all, makes its lock again.
  const next = open(dir, { now: T0 + 1 * MIN });
  assert.deepEqual(projectsOf(next.store).sort(), ['vega-ui', 'vega-ui']);
  next.save(T0 + 1 * MIN, true);
  first.save(T0 + 1 * MIN);
  assert.deepEqual([fs.existsSync(old), read(file).projects], [false, {}]);
});

test('trail cutoffs: a start-over that cannot set every day file aside says how many it did; the record and the rest stay', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), twoProjects('2026-07-19', T0 - 2 * DAY));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  fs.writeFileSync(path.join(dir, 'forgotten.json'), '{"format":');
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (path.basename(from) === '2026-07-20.json') fail('EPERM');
    return fs.renameSync(from, to);
  } };
  const log = open(dir, { fsImpl });
  log.store.end(log.store.session(ref('s-3')), T0 + 1 * SEC, 'done');
  log.save(T0 + 1 * MIN, true);
  assert.deepEqual([log.store.size, listed(dir), fs.readFileSync(path.join(dir, 'forgotten.json'), 'utf8')],
    [1, ['2026-07-19.json.unreadable', '2026-07-20.json', 'forgotten.json'], '{"format":']);
  assert.deepEqual([log.warnings, log.notices], [
    ['the log\'s forget record is unreadable and could not be set aside with its day files (EPERM); the log stays in memory'],
    ['The ship\'s log could not read its forget record. It set 1 of its 2 day files aside as .unreadable, but not the rest or the record, which stay as they are; this run\'s log is not saved.'],
  ]);
});

test('trail cutoffs: an unreadable forget record set aside replaces the copy set aside before', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, 'forgotten.json.unreadable'), 'before');
  fs.writeFileSync(path.join(dir, 'forgotten.json'), '{"format":');
  const log = open(dir);
  log.save(T0 + 1 * MIN, true);
  assert.deepEqual([listed(dir).filter((name) => name.startsWith('forgotten.json.')), fs.readFileSync(path.join(dir, 'forgotten.json.unreadable'), 'utf8')],
    [['forgotten.json.unreadable'], '{"format":']);
  assert.deepEqual(log.notices, [STARTED_OVER]);
});

test('trail cutoffs: a forget with the clock before 2000, or of an id the record refuses, never makes the next run start over', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  // A day file from a later version, kept as it is, so the forget keeps every id it names.
  fs.writeFileSync(path.join(dir, '1998-12-31.json'), dayFile('1998-12-31', [], [], { version: 99 }));
  const early = Date.UTC(1999, 0, 1);
  const first = open(dir, { now: early });
  first.forget('lyra-db');
  first.forget('');
  first.save(early + 1 * MIN, true);
  assert.deepEqual(read(path.join(dir, 'forgotten.json')).projects, { 'lyra-db': MIN_TIMESTAMP_MS });
  const next = open(dir);
  assert.deepEqual([next.notices, projectsOf(next.store).sort()], [[], ['orion-api', 'vega-ui']]);
});

test('trail cutoffs: the forget record reaches the disk before it replaces the last one; day files do not wait for the disk', (t) => {
  const dir = tempDir(t, 'au-trail-');
  /** @type {Map<number, string>} */
  const opened = new Map();
  const steps = [];
  const fsImpl = { ...fs,
    openSync: (target, ...rest) => {
      const fd = fs.openSync(target, ...rest);
      opened.set(fd, path.basename(target));
      return fd;
    },
    fsyncSync: (fd) => {
      steps.push(['sync', tempTarget(opened.get(fd))]);
      return fs.fsyncSync(fd);
    },
    renameSync: (from, to) => {
      steps.push(['rename', path.basename(to)]);
      return fs.renameSync(from, to);
    },
  };
  const log = open(dir, { fsImpl });
  log.store.end(log.store.session(ref()), T0 + 1 * SEC, 'done');
  log.store.end(log.store.session(ref('s-2', 'vega-ui')), T0 + 1 * SEC, 'done');
  log.forget('vega-ui');
  assert.deepEqual(steps, [['sync', 'forgotten.json'], ['rename', 'forgotten.json'], ['rename', `${TODAY}.json`]]);
});
