'use strict';

// src/main/trail/lock.js: one run at a time reads and writes the ship's log's folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LOCK_FILE, createTrailLock } = require('../src/main/trail/lock');
const { createTrailFolder } = require('../src/main/trail/folder');
const { tempDir } = require('./support/main-wiring');
const { linkTo } = require('./support/system-view');
const { fail } = require('./support/fake-links');
const { createWorld } = require('./support/transcripts');
const { SEC, MIN, DAY, T0, TODAY, ref, sessionOf, end, dayFile, cutoffsFile, open, listed } = require('./support/trail');

// What a run says when it finds the lock held, and when the lock is a running copy's or not a lock.
const WAITING = 'The ship\'s log found its lock held: another copy of the app is running, or one left the lock behind. This run\'s ' +
  'log is not saved while that is unknown; a lock left behind is taken over within 15 minutes, and the log is saved from then.';
const OFF = 'The ship\'s log is not saved in this run: another copy of the app used its lock while this one ran, or ' +
  'something else is in the lock\'s place. This run\'s log stays in memory until the app closes.';
// The first run's process, and the only one running: the tests' logs are processes of their own.
const FIRST = 101;
const running = (pid) => pid === FIRST;
const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
const lockText = (pid, token = '0'.repeat(32), start = T0) => `${pid} ${token} ${start}`;
// A lock file that last changed at `when`.
function writeLock(dir, text, when) {
  const file = path.join(dir, LOCK_FILE);
  fs.writeFileSync(file, text);
  fs.utimesSync(file, new Date(when), new Date(when));
  return file;
}

test('trail lock: a second log on the folder reads, writes and deletes nothing, temp files included; the first goes on', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  fs.writeFileSync(path.join(dir, 'forgotten.json'), cutoffsFile({ 'vega-ui': T0 - 2 * DAY }));
  const first = open(dir, { pid: FIRST, alive: running });
  // The first run is writing a day: its temp file is there when the second starts.
  fs.writeFileSync(path.join(dir, `.${TODAY}.json.1.2.ab.tmp`), '{');
  const before = filesOf(dir);
  assert.match(before[LOCK_FILE], new RegExp(`^${FIRST} [0-9a-f]{32} ${T0}$`));

  const second = open(dir, { alive: running });
  assert.equal(second.store.size, 0);
  second.store.end(second.store.session(ref('s-2')), T0 + 1 * SEC, 'done');
  second.forget('orion-api');
  second.save(T0 + 1 * MIN, true);
  assert.deepEqual([filesOf(dir), second.warnings, second.notices], [before, [], [WAITING]]);

  first.store.end(first.store.session(ref('s-3')), T0 + 1 * SEC, 'done');
  first.save(T0 + 1 * MIN, true);
  assert.deepEqual(listed(dir), [`.${TODAY}.json.1.2.ab.tmp`, '2026-07-20.json', `${TODAY}.json`, 'forgotten.json']);
  assert.equal(fs.existsSync(path.join(dir, LOCK_FILE)), false, 'the stop gives the lock up');
});

test('trail lock: a log that finds no folder makes it and takes the lock at the load; a second one writes nothing, even before the first saves', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  const first = open(dir, { pid: FIRST, alive: running });
  assert.deepEqual(fs.readdirSync(dir), [LOCK_FILE]);
  const second = open(dir, { alive: running });
  second.store.end(second.store.session(ref('s-2')), T0 + 2 * SEC, 'done');
  second.forget('vega-ui');
  second.save(T0 + 1 * MIN, true);
  assert.deepEqual([fs.readdirSync(dir), second.notices], [[LOCK_FILE], [WAITING]]);
  first.store.end(first.store.session(ref()), T0 + 1 * SEC, 'done');
  first.save(T0 + 2 * MIN, true);
  assert.deepEqual(fs.readdirSync(dir), [`${TODAY}.json`]);
});

test('trail lock: a log that could not make the folder at the load loads at its first save, and finds the lock held', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  let denied = true;
  const fsImpl = { ...fs, mkdirSync: (...args) => {
    if (denied) {
      denied = false;
      fail('EACCES');
    }
    return fs.mkdirSync(...args);
  } };
  const first = open(dir, { alive: running, fsImpl });
  open(dir, { pid: FIRST });
  first.store.end(first.store.session(ref()), T0 + 1 * SEC, 'done');
  first.save(T0 + 1 * MIN, true);
  assert.deepEqual([fs.readdirSync(dir), first.warnings, first.notices],
    [[LOCK_FILE], ['the trail folder could not be made (EACCES); the log is not read or saved until it can be'], [WAITING]]);
});

