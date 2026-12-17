'use strict';

// src/main/trail/disk.js: the ship's log in day files beside the state file; the Tracker's saves,
// forgets and stop, and the log's limits on disk. trail-disk-refusals.test.js: the files it leaves
// alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTrailLog } = require('../src/main/trail/log');
const { MAX_FILE_BYTES } = require('../src/main/trail/disk');
const { LOCK_FILE } = require('../src/main/trail/lock');
const { FORMAT, VERSION } = require('../src/main/trail/format');
const { SLUG, CLAUDE_SESSION, appendJsonl, claude } = require('./support/transcripts');
const { startClaude, appendAndPoll, sweepAt } = require('./support/live-session');
const { tempDir } = require('./support/main-wiring');
const {
  SEC, MIN, DAY, T0, TODAY, ref, sessionOf, brief, dayOfTs, read, at, end, dayFile, spansOf, busy, open, tickTracker, listed,
} = require('./support/trail');

test('trail disk: days are written on save only, again only once their crumbs changed; the next run reads them back', (t) => {
  const session = startClaude(t, { trackerOptions: { trail: true } });
  const { dir, tracker, world } = session;
  const trailDir = path.join(path.dirname(world.statePath), 'trail');
  appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_e1', 'Edit', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_e1'),
  ], T0 + 2 * SEC);
  assert.deepEqual(listed(trailDir), [], 'no day written before the save tick');

  tracker.trail.save();
  const file = path.join(trailDir, `${TODAY}.json`);
  const saved = read(file);
  assert.deepEqual([saved.format, saved.version, saved.day, JSON.stringify(saved.watched)],
    [FORMAT, VERSION, TODAY, JSON.stringify([[T0, T0 + 2 * SEC]])]);
  assert.deepEqual(saved.sessions.map((each) => [each.project, each.session, each.crumbs.length]), [[SLUG, CLAUDE_SESSION, 2]]);

  // Unchanged, the day is not written again, nor for its watched span: the lock keeps how far the run went.
  fs.rmSync(file);
  tickTracker(session, T0 + 10 * MIN);
  assert.equal(fs.existsSync(file), false);
  appendAndPoll(session, [claude.tool(dir, T0 + 10 * MIN + 30 * SEC, 'toolu_r1', 'Read', { file_path: path.join(dir, 'src', 'a.js') })],
    T0 + 10 * MIN + 30 * SEC);
  tracker.trail.save();
  assert.equal(spansOf(file), JSON.stringify([[T0, T0 + 10 * MIN + 30 * SEC]]));

  // Stopping writes the span to the moment it stopped.
  world.clock.set(T0 + 11 * MIN);
  tracker.stop();
  assert.equal(spansOf(file), JSON.stringify([[T0, T0 + 11 * MIN]]));

  // The next run, within the live window of the transcript: the same visit, read back whole.
  world.clock.set(T0 + 12 * MIN);
  appendJsonl(session.file, [claude.prompt(dir, T0 + 12 * MIN, 'again')], T0 + 12 * MIN);
  const next = world.live({ trail: true });
  next.tracker.trail.load();
  next.tracker.scan(true);
  assert.deepEqual(next.tracker.trail.store.list()[0].crumbs.map(brief), [
    ['enter', 0, false], ['build', 1 * SEC, path.join('src', 'a.js')], ['work', 10 * MIN + 30 * SEC, null],
  ]);
  assert.equal(next.tracker.trail.store.list()[0].crumbs[1].count, 1, 'the scan does not count the edit again');
  next.tracker.stop();
  assert.equal(spansOf(file), JSON.stringify([[T0, T0 + 11 * MIN], [T0 + 12 * MIN, T0 + 12 * MIN]]));
});

test('trail disk: a Tracker not asked to save the log keeps it in memory and writes no trail folder', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  appendAndPoll(session, [claude.prompt(dir, T0 + 1 * SEC, 'hi')], T0 + 1 * SEC);
  tickTracker(session, T0 + 7 * MIN);
  sweepAt(session, T0 + 7 * MIN);
  assert.deepEqual(tracker.trail.store.list().map((trail) => trail.session), [CLAUDE_SESSION]);
  tracker.forgetProject(SLUG);
  tracker.stop();
  assert.deepEqual([tracker.trail.store.list(), fs.readdirSync(path.dirname(world.statePath))], [[], ['universe-state.json']]);
});

