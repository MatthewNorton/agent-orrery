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
const { FORMAT: CUTOFFS_FORMAT, createCutoffs } = require('../src/main/trail/cutoffs');
const { SEC, MIN, DAY, T0, TODAY, ref, sessionOf, read, at, end, dayFile, cutoffsFile, busy, open } = require('./support/trail');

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

/**
 * A forget before the log's first load, as the Tracker makes it: the state file records the forget
 * first, so the read already takes the projects' crumbs. The renames of `failing` names fail.
 */
function forgetFirst(dir, failing) {
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (failing.includes(path.basename(to))) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const forgotten = { 'orion-api': { at: T0 }, 'lyra-db': { at: T0 } };
  const disk = createTrailDisk(dir, { forgotten: () => forgotten, log: () => {}, fsImpl, pid: 4242, alive: () => false });
  const store = createTrailStore({ onChange: disk.touch, now: () => T0 });
  disk.forgetProjects(store, ['orion-api', 'lyra-db'], T0);
  return { disk, store };
}

test('trail disk forget: a forget before the first load keeps the projects whose crumbs the read takes, and no other', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  const { store } = forgetFirst(dir, []);
  assert.deepEqual([read(recordOf(dir)).projects, projectsOf(store), read(day).sessions.length], [{ 'orion-api': T0 }, ['vega-ui'], 1]);
});

test('trail disk forget: a forget before the first load whose day could not be written reads none of it back after a kill', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  forgetFirst(dir, ['2026-07-20.json']);
  // The unwritten day makes the forget keep every id it names.
  assert.deepEqual([read(recordOf(dir)).projects, read(day).sessions.length], [{ 'orion-api': T0, 'lyra-db': T0 }, 2]);
  // Killed with the day unwritten; the project came back, so the state file holds no record of the forget.
  assert.deepEqual(projectsOf(open(dir, { now: T0 + 1 * MIN }).store), ['vega-ui']);
});

test('trail disk forget: a forget before the first load whose record and day could not be written has the stop take the day', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  // A later version's day file kept as it is: the forget keeps every id from the start.
  fs.writeFileSync(path.join(dir, '2026-07-18.json'), dayFile('2026-07-18', [], [], { version: 99 }));
  const { disk, store } = forgetFirst(dir, ['2026-07-20.json', 'forgotten.json']);
  disk.save(store, T0 + 1 * MIN, true);
  assert.deepEqual([fs.existsSync(day), fs.existsSync(recordOf(dir))], [false, false]);
});

test('trail disk forget: with no record saved, the stop sets aside a day the forget\'s save could not write, and deletes it only if it cannot', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const today = path.join(dir, `${TODAY}.json`);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  fs.writeFileSync(today, dayFile(TODAY, [sessionOf([end(at(TODAY, 0, 10))], 's-2', 'vega-ui')]));
  const fail = { aside: false };
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (to === today || path.basename(to) === 'forgotten.json' || (fail.aside && to.endsWith('.unreadable'))) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const stopped = () => {
    const log = open(dir, { fsImpl });
    // A live crumb of another project leaves today's day unwritten; the forgotten project has no crumb in it.
    log.store.end(log.store.session({ provider: 'claude', project: 'vega-ui', session: 's-3', kind: 'main', parent: null }), at(TODAY, 0, 20), 'done');
    log.forget('orion-api');
    log.save(T0 + 1 * MIN, true);
    return fs.readdirSync(dir).filter((name) => name.startsWith(TODAY));
  };
  assert.deepEqual(stopped(), [`${TODAY}.json.unreadable`], 'kept on disk, never read again');
  fs.renameSync(`${today}.unreadable`, today);
  fail.aside = true;
  assert.deepEqual(stopped(), [], 'deleted when it cannot be set aside');
});