test('trail lock: a lock is taken over when its process is gone or is this one, it last changed before the system started or over 15 minutes ago, or it holds no owner a minute on', (t) => {
  const day = dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]);
  // [case, lock text, changed, process running, system up for, taken over]
  const cases = [
    ['gone', lockText(424242), T0, false, DAY, true],
    ['running', lockText(424242), T0, true, DAY, false],
    ['this process, another run\'s token', lockText(77), T0, true, DAY, true],
    ['running, changed before the system started', lockText(424242), T0 - 7 * MIN, true, 5 * MIN, true],
    ['running, changed just after the system started', lockText(424242), T0 - 3 * MIN, true, 5 * MIN, false],
    ['running, moved on 14 minutes ago', lockText(424242), T0 - 14 * MIN, true, DAY, false],
    ['running, not moved on for 16 minutes', lockText(424242), T0 - 16 * MIN, true, DAY, true],
    ['unwritten, just now', '', T0, true, DAY, false],
    ['unwritten, long ago', '', T0 - 2 * MIN, true, DAY, true],
    ['not a lock, long ago', 'x'.repeat(300), T0 - 2 * MIN, true, DAY, true],
    ['a lock of an older shape, running', `424242 ${'0'.repeat(32)}`, T0, true, DAY, false],
  ];
  for (const [name, text, changed, alive, up, taken] of cases) {
    const dir = tempDir(t, 'au-trail-');
    fs.writeFileSync(path.join(dir, '2026-07-20.json'), day);
    const lock = writeLock(dir, text, changed);
    const log = open(dir, { pid: 77, alive: () => alive, uptime: () => up / 1000 });
    assert.deepEqual([log.store.size, log.notices], taken ? [1, []] : [0, [WAITING]], name);
    assert.equal(fs.readFileSync(lock, 'utf8').startsWith('77 '), taken, name);
  }
});

test('trail lock: a lock found held is asked again at each save, and taken over only if it is still as found once it counts as left behind', (t) => {
  const day = dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]);
  // A lock a process that still runs last moved on a minute before the run started.
  const start = (meanwhile) => {
    const dir = tempDir(t, 'au-trail-');
    fs.writeFileSync(path.join(dir, '2026-07-20.json'), day);
    const file = writeLock(dir, lockText(424242), T0 - 1 * MIN);
    const log = open(dir, { pid: 77, alive: () => true });
    log.store.end(log.store.session(ref('s-2')), T0 + 1 * SEC, 'done');
    log.save(T0 + 10 * MIN);
    assert.deepEqual([log.store.size, listed(dir), fs.readFileSync(file, 'utf8')], [1, ['2026-07-20.json'], lockText(424242)]);
    meanwhile(file);
    log.save(T0 + 16 * MIN);
    log.save(T0 + 40 * MIN);
    return { dir, file, log };
  };
  // Still as found 15 minutes after it last moved on: left behind. The log is read, and saved from then.
  const left = start(() => {});
  assert.deepEqual([left.log.store.size, listed(left.dir), left.log.notices], [2, ['2026-07-20.json', `${TODAY}.json`], [WAITING]]);
  assert.match(fs.readFileSync(left.file, 'utf8'), /^77 /);
  // Moved on, given up or replaced meanwhile: a running copy's. Never taken, however long it then stays still.
  const cases = {
    'moved on': (file) => fs.utimesSync(file, new Date(T0 + 5 * MIN), new Date(T0 + 5 * MIN)),
    'given up': (file) => fs.unlinkSync(file),
    replaced: (file) => writeLock(path.dirname(file), lockText(424242, '2'.repeat(32)), T0 - 1 * MIN),
  };
  for (const [name, meanwhile] of Object.entries(cases)) {
    const run = start(meanwhile);
    assert.deepEqual([run.log.store.size, listed(run.dir), run.log.notices], [1, ['2026-07-20.json'], [WAITING, OFF]], name);
    assert.equal(fs.existsSync(run.file) && !fs.readFileSync(run.file, 'utf8').startsWith('424242 '), false, name);
  }
});

test('trail lock: whether the owner runs is asked of the system; a lock another run wrote is not given up', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, LOCK_FILE);
  const folder = createTrailFolder(dir, { log: () => {} });
  const lockOf = () => createTrailLock(dir, { folder });
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  let reused = true;
  try { process.kill(gone, 0); } catch (error) { reused = error.code !== 'ESRCH'; }
  if (reused) return t.skip('the pid of the process that ended is in use again');
  const now = Date.now();
  fs.writeFileSync(file, lockText(process.ppid));
  assert.equal(lockOf().take(now, now), 'waiting', 'the process that started this one runs');
  fs.writeFileSync(file, lockText(gone));
  const changed = Math.round(fs.statSync(file).mtimeMs);
  const lock = lockOf();
  assert.equal(lock.take(now, now), 'held', 'the process that wrote it has ended');
  // The span the ended run held: from its start to the lock's last change, once.
  assert.deepEqual([lock.left(), lock.left()], [[T0, changed], null]);
  const mine = fs.readFileSync(file, 'utf8');
  lock.release();
  assert.equal(fs.existsSync(file), false);
  // Another run's lock in its place by the stop is left to it.
  assert.equal(lock.take(now, now), 'held');
  fs.writeFileSync(file, lockText(gone, '1'.repeat(32)));
  lock.release();
  assert.equal(fs.readFileSync(file, 'utf8'), lockText(gone, '1'.repeat(32)));
  assert.match(mine, new RegExp(`^${process.pid} [0-9a-f]{32} ${now}$`));
});