test('trail disk: forgetting a project rewrites its days at once; a line from before the forget adds nothing', (t) => {
  const session = startClaude(t, { trackerOptions: { trail: true } });
  const { dir, tracker, world } = session;
  appendAndPoll(session, [claude.prompt(dir, T0 + 1 * SEC, 'hi')], T0 + 1 * SEC);
  tickTracker(session, T0 + 7 * MIN);
  sweepAt(session, T0 + 7 * MIN);
  const file = path.join(path.dirname(world.statePath), 'trail', `${TODAY}.json`);
  const before = fs.readFileSync(file, 'utf8');
  tracker.forgetProject(SLUG);
  const saved = read(file);
  assert.deepEqual([saved.sessions.length, saved.watched.length], [0, 1]);
  // A line stamped before the forget and read after it: the project stays forgotten, and the log keeps none of it.
  appendAndPoll(session, [claude.prompt(dir, T0 + 6 * MIN, 'late')], T0 + 7 * MIN + 10 * SEC);
  tracker.trail.save();
  assert.deepEqual([tracker.trail.store.list(), read(file).sessions], [[], []]);
  tracker.stop();
  // A copy the forget never reached: the next run reads none of the forgotten project's crumbs.
  fs.writeFileSync(file, before);
  const next = world.live({ trail: true });
  next.tracker.trail.load();
  assert.deepEqual(next.tracker.trail.store.list(), []);
  next.tracker.stop();
});

test('trail disk: a crumb that names no day is skipped by the save; a failing log never stops a save, a forget or the Tracker', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const session = startClaude(t, { trackerOptions: { trail: true } });
  const { dir, tracker, world } = session;
  const file = path.join(path.dirname(world.statePath), 'trail', `${TODAY}.json`);
  appendAndPoll(session, [claude.prompt(dir, T0 + 1 * SEC, 'hi')], T0 + 1 * SEC);
  const trail = tracker.trail.store.list()[0];
  for (const ts of [NaN, 1e300, -1e300, 'soon']) trail.crumbs.push({ ts, kind: 'end', outcome: 'done' });
  tracker.trail.save();
  assert.deepEqual(read(file).sessions[0].crumbs.map((crumb) => crumb.ts - T0), [0]);

  t.mock.method(tracker.trail.store, 'retain', () => { throw new Error('boom'); });
  tickTracker(session, T0 + 7 * MIN);
  sweepAt(session, T0 + 7 * MIN);
  tracker.trail.save();
  tracker.forgetProject(SLUG);
  assert.deepEqual(tracker.snapshot().projects.map((project) => project.id), [], 'the forget completed');
  assert.equal(tracker.trail.store.size, 0);
  world.clock.set(T0 + 8 * MIN);
  fs.rmSync(world.statePath, { force: true });
  tracker.stop();
  assert.equal(fs.existsSync(world.statePath), true, 'the stop saved the state file');
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), ['[trail] boom']);
});

test('trail disk: once the log stopped, a save, a forget or a second stop writes nothing', (t) => {
  const dir = path.join(tempDir(t, 'au-trail-'), 'trail');
  const clock = { now: T0 };
  const warn = t.mock.method(console, 'warn', () => {});
  const trail = createTrailLog({ dir, shipRecord: () => undefined, projectPath: () => null, forgotten: () => ({}), now: () => clock.now });
  trail.load();
  trail.store.end(trail.store.session(ref()), T0 + 1 * SEC, 'done');
  trail.store.end(trail.store.session(ref('s-2', 'vega-ui')), T0 + 1 * SEC, 'done');
  clock.now = T0 + 1 * MIN;
  trail.stop();
  const file = path.join(dir, `${TODAY}.json`);
  const stopped = fs.readFileSync(file, 'utf8');
  assert.equal(spansOf(file), JSON.stringify([[T0, T0 + 1 * MIN]]));

  clock.now = T0 + 10 * MIN;
  trail.store.end(trail.store.session(ref('s-3')), T0 + 9 * MIN, 'done');
  trail.save();
  trail.forgetProjects(['vega-ui']);
  trail.stop();
  assert.equal(fs.readFileSync(file, 'utf8'), stopped);
  assert.deepEqual(trail.store.list().map((each) => each.session), ['s-1', 's-3'], 'the forget still leaves memory');
  assert.equal(warn.mock.callCount(), 0);
});

