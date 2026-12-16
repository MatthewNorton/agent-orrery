'use strict';

// src/main/trail/watched.js: when the app watched, as the day files keep it, and as the lock keeps
// it for a run that was killed (src/main/trail/lock.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./support/main-wiring');
const { createWatched } = require('../src/main/trail/watched');
const { SEC, MIN, DAY, T0, TODAY, ref, read, at, spansOf, open, listed, dayOfTs } = require('./support/trail');

test('trail watched: saves with no crumb changed write no day file; the next run ends a killed run\'s span where its lock last moved on', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const writes = [];
  const fsImpl = { ...fs, renameSync: (from, to) => {
    writes.push(path.basename(to));
    return fs.renameSync(from, to);
  } };
  const first = open(dir, { fsImpl });
  first.store.end(first.store.session(ref()), T0 + 1 * SEC, 'done');
  first.save(T0 + 30 * SEC);
  const file = path.join(dir, `${TODAY}.json`);
  assert.deepEqual([writes, spansOf(file)], [[`${TODAY}.json`], JSON.stringify([[T0, T0 + 30 * SEC]])]);
  // Ten minutes of saves with nothing new, then the app is killed.
  first.tick(T0 + 10 * MIN + 30 * SEC);
  assert.deepEqual([writes, listed(dir)], [[`${TODAY}.json`], [`${TODAY}.json`]]);
  // The lock moved on every 5 minutes: the span ends at its last move, within 5 minutes of the last save.
  const next = open(dir, { now: T0 + 20 * MIN });
  next.save(T0 + 20 * MIN + 30 * SEC);
  assert.equal(spansOf(file), JSON.stringify([[T0, T0 + 10 * MIN + 30 * SEC], [T0 + 20 * MIN, T0 + 20 * MIN + 30 * SEC]]));
});

test('trail watched: a run killed across midnight leaves a span on each day; a wait it left open ends where the run ended', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const start = at(TODAY, 23, 58);
  const first = open(dir, { now: start });
  first.store.openWait(first.store.session(ref()), start + 1 * MIN, 'permission');
  // Saved every 30 s past midnight; then the app is killed: the next day has no file of its own yet.
  first.tick(start + 8 * MIN);
  const midnight = at('2026-07-22', 0);
  assert.deepEqual([spansOf(path.join(dir, `${TODAY}.json`)), listed(dir)], [JSON.stringify([[start, start + 30 * SEC]]), [`${TODAY}.json`]]);
  const next = open(dir, { now: start + 30 * MIN });
  assert.equal(next.store.list()[0].crumbs[0].until - start, 5 * MIN + 30 * SEC);
  // Written back with its end on the next day, the wait reads back as it was.
  next.store.end(next.store.session(ref()), start + 1 * MIN + 1, 'done');
  next.save(start + 31 * MIN);
  assert.deepEqual([spansOf(path.join(dir, `${TODAY}.json`)), spansOf(path.join(dir, '2026-07-22.json'))],
    [JSON.stringify([[start, midnight - 1]]), JSON.stringify([[midnight, start + 5 * MIN + 30 * SEC], [start + 30 * MIN, start + 31 * MIN]])]);
  assert.equal(read(path.join(dir, `${TODAY}.json`)).sessions[0].crumbs[0].until - start, 5 * MIN + 30 * SEC);
  assert.deepEqual(open(dir, { now: start + 32 * MIN }).store.list()[0].crumbs.map((crumb) => [crumb.kind, crumb.ts - start, 'until' in crumb ? crumb.until - start : null]),
    [['wait', 1 * MIN, 5 * MIN + 30 * SEC], ['end', 1 * MIN + 1, null]]);
});

