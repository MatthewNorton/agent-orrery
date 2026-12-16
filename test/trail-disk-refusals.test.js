'use strict';

// src/main/trail/disk.js: what the ship's log leaves alone, sets aside or never writes over: day
// files it cannot read, links, a folder that is not a plain folder, and names it did not make.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { MAX_FILE_BYTES } = require('../src/main/trail/disk');
const { VERSION } = require('../src/main/trail/format');
const { writeFileAtomic } = require('../src/main/shared/atomic-write');
const { tempDir } = require('./support/main-wiring');
const { linkTo } = require('./support/system-view');
const {
  SEC, MIN, DAY, T0, TODAY, ref, sessionOf, brief, read, at, end, dayFile, cutoffsFile, spansOf, busy, open, listed,
} = require('./support/trail');

test('trail disk: unreadable, newer, oversized and later day files; bad entries; stale temp files', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-15.json'), '{"format": ');
  fs.writeFileSync(path.join(dir, '2026-07-15.json.unreadable'), 'an earlier copy');
  fs.writeFileSync(path.join(dir, '2026-07-16.json'), dayFile('2026-07-16', [sessionOf([end(at('2026-07-16', 9))])], [], { version: VERSION + 1 }));
  const big = dayFile('2026-07-17', [sessionOf([end(at('2026-07-17', 9))])], [], { pad: 'x'.repeat(MAX_FILE_BYTES) });
  fs.writeFileSync(path.join(dir, '2026-07-17.json'), big);
  fs.writeFileSync(path.join(dir, '2026-07-18.json'), dayFile('2026-07-18', [
    sessionOf([
      end(at('2026-07-18', 9)),
      { ...end(at('2026-07-18', 10)), note: 'extra' },
      end(at('2026-07-19', 9)),
      { ts: at('2026-07-18', 11), kind: 'teleport' },
      { ts: at('2026-07-18', 12), kind: 'work', until: at('2026-07-18', 12), counts: { Exploring: 2, Bash: 1, Working: -1 } },
      // The one gate rounds a time as it does for the recorder.
      { ts: at('2026-07-18', 13) + 0.5, kind: 'end', outcome: 'done' },
      { ts: at('2026-07-18', 14), kind: 'build', file: 'a\u0007.js', bucket: '(root)', key: null, isNew: false, count: 1, until: at('2026-07-18', 14) },
    ]),
    { ...sessionOf([end(at('2026-07-18', 9))], 's-2'), provider: 'gemini' },
    { ...sessionOf([end(at('2026-07-18', 9))], 's-3'), project: '' },
    sessionOf([{ ts: at('2026-07-18', 9), kind: 'end', outcome: 'exploded' }], 's-4'),
  ]));
  fs.writeFileSync(path.join(dir, '2026-07-14.json'), dayFile('2026-07-13', [sessionOf([end(at('2026-07-13', 9))])]));
  fs.mkdirSync(path.join(dir, '2026-07-19.json'));
  // Dated after tomorrow: no day this run can write, whatever the file holds.
  const later = dayFile('2026-07-23', [sessionOf([end(at('2026-07-23', 9))])]);
  fs.writeFileSync(path.join(dir, '2026-07-23.json'), later);
  fs.writeFileSync(path.join(dir, '2026-07-24.json'), '{');
  // A temp file a write left behind, under the name writeFileAtomic gives it.
  const leftBehind = { ...fs, renameSync() { throw busy('EIO'); }, unlinkSync() {} };
  assert.throws(() => writeFileAtomic(path.join(dir, '2026-07-18.json'), '{}', { fsImpl: leftBehind }), /EIO/);
  fs.writeFileSync(path.join(dir, 'notes.tmp'), 'kept');

  const { store, warnings, save } = open(dir);
  assert.deepEqual(store.list().map((trail) => [trail.session, trail.crumbs.map((crumb) => crumb.ts)]),
    [['s-1', [at('2026-07-18', 9), at('2026-07-18', 10), at('2026-07-18', 12), at('2026-07-18', 13) + 1]]]);
  const kept = store.list()[0].crumbs;
  assert.equal(JSON.stringify(kept[2].counts), '{"Exploring":2}');
  assert.deepEqual(Object.keys(kept[1]).sort(), ['kind', 'outcome', 'ts']);
  assert.deepEqual(listed(dir), [
    '2026-07-14.json.unreadable', '2026-07-15.json.unreadable', '2026-07-15.json.unreadable-2', '2026-07-16.json',
    '2026-07-17.json', '2026-07-18.json', '2026-07-19.json', '2026-07-23.json', '2026-07-24.json', 'notes.tmp',
  ]);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-15.json.unreadable'), 'utf8'), 'an earlier copy');
  assert.deepEqual(warnings.sort(), [
    'a day file from a later version is kept as it is', 'a day file over 4 MB is kept as it is',
    'an unreadable day file was set aside as .unreadable', 'something other than a file in a day file\'s place is left as it is',
  ]);

  // A day kept as it is is never replaced, even when its crumbs change; a set-aside day is written afresh.
  const newer = fs.readFileSync(path.join(dir, '2026-07-16.json'), 'utf8');
  const unchanged = fs.readFileSync(path.join(dir, '2026-07-18.json'), 'utf8');
  for (const day of ['2026-07-16', '2026-07-17', '2026-07-19', '2026-07-15']) store.end(store.session(ref('s-9')), at(day, 10), 'done');
  save();
  assert.equal(warnings.length, 4, 'no write was tried over the folder');
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-18.json'), 'utf8'), unchanged, 'a day read back is not a change');
  assert.equal(read(path.join(dir, '2026-07-15.json')).sessions.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-16.json'), 'utf8'), newer);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-17.json'), 'utf8'), big);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-23.json'), 'utf8'), later);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-24.json'), 'utf8'), '{');
});