test('trail disk: a failed write keeps the day to write on the next save, and leaves no temp file', (t) => {
  const dir = tempDir(t, 'au-trail-');
  let fail = 1;
  const fsImpl = { ...fs, renameSync: (...args) => {
    if (fail-- > 0) throw busy('ENOSPC');
    return fs.renameSync(...args);
  } };
  const { store, warnings, save } = open(dir, { fsImpl });
  store.end(store.session(ref()), T0 - DAY, 'done');
  save(T0 + 2 * SEC);
  assert.deepEqual([listed(dir), warnings], [[], ['a day of the log could not be saved (ENOSPC)']]);
  save(T0 + 3 * SEC);
  assert.deepEqual(listed(dir), ['2026-07-20.json']);
  assert.deepEqual(read(path.join(dir, '2026-07-20.json')).sessions[0].crumbs.map(brief), [['end', -DAY, 'done']]);
});

test('trail disk: a write that fails halfway leaves the day file as it was, and no temp file', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, '2026-07-20.json');
  const original = dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]);
  fs.writeFileSync(file, original);
  let fail = true;
  const fsImpl = { ...fs, writeFileSync: (target, text, ...rest) => {
    // The lock is written through its descriptor; a day file's temp file, by name.
    if (!fail || typeof target === 'number') return fs.writeFileSync(target, text, ...rest);
    fs.writeFileSync(target, String(text).slice(0, 40), ...rest);
    throw busy('ENOSPC');
  } };
  const { store, save, warnings } = open(dir, { fsImpl });
  store.end(store.session(ref('s-2')), T0 - DAY + 1 * SEC, 'aborted');
  save(T0 + 30 * SEC);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), listed(dir)], [original, ['2026-07-20.json']]);
  assert.deepEqual(warnings, ['a day of the log could not be saved (ENOSPC)']);
  fail = false;
  save(T0 + 1 * MIN);
  assert.deepEqual(read(file).sessions.map((each) => each.session), ['s-1', 's-2']);
});

test('trail disk: a forgotten project\'s crumbs are not read back, and its days are rewritten without them', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const forgetAt = T0 - DAY;
  const file = path.join(dir, '2026-07-20.json');
  fs.writeFileSync(file, dayFile('2026-07-20', [
    sessionOf([end(forgetAt - 2 * MIN), end(forgetAt + 2 * MIN)]),
    sessionOf([end(forgetAt - 2 * MIN)], 's-2', 'vega-ui'),
  ]));
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [sessionOf([end(forgetAt - DAY)])]));
  const { store, save } = open(dir, { forgotten: { 'orion-api': { at: forgetAt } } });
  assert.deepEqual(store.list().map((trail) => [trail.project, trail.crumbs.map((crumb) => crumb.ts - forgetAt)]),
    [['orion-api', [2 * MIN]], ['vega-ui', [-2 * MIN]]]);
  save();
  assert.deepEqual(read(file).sessions.map((each) => [each.project, each.crumbs.length]), [['orion-api', 1], ['vega-ui', 1]]);
  assert.equal(fs.existsSync(path.join(dir, '2026-07-19.json')), false, 'a day left with nothing loses its file');
});

test('trail disk: with its forget record unsaved, a stop takes a forgotten day it could not write, and each day it could not read', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, '2026-07-20.json');
  const written = path.join(dir, '2026-07-19.json');
  const unreadable = path.join(dir, '2026-07-18.json');
  fs.writeFileSync(file, dayFile('2026-07-20', [sessionOf([end(T0 - DAY)]), sessionOf([end(T0 - DAY)], 's-2', 'vega-ui')]));
  fs.writeFileSync(written, dayFile('2026-07-19', [sessionOf([end(T0 - 2 * DAY)]), sessionOf([end(T0 - 2 * DAY)], 's-2', 'vega-ui')]));
  fs.writeFileSync(unreadable, dayFile('2026-07-18', [sessionOf([end(T0 - 3 * DAY)])]));
  const failing = new Set(['2026-07-20.json', 'forgotten.json']);
  const fsImpl = { ...fs,
    renameSync: (from, to) => {
      if (failing.has(path.basename(to))) throw busy('EBUSY');
      return fs.renameSync(from, to);
    },
    openSync: (target, ...rest) => {
      if (target === unreadable) throw busy('EBUSY');
      return fs.openSync(target, ...rest);
    },
  };
  const { forget, save, store, warnings } = open(dir, { fsImpl });
  forget('orion-api');
  save(T0 + 30 * SEC);
  assert.equal(read(file).sessions.length, 2, 'still the old file');
  // A day the forget did write is kept when a later write of it fails.
  store.end(store.session(ref('s-3', 'vega-ui')), T0 - 2 * DAY + 1 * SEC, 'done');
  failing.add('2026-07-19.json');
  save(T0 + 1 * MIN, true);
  assert.deepEqual([fs.existsSync(file), fs.existsSync(unreadable), fs.existsSync(path.join(dir, 'forgotten.json'))], [false, false, false]);
  assert.deepEqual(read(written).sessions.map((each) => each.project), ['vega-ui']);
  assert.ok(warnings.includes('the log\'s forget record could not be saved (EBUSY)'));
  // The next run, with the project back (its forgotten record lifted), finds none of its crumbs.
  assert.deepEqual(open(dir, { now: T0 + 2 * MIN }).store.list().map((trail) => trail.project), ['vega-ui']);
  assert.equal(store.list().length, 2);
});