test('trail watched: many waits left open under a long run of whole-day spans are closed without walking the days again for each', (t) => {
  const watched = createWatched();
  const first = Date.UTC(2015, 0, 1);
  const days = 200;
  for (let n = 0; n < days; n++) watched.add(dayOfTs(first + n * DAY), [[first + n * DAY, first + (n + 1) * DAY - 1]]);
  // The work is counted, not timed: every look into a Map while the waits are closed.
  const lookups = t.mock.method(Map.prototype, 'get');
  const ends = new Set();
  for (let n = 0; n < 200; n++) ends.add(watched.closeAt(first + n * SEC));
  const looked = lookups.mock.callCount();
  lookups.mock.restore();
  // Every wait ends where the last day does. Walking 200 days for each of 200 waits is 80,000 lookups; once, about a thousand.
  assert.deepEqual([...ends], [first + days * DAY - 1]);
  assert.ok(looked < 5000, `${looked} lookups: the days were walked for every wait`);
  // A span added later is followed too.
  watched.add(dayOfTs(first + days * DAY), [[first + days * DAY, first + days * DAY + MIN]]);
  assert.equal(watched.closeAt(first), first + days * DAY + MIN);
});

test('trail watched: a save long after the last starts a new span; no span covers the computer asleep', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const first = open(dir);
  first.store.openWait(first.store.session(ref()), T0 + 1 * MIN, 'permission');
  first.tick(T0 + 2 * MIN);
  // Asleep for three days; it wakes, saves once, and is killed: the span that ended is written, the new one is in the lock.
  first.save(T0 + 3 * DAY + 10 * SEC);
  assert.deepEqual(listed(dir), [`${TODAY}.json`]);
  assert.equal(spansOf(path.join(dir, `${TODAY}.json`)), JSON.stringify([[T0, T0 + 2 * MIN]]));
  const next = open(dir, { now: T0 + 3 * DAY + 1 * MIN });
  assert.equal(next.store.list()[0].crumbs[0].until - T0, 2 * MIN, 'the wait left open ends where the app last watched it');

  // Quitting right after waking does not stretch the old span either.
  next.tick(T0 + 3 * DAY + 2 * MIN);
  next.save(T0 + 4 * DAY, true);
  assert.equal(spansOf(path.join(dir, `${TODAY}.json`)), JSON.stringify([[T0, T0 + 2 * MIN]]));
  assert.equal(spansOf(path.join(dir, '2026-07-24.json')),
    JSON.stringify([[T0 + 3 * DAY + 10 * SEC, T0 + 3 * DAY + 10 * SEC], [T0 + 3 * DAY + 1 * MIN, T0 + 3 * DAY + 2 * MIN]]));
  assert.equal(spansOf(path.join(dir, '2026-07-25.json')), JSON.stringify([[T0 + 4 * DAY, T0 + 4 * DAY]]));
});

test('trail watched: a clock set back across midnight ends the span there; each day keeps its own spans and crumbs', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const start = at('2026-07-22', 0, 1);
  const run = open(dir, { now: start });
  run.store.end(run.store.session(ref()), start + 10 * SEC, 'done');
  run.tick(start + 1 * MIN);
  // Set back to 23:58 the day before, and on from there.
  const back = at(TODAY, 23, 58);
  run.save(back);
  run.store.end(run.store.session(ref('s-2')), back + 10 * SEC, 'aborted');
  run.tick(back + 1 * MIN, true);
  const after = path.join(dir, '2026-07-22.json');
  const before = path.join(dir, `${TODAY}.json`);
  assert.deepEqual([spansOf(after), spansOf(before)],
    [JSON.stringify([[start, start + 1 * MIN]]), JSON.stringify([[back, back + 1 * MIN]])]);
  assert.deepEqual([read(after), read(before)].map((day) => day.sessions.map((each) => each.session)), [['s-1'], ['s-2']]);
  const next = open(dir, { now: start + 10 * MIN });
  assert.deepEqual(next.store.list().map((trail) => trail.crumbs.map((crumb) => crumb.ts)), [[start + 10 * SEC], [back + 10 * SEC]]);
});