test('trail disk: a day file cut off partway is set aside, the other days still load, and its day is written afresh', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const whole = dayFile('2026-07-20', [sessionOf([end(T0 - DAY), end(T0 - DAY + 1 * SEC)])]);
  const cut = whole.slice(0, Math.floor(whole.length / 2));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), cut);
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [sessionOf([end(T0 - 2 * DAY)])]));
  const { store, save, warnings } = open(dir);
  assert.deepEqual(store.list()[0].crumbs.map(brief), [['end', -2 * DAY, 'done']]);
  store.end(store.session(ref('s-2')), T0 - DAY + 2 * SEC, 'aborted');
  save(T0 + 30 * SEC);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-20.json.unreadable'), 'utf8'), cut);
  assert.deepEqual(read(path.join(dir, '2026-07-20.json')).sessions.map((each) => each.session), ['s-2']);
  assert.deepEqual(warnings, ['an unreadable day file was set aside as .unreadable']);
});

test('trail disk: an unreadable day file with every set-aside name taken is kept as it is', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), '{');
  for (const suffix of ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9']) fs.writeFileSync(path.join(dir, `2026-07-20.json.unreadable${suffix}`), 'x');
  const { store, save, warnings } = open(dir);
  store.end(store.session(ref()), T0 - DAY, 'done');
  save(T0 + 30 * SEC);
  assert.equal(fs.readFileSync(path.join(dir, '2026-07-20.json'), 'utf8'), '{');
  assert.deepEqual(warnings, ['an unreadable day file is kept as it is']);
});

test('trail disk: a day file that cannot be read now is not written; a later save reads it and merges it in', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  const original = dayFile(TODAY, [sessionOf([end(T0 - 1 * MIN)], 's-old'), sessionOf([end(T0 - 1 * MIN)], 's-gone', 'vega-ui')],
    [[T0 - 2 * MIN, T0 - 1 * MIN]]);
  fs.writeFileSync(file, original);
  let locked = true;
  const fsImpl = { ...fs, openSync: (target, ...rest) => {
    if (locked && target === file) throw busy('EBUSY');
    return fs.openSync(target, ...rest);
  } };
  const { store, save, warnings, forget } = open(dir, { fsImpl });
  store.end(store.session(ref()), T0 + 1 * SEC, 'done');
  save(T0 + 30 * SEC);
  forget('vega-ui');
  // Asleep: the run's first span ends at the save before.
  save(T0 + 5 * MIN, true);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  locked = false;
  save(T0 + 5 * MIN + 30 * SEC);
  assert.deepEqual(read(file).sessions.map((each) => [each.session, each.crumbs.length]), [['s-1', 1], ['s-old', 1]]);
  assert.equal(spansOf(file), JSON.stringify([[T0 - 2 * MIN, T0 - 1 * MIN], [T0, T0 + 30 * SEC], [T0 + 5 * MIN, T0 + 5 * MIN + 30 * SEC]]));
  assert.deepEqual(warnings, ['a day file could not be read (EBUSY); its day is not written until it is']);
});