test('trail disk: a newest day over 40,000 crumbs on its own keeps the older days\' files', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const old = dayOfTs(T0 - 3 * DAY);
  const spansOnly = dayOfTs(T0 - DAY);
  fs.writeFileSync(path.join(dir, `${old}.json`), dayFile(old, [sessionOf([end(T0 - 3 * DAY)])]));
  fs.writeFileSync(path.join(dir, `${spansOnly}.json`), dayFile(spansOnly, [], [[T0 - DAY, T0 - DAY + 1 * MIN]]));
  const { store, save } = open(dir, { limits: { total: 5, slack: 0 } });
  for (let i = 0; i < 6; i++) store.end(store.session(ref(`s-${i % 2}`)), T0 + i * SEC, 'done');
  save(T0 + 30 * SEC);
  assert.deepEqual(listed(dir), [`${spansOnly}.json`, `${TODAY}.json`]);
  assert.deepEqual(read(path.join(dir, `${TODAY}.json`)).sessions.flatMap((each) => each.crumbs.map((crumb) => crumb.ts - T0))
    .sort((a, b) => a - b), [1, 2, 3, 4, 5].map((n) => n * SEC));
});

test('trail disk: a day with only spans goes once it is older than the 180 days the log keeps', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const kept = dayOfTs(T0 - 179 * DAY);
  const gone = dayOfTs(T0 - 180 * DAY);
  for (const day of [kept, gone]) fs.writeFileSync(path.join(dir, `${day}.json`), dayFile(day, [], [[at(day, 8), at(day, 9)]]));
  open(dir).save(T0 + 30 * SEC);
  assert.deepEqual(listed(dir), [`${kept}.json`]);
});

test('trail disk: the load reads every day, then keeps the newest days with crumbs; the oldest day goes whole, file and copies; the clock drops nothing', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const days = ['2024-05-01', '2026-07-18', '2026-07-19', '2026-07-20'];
  for (const day of days) fs.writeFileSync(path.join(dir, `${day}.json`), dayFile(day, [sessionOf([end(at(day, 9))])], [[at(day, 8), at(day, 9)]]));
  fs.writeFileSync(path.join(dir, '2024-04-30.json'), dayFile('2024-04-30', [], [[at('2024-04-30', 8), at('2024-04-30', 9)]]));
  fs.writeFileSync(path.join(dir, '2024-05-01.json.unreadable'), '{');
  const newer = dayFile('2024-04-29', [], [], { version: VERSION + 1 });
  fs.writeFileSync(path.join(dir, '2024-04-29.json'), newer);
  // Two years old and kept: the log holds no more days than it keeps.
  const all = open(dir, { limits: { days: 4 } });
  assert.deepEqual([all.store.size, all.warnings], [4, []]);
  // One day fewer kept: the oldest goes at once, its file and its set-aside copy, and every older day file.
  const fewer = open(dir, { limits: { days: 3 } });
  assert.equal(fewer.store.size, 3);
  fewer.save(T0 + 30 * SEC);
  assert.deepEqual(listed(dir), ['2026-07-18.json', '2026-07-19.json', '2026-07-20.json', `${TODAY}.json`]);
  // A day with crumbs more in the run: the oldest goes at the next save.
  fewer.store.end(fewer.store.session(ref()), T0 + 40 * SEC, 'done');
  fewer.save(T0 + 1 * MIN);
  assert.deepEqual(listed(dir), ['2026-07-19.json', '2026-07-20.json', `${TODAY}.json`]);
  // The crumb limit takes the oldest day whole too; the session cap counts what it drops.
  const crowded = open(dir, { limits: { total: 2 } });
  assert.deepEqual(crowded.store.list().map((trail) => [trail.crumbs.map((crumb) => crumb.ts), trail.dropped]),
    [[[at('2026-07-20', 9), T0 + 40 * SEC], 0]]);
  const capped = open(dir, { limits: { perSession: 1, slack: 0 } });
  assert.deepEqual(capped.store.list().map((trail) => [trail.crumbs.map((crumb) => crumb.ts), trail.dropped]),
    [[[T0 + 40 * SEC], 2]]);
});