test('trail disk forget: a day unread at a forget, then read in without the project, is not the forget\'s: the stop leaves it', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const today = path.join(dir, `${TODAY}.json`);
  fs.writeFileSync(today, dayFile(TODAY, [sessionOf([end(at(TODAY, 0, 10))], 's-2', 'vega-ui')]));
  const state = { locked: true, dayFails: false };
  const fsImpl = { ...lockedOpen(`${TODAY}.json`, () => state.locked), renameSync: (from, to) => {
    if (path.basename(to) === 'forgotten.json' || (state.dayFails && to === today)) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const log = open(dir, { fsImpl });
  log.forget('orion-api');
  state.locked = false;
  log.save(T0 + 1 * MIN);
  log.store.end(log.store.session({ provider: 'claude', project: 'vega-ui', session: 's-3', kind: 'main', parent: null }), at(TODAY, 0, 20), 'done');
  state.dayFails = true;
  log.save(T0 + 2 * MIN, true);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith(TODAY)), [`${TODAY}.json`]);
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

test('trail disk forget: a record past the cap is not written whole; the log stays on, and a day it could not read is set aside at once', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  const before = cutoffsFile({ 'lyra-db': T0 - DAY });
  fs.writeFileSync(recordOf(dir), before);
  const first = open(dir, { fsImpl: lockedOpen('2026-07-20.json') });
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  assert.equal(fs.readFileSync(recordOf(dir), 'utf8'), before);
  assert.ok(first.warnings.includes('the log\'s forget record could not be saved (EFBIG)'), first.warnings.join('\n'));
  // The day that may hold the project is set aside now, kept on disk: an app killed here reads none of it back.
  assert.deepEqual([fs.existsSync(day), fs.readFileSync(`${day}.unreadable`, 'utf8')], [false, twoProjects('2026-07-20', T0 - DAY)]);
  const next = open(dir, { now: T0 + 2 * MIN });
  assert.deepEqual([next.warnings, projectsOf(next.store), read(recordOf(dir)).projects], [[], [], { 'lyra-db': T0 - DAY }]);
  assert.ok(fs.statSync(recordOf(dir)).size <= MAX_FILE_BYTES);
});

test('trail disk forget: past the cap, the cutoffs of projects with crumbs are written, the others are not', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [], [], { version: 99 }));
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (to === day) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl });
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  // The day it could not write is set aside whole, vega-ui's crumbs with it.
  assert.deepEqual([read(recordOf(dir)).projects, fs.existsSync(day), read(`${day}.unreadable`).sessions.length], [{ 'orion-api': T0 }, false, 2]);
  assert.ok(first.warnings.includes('the log\'s forget record could not be saved (EFBIG)'), first.warnings.join('\n'));
  // Killed here; the project came back, so the state file holds no record of the forget.
  assert.deepEqual(projectsOf(open(dir, { now: T0 + 2 * MIN }).store), []);
});

test('trail disk forget: past the cap, the record is not built or written again until it changes', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [], [], { version: 99 }));
  const warnings = [];
  const disk = createTrailDisk(dir, { forgotten: () => ({}), log: (message) => warnings.push(message), pid: 4243, alive: () => false });
  const store = createTrailStore({ onChange: disk.touch, now: () => T0 });
  disk.load(store, T0);
  const stringify = t.mock.method(JSON, 'stringify');
  const counts = () => [
    stringify.mock.calls.filter((call) => call.arguments[0]?.format === CUTOFFS_FORMAT).length,
    warnings.filter((message) => message.includes('EFBIG')).length,
  ];
  disk.forgetProjects(store, FAKE_IDS, T0);
  // The whole record, then the projects with crumbs (none): written, and the rest refused once.
  assert.deepEqual(counts(), [2, 1]);
  disk.save(store, T0 + 30 * SEC);
  disk.save(store, T0 + 60 * SEC);
  assert.deepEqual(counts(), [2, 1]);
});

/**
 * A day past 4 MB that drops its oldest crumbs, orion-api's one among them, and whose write fails; with
 * `asideFails` its set-aside fails too, and with `held` a later version's day file is left unread. The
 * forget record's write fails while `fail.record` says so.
 */
function cutDay(t, { asideFails = false, held = false } = {}) {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  if (held) fs.writeFileSync(path.join(dir, '2026-07-10.json'), dayFile('2026-07-10', [], [], { version: 99 }));
  fs.writeFileSync(file, dayFile(TODAY, [sessionOf([end(at(TODAY, 0, 10))])]));
  const fail = { record: false };
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (to === file || (asideFails && to.startsWith(file)) || (fail.record && to === recordOf(dir))) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl, limits: { perSession: 100_000, total: 100_000 } });
  const long = (i) => `src/${String(i).padStart(6, '0')}${'x'.repeat(490)}`;
  for (let s = 0; s < 4; s++) {
    const trail = first.store.session(ref(`s-${s}`, 'vega-ui'));
    for (let i = 0; i < 1800; i++) first.store.build(trail, { ts: T0 - 11 * 60 * MIN + (i * 4 + s) * 100, file: long(i), bucket: 'src', key: 'src', isNew: false });
  }
  first.save(T0 + 30 * SEC);
  assert.deepEqual([projectsOf(first.store).includes('orion-api'), read(file).sessions.length], [false, 1]);
  return { dir, file, first, fail };
}
/** Whether a next run, the project back and the state file's record gone, reads orion-api. */
const readsBack = (dir) => projectsOf(open(dir, { now: T0 + 2 * MIN }).store).includes('orion-api');