test('trail disk: the folder: a link in its place is never used; one that cannot be checked is tried again; one that cannot be listed is not used', (t) => {
  const root = tempDir(t, 'au-trail-');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  const original = dayFile(TODAY, [sessionOf([end(T0)])]);
  fs.writeFileSync(path.join(elsewhere, `${TODAY}.json`), original);
  const linked = path.join(root, 'linked');
  linkTo(elsewhere, linked);
  const viaLink = open(linked);
  viaLink.store.end(viaLink.store.session(ref()), T0 + 1 * SEC, 'done');
  viaLink.save(T0 + 2 * SEC, true);
  assert.deepEqual([viaLink.store.list().map((trail) => trail.crumbs.length), fs.readdirSync(elsewhere)], [[1], [`${TODAY}.json`]]);
  assert.equal(fs.readFileSync(path.join(elsewhere, `${TODAY}.json`), 'utf8'), original);
  assert.deepEqual(viaLink.warnings, ['the trail folder is not a plain folder; the log stays in memory']);

  // lstat fails for a while: nothing is read or written until it does not.
  const dir = path.join(root, 'trail');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  let denied = true;
  const flaky = { ...fs, lstatSync: (file, ...rest) => {
    if (denied && file === dir) throw busy('EPERM');
    return fs.lstatSync(file, ...rest);
  } };
  const pending = open(dir, { fsImpl: flaky });
  pending.store.end(pending.store.session(ref()), T0 + 1 * SEC, 'done');
  pending.save(T0 + 30 * SEC);
  // Not even the lock: nothing is made before the folder is checked.
  assert.deepEqual([fs.readdirSync(dir), pending.store.size], [['2026-07-20.json'], 1]);
  denied = false;
  pending.save(T0 + 1 * MIN);
  assert.deepEqual([listed(dir), pending.store.size], [['2026-07-20.json', `${TODAY}.json`], 2]);
  denied = true;
  const kept = fs.readFileSync(path.join(dir, `${TODAY}.json`), 'utf8');
  pending.store.end(pending.store.session(ref('s-3')), T0 + 70 * SEC, 'done');
  pending.save(T0 + 90 * SEC, true);
  assert.equal(fs.readFileSync(path.join(dir, `${TODAY}.json`), 'utf8'), kept);
  assert.deepEqual(pending.warnings, ['the trail folder could not be checked (EPERM); the log is not saved until it can']);

  // The folder swapped for a link after the load: nothing is written through it.
  const swapped = path.join(root, 'swapped');
  fs.mkdirSync(swapped);
  const late = open(swapped);
  late.store.end(late.store.session(ref()), T0 + 1 * SEC, 'done');
  fs.rmSync(swapped, { recursive: true });
  linkTo(elsewhere, swapped);
  late.save(T0 + 30 * SEC, true);
  assert.deepEqual([fs.readdirSync(elsewhere), late.warnings], [[`${TODAY}.json`], ['the trail folder is not a plain folder; the log stays in memory']]);
  assert.equal(fs.readFileSync(path.join(elsewhere, `${TODAY}.json`), 'utf8'), original);

  // readdir fails at startup: the folder is not used for the run.
  const unlisted = open(dir, { fsImpl: { ...fs, readdirSync() { throw busy('EACCES'); } } });
  const before = fs.readFileSync(path.join(dir, `${TODAY}.json`), 'utf8');
  unlisted.store.end(unlisted.store.session(ref('s-2')), T0 + 2 * SEC, 'done');
  unlisted.save(T0 + 30 * SEC, true);
  assert.equal(fs.readFileSync(path.join(dir, `${TODAY}.json`), 'utf8'), before);
  assert.deepEqual(unlisted.warnings, ['the trail folder could not be listed (EACCES); the log stays in memory']);
});