test('trail disk: with the log\'s own limits, 180 days of files load; the 181st, oldest, goes at the first save', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const days = Array.from({ length: 181 }, (_, i) => dayOfTs(T0 - (i + 1) * DAY));
  for (const day of days) fs.writeFileSync(path.join(dir, `${day}.json`), dayFile(day, [sessionOf([end(at(day, 9))])]));
  const { store, save } = open(dir);
  assert.deepEqual([store.size, store.list()[0].crumbs[0].ts], [180, at(days[179], 9)]);
  save(T0 + 30 * SEC);
  const left = listed(dir);
  assert.deepEqual([left.length, left[0], left.includes(`${days[180]}.json`)], [180, `${days[179]}.json`, false]);
});

test('trail disk: the load stops at the days the log keeps, and at its byte budget leaves older files as they are', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const days = ['2026-07-16', '2026-07-17', '2026-07-18', '2026-07-19', '2026-07-20'];
  for (const day of days) fs.writeFileSync(path.join(dir, `${day}.json`), dayFile(day, [sessionOf([end(at(day, 9))])]));
  fs.writeFileSync(path.join(dir, `${TODAY}.json`), dayFile(TODAY, [], [[T0 - 2 * MIN, T0 - 1 * MIN]]));
  const reads = [];
  const counted = { ...fs, openSync: (target, ...rest) => {
    if (path.basename(target) !== LOCK_FILE) reads.push(path.basename(target));
    return fs.openSync(target, ...rest);
  } };
  const kept = open(dir, { limits: { days: 2 }, fsImpl: counted });
  assert.deepEqual(reads, [`${TODAY}.json`, '2026-07-20.json', '2026-07-19.json']);
  kept.save(T0 + 30 * SEC);
  assert.deepEqual(listed(dir), ['2026-07-19.json', '2026-07-20.json', `${TODAY}.json`]);

  const other = tempDir(t, 'au-trail-');
  for (const day of days) fs.writeFileSync(path.join(other, `${day}.json`), dayFile(day, [sessionOf([end(at(day, 9))])]));
  const size = fs.statSync(path.join(other, '2026-07-20.json')).size;
  const budget = open(other, { loadBytes: size + 1 });
  assert.deepEqual(budget.store.list()[0].crumbs.map((crumb) => crumb.ts), [at('2026-07-19', 9), at('2026-07-20', 9)]);
  const before = fs.readFileSync(path.join(other, '2026-07-18.json'), 'utf8');
  budget.store.end(budget.store.session(ref('s-2')), at('2026-07-18', 10), 'done');
  budget.save(T0 + 30 * SEC, true);
  assert.equal(fs.readFileSync(path.join(other, '2026-07-18.json'), 'utf8'), before);
  assert.deepEqual(listed(other).length, 6, 'nothing older is deleted');
  assert.deepEqual(budget.warnings, ['the log read its newest 16 MB of day files; older ones are left as they are']);
});

test('trail disk: a day past 4 MB drops its oldest crumbs until it fits, and is saved', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const { store, save, warnings } = open(dir, { limits: { perSession: 100_000, total: 100_000 } });
  const long = (i) => `src/${String(i).padStart(6, '0')}${'x'.repeat(490)}`;
  for (let s = 0; s < 4; s++) {
    const trail = store.session(ref(`s-${s}`));
    for (let i = 0; i < 1800; i++) store.build(trail, { ts: T0 - 11 * 60 * MIN + (i * 4 + s) * 100, file: long(i), bucket: 'src', key: 'src', isNew: false });
  }
  save(T0 + 30 * SEC);
  const file = path.join(dir, `${TODAY}.json`);
  const saved = read(file);
  const times = saved.sessions.flatMap((each) => each.crumbs.map((crumb) => crumb.ts)).sort((a, b) => a - b);
  assert.ok(fs.statSync(file).size <= MAX_FILE_BYTES);
  assert.deepEqual([times.length < 7200, times.at(-1) - T0, times.length], [true, -11 * 60 * MIN + 7199 * 100, store.size]);
  assert.equal(store.list().reduce((sum, trail) => sum + trail.dropped, 0), 7200 - times.length);
  assert.deepEqual(warnings, ['a day past 4 MB dropped its oldest crumbs to fit']);
});