test('trail disk forget: a day cut to fit that could not be written keeps every forgotten id, so none of it reads back', (t) => {
  const { dir, first } = cutDay(t);
  first.forget('orion-api');
  assert.deepEqual(read(recordOf(dir)).projects, { 'orion-api': T0 + 30 * SEC });
  // Killed with the day unwritten.
  assert.equal(readsBack(dir), false);
});

test('trail disk forget: past the cap, a day cut to fit and not written is set aside at once, or goes at the stop', (t) => {
  const aside = cutDay(t);
  aside.first.disk.forgetProjects(aside.first.store, [...FAKE_IDS, 'orion-api'], aside.first.clock.now);
  assert.deepEqual([fs.existsSync(aside.file), fs.existsSync(`${aside.file}.unreadable`)], [false, true]);
  // Killed here.
  assert.equal(readsBack(aside.dir), false);
  const stuck = cutDay(t, { asideFails: true });
  stuck.first.disk.forgetProjects(stuck.first.store, [...FAKE_IDS, 'orion-api'], stuck.first.clock.now);
  assert.equal(fs.existsSync(stuck.file), true);
  stuck.first.save(T0 + 1 * MIN, true);
  assert.equal(readsBack(stuck.dir), false);
});

test('trail disk forget: past the cap, with a later version\'s day file held, a day cut to fit and not written is set aside at once', (t) => {
  const { dir, file, first } = cutDay(t, { held: true });
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], first.clock.now);
  assert.deepEqual([fs.existsSync(file), fs.existsSync(`${file}.unreadable`)], [false, true]);
  // Killed here.
  assert.equal(readsBack(dir), false);
});

test('trail disk forget: a day the forget could not write is set aside by the later save that hits the cap', (t) => {
  const { dir, file, first, fail } = cutDay(t);
  fail.record = true;
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], first.clock.now);
  assert.deepEqual([fs.existsSync(file), fs.existsSync(recordOf(dir))], [true, false]);
  fail.record = false;
  first.save(T0 + 1 * MIN);
  assert.deepEqual([fs.existsSync(file), fs.existsSync(`${file}.unreadable`), read(recordOf(dir)).projects], [false, true, {}]);
  // Killed here.
  assert.equal(readsBack(dir), false);
});

test('trail disk forget: at a stop that hits the cap, the notice counts the day the forget could not write', (t) => {
  const { file, first, fail } = cutDay(t);
  fail.record = true;
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], first.clock.now);
  fail.record = false;
  first.save(T0 + 1 * MIN, true);
  assert.equal(fs.existsSync(`${file}.unreadable`), true);
  assert.deepEqual(first.notices.map((said) => /\((\d+)\)/.exec(said)?.[1]), ['1']);
});

test('trail disk forget: past the cap, a day the forget\'s save reads in but cannot write is set aside at once', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const day = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(day, twoProjects('2026-07-20', T0 - DAY));
  let locked = true;
  const fsImpl = { ...lockedOpen('2026-07-20.json', () => locked), renameSync: (from, to) => {
    if (to === day) throw busy('EBUSY');
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl });
  locked = false;
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  assert.deepEqual([fs.existsSync(day), fs.existsSync(`${day}.unreadable`)], [false, true]);
  // Killed here.
  assert.equal(readsBack(dir), false);
});