test('trail disk: a link found in a day file\'s place is not read, and its day is not written over it', (t) => {
  const root = tempDir(t, 'au-trail-');
  const outside = path.join(root, 'outside.json');
  const original = dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]);
  fs.writeFileSync(outside, original);
  const dir = path.join(root, 'trail');
  fs.mkdirSync(dir);
  const link = path.join(dir, '2026-07-20.json');
  try {
    fs.symlinkSync(outside, link, 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('making a file link needs Developer Mode or admin rights here');
    throw error;
  }
  const { store, warnings, save } = open(dir);
  assert.deepEqual([store.list().length, warnings], [0, ['something other than a file in a day file\'s place is left as it is']]);
  store.end(store.session(ref()), T0 - DAY + 1 * SEC, 'done');
  save(T0 + 1 * SEC, true);
  assert.deepEqual([fs.lstatSync(link).isSymbolicLink(), fs.readFileSync(outside, 'utf8') === original], [true, true]);
});

test('trail disk: the sweep and the temp clean-up delete only plain files under names the log makes, and say when a delete fails', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(dir);
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  fs.writeFileSync(path.join(dir, '2024-05-01.json'), dayFile('2024-05-01', [sessionOf([end(at('2024-05-01', 9))])]));
  const cutoffs = cutoffsFile({ 'vega-ui': T0 - DAY });
  fs.writeFileSync(path.join(dir, 'forgotten.json'), cutoffs);
  const plain = ['2024-05-01.json.unreadable', '2024-05-01.json.unreadable-2', '2024-05-01.json.unreadable-1', '2024-05-01.json.unreadable-0',
    '2024-05-01.json.unreadable-10', '0000-00-00.json', '2024-02-30.json', 'notes.json',
    '.2026-07-20.json.1.2.ab.tmp', '.2026-07-20.json.unreadable.1.2.ab.tmp', '.forgotten.json.1.2.ab.tmp', '.0000-00-00.json.1.2.ab.tmp',
    '.notes.json.1.2.ab.tmp'];
  for (const name of plain) fs.writeFileSync(path.join(dir, name), 'x');
  // Links under names the log makes: an old day's and a temp file's.
  linkTo(elsewhere, path.join(dir, '2024-04-30.json'));
  linkTo(elsewhere, path.join(dir, '.2026-07-19.json.1.2.ab.tmp'));
  const fsImpl = { ...fs, unlinkSync: (target) => {
    if (path.basename(target) === '2024-05-01.json.unreadable') throw busy('EBUSY');
    return fs.unlinkSync(target);
  } };
  // The log keeps one day with crumbs: 2024-05-01 is dropped, and every older day file with it.
  const { save, warnings } = open(dir, { limits: { days: 1 }, fsImpl });
  save(T0 + 30 * SEC);
  assert.deepEqual(listed(dir), [
    '.0000-00-00.json.1.2.ab.tmp', '.2026-07-19.json.1.2.ab.tmp', '.2026-07-20.json.unreadable.1.2.ab.tmp', '.notes.json.1.2.ab.tmp',
    '0000-00-00.json', '2024-02-30.json', '2024-04-30.json', '2024-05-01.json.unreadable', '2024-05-01.json.unreadable-0',
    '2024-05-01.json.unreadable-1', '2024-05-01.json.unreadable-10', '2026-07-20.json', 'forgotten.json', 'notes.json',
  ]);
  assert.equal(fs.readFileSync(path.join(dir, 'forgotten.json'), 'utf8'), cutoffs);
  assert.deepEqual(warnings, ['a file of the log could not be deleted (EBUSY)']);
});

test('trail disk: a day left with nothing deletes its file only when lstat finds a plain file there', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  const { store, save, forget } = open(dir);
  store.end(store.session(ref()), T0 - DAY, 'done');
  save(T0 + 30 * SEC);
  // Something else put in the day file's place after the load.
  const file = path.join(dir, '2026-07-20.json');
  fs.rmSync(file);
  linkTo(elsewhere, file);
  forget('orion-api');
  assert.equal(fs.lstatSync(file).isFile(), false);
  assert.deepEqual(listed(dir), ['2026-07-20.json', 'forgotten.json']);
});

test('trail disk: reserved or odd project and session ids stay inside the day file; every name is a day', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  const ids = ['CON', 'nul.json', 'COM1', 'aux.', '..', '../../x', '..\\..\\x', 'a:b', 'x/y', 'C:\\Users\\alice', '2026-07-22', ' * ? '];
  const { store, save } = open(dir);
  ids.forEach((id, i) => store.end(store.session(ref(id, id)), T0 + i * SEC, 'done'));
  save(T0 + 1 * MIN, true);
  assert.deepEqual([fs.readdirSync(root), listed(dir)], [['trail'], [`${TODAY}.json`]]);
  const back = open(dir, { now: T0 + 2 * MIN }).store.list().map((trail) => [trail.project, trail.session]);
  assert.deepEqual(back, ids.map((id) => [id, id]));
});