test('trail lock: something but a file in the lock\'s place keeps the log in memory, left as it is', (t) => {
  const root = tempDir(t, 'au-trail-');
  const dir = path.join(root, 'trail');
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(root, 'elsewhere'));
  linkTo(path.join(root, 'elsewhere'), path.join(dir, LOCK_FILE));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  const log = open(dir);
  log.store.end(log.store.session(ref('s-2')), T0 + 1 * SEC, 'done');
  log.save(T0 + 1 * MIN, true);
  assert.deepEqual([log.store.size, listed(dir), fs.lstatSync(path.join(dir, LOCK_FILE)).isSymbolicLink()], [1, ['2026-07-20.json'], true]);
  assert.deepEqual([log.warnings, log.notices], [[], [OFF]]);
});

test('trail lock: two runs that take over one abandoned lock at once: one holds it at its next save, the other writes nothing', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = writeLock(dir, lockText(424242), T0 - 1 * MIN);
  let second = null;
  // The second run takes the lock over between the first's read of it and the first's delete.
  const fsImpl = { ...fs, unlinkSync: (target) => {
    if (target === file && !second) second = open(dir, { pid: 2002 });
    return fs.unlinkSync(target);
  } };
  const first = open(dir, { pid: FIRST, fsImpl });
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`^${FIRST} `));
  for (const run of [second, first]) {
    run.store.end(run.store.session(ref()), T0 + 1 * SEC, 'done');
    run.save(T0 + 30 * SEC);
  }
  assert.deepEqual([second.notices, first.notices, listed(dir)], [[OFF], [], [`${TODAY}.json`]]);
});

test('trail lock: a folder deleted mid-run is made again with the lock; one another run made meanwhile is left to it', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  const first = open(dir, { pid: FIRST });
  first.store.end(first.store.session(ref()), T0 + 1 * SEC, 'done');
  fs.rmSync(dir, { recursive: true });
  first.save(T0 + 30 * SEC);
  assert.deepEqual([listed(dir), fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8').startsWith(`${FIRST} `)], [[`${TODAY}.json`], true]);
  // Gone again, and another run makes the folder and takes the lock before this run's next save.
  fs.rmSync(dir, { recursive: true });
  const other = open(dir, { pid: 2002, alive: running });
  first.store.end(first.store.session(ref('s-2')), T0 + 40 * SEC, 'done');
  first.save(T0 + 1 * MIN);
  assert.deepEqual([listed(dir), first.notices, other.notices], [[], [OFF], []]);
});

test('trail lock: a lock whose text could not be written is deleted, and taken at a later save', (t) => {
  const dir = tempDir(t, 'au-trail-');
  let full = true;
  // A full disk: the lock's text does not all fit. One write call would stop short with no error.
  const fsImpl = { ...fs, writeSync: () => 1, writeFileSync: (file, ...rest) => {
    if (typeof file === 'number' && full) {
      full = false;
      fail('ENOSPC');
    }
    return fs.writeFileSync(file, ...rest);
  } };
  const log = open(dir, { fsImpl });
  assert.deepEqual([fs.readdirSync(dir), log.warnings], [[], ['the log\'s lock could not be taken (ENOSPC); the log is not read or saved until it can']]);
  log.store.end(log.store.session(ref()), T0 + 1 * SEC, 'done');
  log.save(T0 + 30 * SEC);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${TODAY}.json`, LOCK_FILE]);
});

test('trail lock: a Tracker whose lock another running process holds says so once and keeps its log in memory; its own lock goes at its stop', (t) => {
  const world = createWorld(t);
  const trailDir = path.join(path.dirname(world.statePath), 'trail');
  fs.mkdirSync(trailDir, { recursive: true });
  fs.writeFileSync(path.join(trailDir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]));
  const lock = path.join(trailDir, LOCK_FILE);
  // The process that started this one runs, and its lock changed just now.
  fs.writeFileSync(lock, lockText(process.ppid));
  const before = filesOf(trailDir);
  const warn = t.mock.method(console, 'warn', () => {});
  const busy = world.live({ trail: true }).tracker;
  busy.trail.load();
  busy.trail.store.end(busy.trail.store.session(ref()), T0 + 1 * SEC, 'done');
  busy.trail.save();
  busy.stop();
  assert.deepEqual(filesOf(trailDir), before);
  const { warnings, feed } = busy.snapshot();
  assert.deepEqual([warnings, feed.filter((entry) => entry.kind === 'warning').map((entry) => entry.text)], [[WAITING], [WAITING]]);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), [`[trail] ${WAITING}`]);

  fs.rmSync(lock);
  const own = world.live({ trail: true }).tracker;
  own.trail.load();
  assert.equal(fs.readFileSync(lock, 'utf8').startsWith(`${process.pid} `), true);
  own.stop();
  assert.equal(fs.existsSync(lock), false);
});