test('trail disk forget: days the cap sets aside are told once and hold no forget back, so a later one adds only a project with crumbs', (t) => {
  const dir = tempDir(t, 'au-trail-');
  for (const day of ['2026-07-18', '2026-07-19']) fs.writeFileSync(path.join(dir, `${day}.json`), twoProjects(day, at(day, 9)));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)], 's-3', 'lyra-db')]));
  const first = open(dir, { loadBytes: 1 });
  first.disk.forgetProjects(first.store, FAKE_IDS, T0);
  assert.deepEqual(first.notices, ['The ship\'s log\'s forget record would pass 4 MB, so it set aside as .unreadable the day files that ' +
    'may hold a forgotten project (2); they stay there until the log\'s retention passes their day.']);
  const stringify = t.mock.method(JSON, 'stringify');
  const later = FAKE_IDS.map((id) => id.replace('\u4e00', '\u4e01'));
  first.disk.forgetProjects(first.store, [...later, 'lyra-db'], T0 + MIN);
  const records = stringify.mock.calls.filter((call) => call.arguments[0]?.format === CUTOFFS_FORMAT).map((call) => call.arguments[0].projects);
  assert.deepEqual([records.length > 0, records.some((projects) => later[0] in projects)], [true, false]);
  assert.deepEqual([read(recordOf(dir)).projects, first.notices.length], [{ 'lyra-db': T0 + MIN }, 1]);
});

test('trail disk forget: a forget whose load throws still leaves the projects out of the store', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), twoProjects('2026-07-20', T0 - DAY));
  const disk = createTrailDisk(dir, { forgotten: () => ({}), log: () => {}, pid: 4244, alive: () => false });
  const store = createTrailStore({ onChange: disk.touch, now: () => T0 });
  store.build(store.session(ref('s-9', 'orion-api')), { ts: T0, file: 'src/a.js', bucket: 'src', key: 'src', isNew: false });
  store.restore = () => { throw new Error('a load that throws'); };
  assert.throws(() => disk.forgetProjects(store, ['orion-api'], T0), /a load that throws/);
  assert.deepEqual(projectsOf(store), []);
  // The days the load did not reach may hold the project: its cutoff is kept and saved.
  disk.save(store, T0 + 1 * MIN);
  assert.deepEqual(read(recordOf(dir)).projects, { 'orion-api': T0 });
});

test('trail disk forget: past the cap, a day not written yet has no file to set aside, and no warning says it is kept', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  const first = open(dir, { fsImpl: { ...fs, renameSync: (from, to) => { if (to === file) throw busy('EBUSY'); return fs.renameSync(from, to); } } });
  for (const [session, project] of [['s-1', 'orion-api'], ['s-2', 'vega-ui']]) {
    first.store.build(first.store.session(ref(session, project)), { ts: at(TODAY, 1), file: 'src/a.js', bucket: 'src', key: 'src', isNew: false });
  }
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], first.clock.now);
  assert.equal(first.warnings.includes('the log\'s forget record could not be saved (EFBIG)'), true);
  assert.deepEqual([fs.existsSync(file), first.warnings.includes('a day file that could not be set aside is kept as it is')], [false, false]);
});

test('trail disk forget: an unreadable day file gone before it could be set aside is not held, so a forget keeps no cutoff for it', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(file, 'not json');
  const fsImpl = { ...fs, renameSync: (from, to) => {
    if (from === file) { fs.unlinkSync(file); throw busy('ENOENT'); }
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl });
  first.disk.forgetProjects(first.store, FAKE_IDS, T0);
  assert.deepEqual([fs.existsSync(recordOf(dir)), first.warnings], [false, []]);
});

test('trail disk forget: past the cap, a day left past the load\'s budget is set aside at once', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const old = path.join(dir, '2026-07-19.json');
  fs.writeFileSync(old, twoProjects('2026-07-19', at('2026-07-19', 9)));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)], 's-3', 'lyra-db')]));
  const first = open(dir, { loadBytes: 1 });
  first.disk.forgetProjects(first.store, [...FAKE_IDS, 'orion-api'], T0);
  assert.deepEqual([fs.existsSync(old), fs.existsSync(`${old}.unreadable`)], [false, true]);
  // Killed here; the next run reads every day file it has.
  assert.equal(readsBack(dir), false);
});

test('trail disk forget: a record whose sure cutoffs alone pass the cap is not written, nor tried again until it changes', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const cutoffs = createCutoffs(dir);
  for (const id of FAKE_IDS) cutoffs.forget(id, T0);
  assert.throws(() => cutoffs.save(), { code: 'EFBIG' });
  assert.deepEqual([cutoffs.save(), cutoffs.unsaved, fs.existsSync(recordOf(dir))], [undefined, true, false]);
  cutoffs.forget('orion-api', T0);
  assert.throws(() => cutoffs.save(), { code: 'EFBIG' });
});