test('trail disk: a day file dated past tomorrow at the load is not written before its day; then it is read whole and merged', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  const original = dayFile(TODAY, [sessionOf([end(T0 - 1 * MIN)], 's-old')]);
  fs.writeFileSync(file, original);
  // The clock was two days behind at the start: the day is after tomorrow.
  const log = open(dir, { now: T0 - 2 * DAY });
  // A day later it is tomorrow, and a crumb on it is kept but not written over the file, while
  // the save writes the day of a crumb on today.
  log.save(T0 - 1 * DAY);
  log.store.end(log.store.session(ref()), at(TODAY, 1), 'done');
  log.store.end(log.store.session(ref('s-2')), T0 - 1 * DAY + 10 * SEC, 'done');
  log.save(T0 - 1 * DAY + 30 * SEC);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.existsSync(path.join(dir, '2026-07-20.json'))], [original, true]);
  // Its day comes: the file is read, and written with both sessions.
  log.save(T0);
  assert.deepEqual(read(file).sessions.map((each) => [each.session, each.crumbs.map((crumb) => crumb.ts)]),
    [['s-1', [at(TODAY, 1)]], ['s-old', [T0 - 1 * MIN]]]);
  assert.deepEqual(log.warnings, ['a day file dated ahead of the clock is read now that its day has come']);
});

test('trail disk: a day file it could not read is tried again only in the log\'s own folder, never through a link swapped in', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  fs.mkdirSync(dir);
  const file = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(file, dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, '2026-07-20.json'), '{');
  let locked = true;
  const fsImpl = { ...fs, openSync: (target, ...rest) => {
    if (locked && target === file) throw busy('EBUSY');
    return fs.openSync(target, ...rest);
  } };
  const { store, save, warnings } = open(dir, { fsImpl });
  fs.rmSync(dir, { recursive: true });
  linkTo(elsewhere, dir);
  locked = false;
  save(T0 + 30 * SEC);
  assert.deepEqual([store.size, fs.readdirSync(elsewhere), fs.readFileSync(path.join(elsewhere, '2026-07-20.json'), 'utf8')],
    [0, ['2026-07-20.json'], '{']);
  assert.deepEqual(warnings, [
    'a day file could not be read (EBUSY); its day is not written until it is', 'the trail folder is not a plain folder; the log stays in memory',
  ]);
});

test('trail disk: a folder whose real path is not the state folder\'s own trail folder is not used', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  const elsewhere = path.join(root, 'elsewhere');
  for (const folder of [dir, elsewhere]) {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  }
  // Nothing read, and nothing written where the folder's name leads.
  const check = (log, name) => {
    log.store.end(log.store.session(ref('s-2')), T0 + 1 * SEC, 'done');
    log.save(T0 + 30 * SEC, true);
    assert.deepEqual([log.store.size, fs.readdirSync(dir), log.warnings],
      [1, ['2026-07-20.json'], ['the trail folder is not a plain folder; the log stays in memory']], name);
  };
  // What a junction spelled by volume id gives on Windows: lstat finds a folder, realpath answers elsewhere.
  const realpathSync = Object.assign((...args) => fs.realpathSync(...args), {
    native: (at, ...rest) => fs.realpathSync.native(at === dir ? elsewhere : at, ...rest),
  });
  check(open(dir, { fsImpl: { ...fs, realpathSync } }), 'realpath answers elsewhere');
  if (process.platform !== 'win32') return t.skip('a junction spelled by volume id is a Windows link');
  fs.rmSync(dir, { recursive: true });
  const drive = path.parse(root).root;
  try {
    const volume = execFileSync('mountvol', [drive, '/L'], { encoding: 'utf8' }).trim();
    fs.symlinkSync(`${volume}${elsewhere.slice(drive.length)}`, dir, 'junction');
  } catch (error) {
    return t.skip(`no junction spelled by volume id could be made here (${error.code || error.message})`);
  }
  assert.equal(fs.lstatSync(dir).isSymbolicLink(), false, 'lstat takes it for a folder');
  check(open(dir), 'a junction spelled by volume id');
});
