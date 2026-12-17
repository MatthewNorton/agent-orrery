'use strict';

// src/main/trail/store.js and crumbs.js: the ship's log in memory, its gate, order, merges and limits.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createTrailStore } = require('../src/main/trail/store');
const { readCrumb, dayOf } = require('../src/main/trail/crumbs');
const { SEC, MIN, DAY, T0, ref, brief, edit, dayOfTs } = require('./support/trail');

// A store at T0 that lists the days its changes touched.
function open(options = {}) {
  const days = new Set();
  const store = createTrailStore({ now: () => T0, onChange: (ts) => days.add(dayOfTs(ts)), ...options });
  return { store, days };
}

test('trail store: crumbs stay in time order; one as old as others goes after them, an older one before', () => {
  const { store } = open();
  const trail = store.session(ref());
  store.end(trail, T0 + 5 * SEC, 'done');
  store.drone(trail, T0 + 5 * SEC, 'launched', 'Claude-2');
  store.openWait(trail, T0 + 2 * SEC, 'permission');
  assert.deepEqual(trail.crumbs.map(brief), [['wait', 2 * SEC, 'permission'], ['end', 5 * SEC, 'done'], ['drone', 5 * SEC, 'launched']]);
  assert.equal(store.size, 3);
});

test('trail store: edits of one file merge while only work comes between; the first edit keeps the time', () => {
  const { store } = open();
  const trail = store.session(ref());
  store.build(trail, edit(T0, 'src/a.js'));
  store.work(trail, T0 + 1 * SEC, 'Exploring');
  store.build(trail, edit(T0 + 3 * SEC, 'src/a.js', true));
  // The clock can step back within a transcript: the merged crumb still ends at its newest edit.
  store.build(trail, edit(T0 + 2 * SEC, 'src/a.js'));
  const merged = trail.crumbs[0];
  assert.deepEqual([merged.ts - T0, merged.until - T0, merged.count, merged.isNew], [0, 3 * SEC, 3, true]);
  assert.deepEqual(trail.crumbs.map(brief), [['build', 0, 'src/a.js'], ['work', 1 * SEC, null]]);

  store.build(trail, edit(T0 + 4 * SEC, 'src/b.js'));
  store.build(trail, edit(T0 + 5 * SEC, 'src/a.js'));
  store.openWait(trail, T0 + 6 * SEC, 'question');
  store.build(trail, edit(T0 + 7 * SEC, 'src/a.js'));
  // An edit dated before the crumb it would join stands alone.
  store.build(trail, edit(T0 + 6500, 'src/a.js'));
  assert.deepEqual(trail.crumbs.slice(2).map(brief), [
    ['build', 4 * SEC, 'src/b.js'], ['build', 5 * SEC, 'src/a.js'], ['wait', 6 * SEC, 'question'],
    ['build', 6500, 'src/a.js'], ['build', 7 * SEC, 'src/a.js'],
  ]);
});

test('trail store: tool calls count per status in the newest crumb while it is work', () => {
  const { store } = open();
  const trail = store.session(ref());
  store.work(trail, T0, 'Exploring');
  store.work(trail, T0 + 1 * SEC, 'Exploring');
  store.work(trail, T0 + 2 * SEC, 'Gathering Resources');
  store.build(trail, edit(T0 + 3 * SEC, 'src/a.js'));
  store.work(trail, T0 + 4 * SEC, 'Exploring');
  assert.deepEqual(trail.crumbs.map((crumb) => [crumb.kind, JSON.stringify(crumb.counts ?? null), crumb.until - T0]), [
    ['work', '{"Exploring":2,"Gathering Resources":1}', 2 * SEC],
    ['build', 'null', 3 * SEC],
    ['work', '{"Exploring":1}', 4 * SEC],
  ]);
});

test('trail store: a ship seen again within 5 min is the same visit; after it warped out or a longer gap it resumed', () => {
  const { store } = open();
  const trail = store.session(ref());
  store.enter(trail, T0);
  store.build(trail, edit(T0 + 1 * SEC, 'src/a.js'));
  store.work(trail, T0 + 2 * SEC, 'Exploring');
  store.build(trail, edit(T0 + 3 * MIN, 'src/a.js'));
  // The merged edit ends at 3 min, so 7 min 59 s is still within 5 min of it.
  store.enter(trail, T0 + 7 * MIN + 59 * SEC);
  assert.deepEqual(trail.crumbs.map(brief), [['enter', 0, false], ['build', 1 * SEC, 'src/a.js'], ['work', 2 * SEC, null]]);

  store.end(trail, T0 + 8 * MIN, 'quiet');
  store.enter(trail, T0 + 9 * MIN);
  store.build(trail, edit(T0 + 10 * MIN, 'src/b.js'));
  store.enter(trail, T0 + 16 * MIN);
  assert.deepEqual(trail.crumbs.filter((crumb) => crumb.kind === 'enter').map((crumb) => [crumb.ts - T0, crumb.resumed]),
    [[0, false], [9 * MIN, true], [16 * MIN, true]]);

  // A crumb after the quiet end (a drone heard from later) does not hide that the ship left.
  store.end(trail, T0 + 17 * MIN, 'quiet');
  store.drone(trail, T0 + 18 * MIN, 'timed-out', 'Claude-2');
  store.enter(trail, T0 + 19 * MIN);
  assert.deepEqual(trail.crumbs.slice(-3).map(brief), [['end', 17 * MIN, 'quiet'], ['drone', 18 * MIN, 'timed-out'], ['enter', 19 * MIN, true]]);
});

test('trail store: a wait ends no earlier than it began; a new wait ends the open one; only the newest wait is ended', () => {
  const { store } = open();
  const trail = store.session(ref());
  store.openWait(trail, T0 + 10 * SEC, 'permission');
  store.openWait(trail, T0 + 20 * SEC, 'question');
  store.closeWait(trail, T0 + 5 * SEC);
  store.closeWait(trail, T0 + 30 * SEC);
  assert.deepEqual(trail.crumbs.map((crumb) => [crumb.reason, crumb.until - T0]),
    [['permission', 20 * SEC], ['question', 20 * SEC]]);

  // A wait left open behind a closed one stays as it is.
  const other = store.session(ref('s-2'));
  store.openWait(other, T0, 'stalled');
  other.crumbs.push({ ts: T0 + 1 * SEC, kind: 'wait', reason: 'permission', until: T0 + 2 * SEC });
  store.closeWait(other, T0 + 9 * SEC);
  assert.deepEqual(other.crumbs.map((crumb) => crumb.until), [null, T0 + 2 * SEC]);
});

test('trail store: the gate keeps whole times from 2000 to a day ahead, and fields its reader accepts', () => {
  const { store } = open();
  const trail = store.session(ref());
  const tenThousand = Date.parse('+010000-01-01T00:00:00.000Z');
  for (const ts of [1e300, Date.UTC(2999, 0, 1), tenThousand, T0 + DAY + 1, Date.UTC(1999, 11, 31), NaN, Infinity]) {
    store.end(trail, ts, 'done');
  }
  store.end(trail, T0 + 1234.6, 'done');
  store.end(trail, T0 + DAY, 'quiet');
  store.end(trail, T0, 'exploded');
  store.work(trail, T0, 'Bash');
  store.openWait(trail, T0, 'done');
  store.drone(trail, T0, 'launched', 'x'.repeat(65));
  store.build(trail, edit(T0, 'src/a\u0007.js'));
  store.build(trail, edit(T0, `src/${'a'.repeat(508)}`));
  store.build(trail, edit(T0, `src/${'a'.repeat(509)}`));
  assert.deepEqual(trail.crumbs.map((crumb) => [crumb.kind, crumb.ts - T0, Number.isSafeInteger(crumb.ts)]),
    [['build', 0, true], ['end', 1235, true], ['end', DAY, true]]);
  assert.equal(trail.crumbs[0].file.length, 512);

  // A merged edit or a closed wait takes a whole, bounded time too.
  const more = store.session(ref('s-2'));
  store.build(more, edit(T0, 'src/a.js'));
  store.build(more, edit(T0 + 1e300, 'src/a.js'));
  store.build(more, edit(T0 + 99.7, 'src/a.js'));
  store.openWait(more, T0 + 2 * SEC, 'permission');
  store.closeWait(more, 1e300);
  assert.deepEqual([more.crumbs[0].count, more.crumbs[0].until - T0, more.crumbs[1].until - T0], [2, 100, 2 * SEC]);

  // A day is always YYYY-MM-DD: past the year 9999 a time has none.
  const yearMinusOne = Date.parse('-000001-01-01T00:00:00.000Z');
  assert.deepEqual([dayOf(T0), dayOf(tenThousand - 1), dayOf(tenThousand), dayOf(yearMinusOne)], ['2026-07-21', '9999-12-31', null, null]);

  // Only a safe integer is a time, whatever bounds a caller gives.
  assert.equal(readCrumb({ ts: 2 ** 60, kind: 'end', outcome: 'done' }, 0, Infinity, Infinity), null);
  assert.equal(readCrumb({ ts: 2 ** 40, kind: 'end', outcome: 'done' }, 0, Infinity, Infinity).ts, 2 ** 40);

  assert.equal(store.session({ ...ref(), provider: 'local' }), null);
  assert.equal(store.session({ ...ref(), session: 'a\nb' }), null);
  store.describe(trail, { model: 'gpt\u0000-5', alias: 'y'.repeat(65), kind: 'mothership' });
  assert.deepEqual([trail.model, trail.alias, trail.kind], ['gpt-5', '', 'main']);
});

test('trail store: past 2,000 crumbs a session drops its oldest down to 1,900, on retain only', () => {
  const { store, days } = open({ limits: { perSession: 5, slack: 2 } });
  const trail = store.session(ref());
  for (let i = 0; i < 6; i++) store.end(trail, T0 - (6 - i) * DAY, 'done');
  assert.equal(trail.crumbs.length, 6, 'nothing is dropped on insert');
  days.clear();
  store.retain();
  assert.deepEqual([trail.crumbs.map((crumb) => (crumb.ts - T0) / DAY), trail.dropped, store.size], [[-3, -2, -1], 3, 3]);
  assert.deepEqual([...days].sort(), ['2026-07-15', '2026-07-16', '2026-07-17']);
  days.clear();
  store.end(trail, T0, 'done');
  store.retain();
  assert.deepEqual([trail.crumbs.length, [...days]], [4, [dayOfTs(T0)]], 'under the cap again, no old day changes');
});

test('trail store: exactly 2,000 crumbs in a session stay; one more drops its oldest 101', () => {
  const { store } = open();
  const trail = store.session(ref());
  for (let i = 0; i < 2000; i++) store.end(trail, T0 + i, 'done');
  store.retain();
  assert.deepEqual([trail.crumbs.length, trail.dropped], [2000, 0]);
  store.end(trail, T0 + 2000, 'done');
  store.retain();
  assert.deepEqual([trail.crumbs.length, trail.dropped, trail.crumbs[0].ts - T0], [1900, 101, 101]);
});

test('trail store: past 180 days with crumbs or 40,000 crumbs, the oldest day goes whole; the clock never drops one', () => {
  const { store, days } = open({ limits: { days: 3, total: 5 } });
  const a = store.session(ref('a'));
  const b = store.session(ref('b'));
  // Two years old, and kept: the log holds fewer days than its limit.
  store.end(a, T0 - 800 * DAY, 'done');
  store.end(b, T0 - 800 * DAY + 1 * SEC, 'done');
  // The first moment of the oldest day that stays.
  store.end(a, Date.UTC(2026, 6, 19), 'done');
  store.end(b, T0 - 1 * DAY, 'done');
  store.retain();
  assert.equal(store.size, 4);
  store.end(a, T0, 'done');
  days.clear();
  assert.equal(store.retain(), dayOfTs(T0 - 800 * DAY), 'it names the newest day it dropped');
  assert.deepEqual(store.list().map((trail) => [trail.session, trail.crumbs.map((crumb) => Math.round((crumb.ts - T0) / DAY)), trail.dropped]),
    [['a', [-2, 0], 0], ['b', [-1], 0]]);
  assert.deepEqual([...days], [dayOfTs(T0 - 800 * DAY)]);
  // At its day limit, the log takes no crumb older than its oldest day.
  store.end(a, T0 - 3 * DAY, 'done');
  assert.equal(store.size, 3);
  store.end(b, T0 + 1 * SEC, 'done');
  store.end(b, T0 + 2 * SEC, 'done');
  store.end(b, T0 + 3 * SEC, 'done');
  assert.deepEqual([store.retain(), store.size, store.retain()], ['2026-07-19', 5, null]);
});

test('trail store: exactly 180 days with crumbs stay; a crumb on a 181st day drops the oldest day', () => {
  const { store } = open();
  const trail = store.session(ref());
  for (let i = 179; i >= 0; i--) store.end(trail, T0 - i * DAY, 'done');
  assert.deepEqual([store.retain(), store.size], [null, 180]);
  store.end(trail, T0 + DAY, 'done');
  assert.deepEqual([store.retain(), store.size], [dayOfTs(T0 - 179 * DAY), 180]);
  assert.equal(trail.crumbs[0].ts, T0 - 178 * DAY);
});

test('trail store: exactly 40,000 crumbs stay; one more drops the oldest day whole', () => {
  const { store } = open();
  const trails = Array.from({ length: 40 }, (_, i) => store.session(ref(`s-${i}`)));
  for (const trail of trails) {
    store.end(trail, T0 - DAY, 'done');
    for (let i = 1; i < 1000; i++) store.end(trail, T0 + i, 'done');
  }
  assert.deepEqual([store.retain(), store.size], [null, 40_000]);
  store.end(trails[0], T0 + 5 * SEC, 'quiet');
  assert.deepEqual([store.retain(), store.size], [dayOfTs(T0 - DAY), 40_001 - 40]);
  assert.deepEqual(trails.map((trail) => trail.dropped), Array(40).fill(0), 'retention is no per-session drop');
});

test('trail store: a newest day over 40,000 crumbs on its own is never dropped whole: it loses its oldest, down to 39,900', () => {
  const { store } = open();
  store.end(store.session(ref('old')), T0 - 3 * DAY, 'done');
  // 21 sessions of 1,950 crumbs today, each under the per-session cap.
  const trails = Array.from({ length: 21 }, (_, i) => store.session(ref(`s-${i}`)));
  for (let n = 0; n < 1950; n++) for (const [i, trail] of trails.entries()) store.end(trail, T0 + n * 21 + i, 'done');
  assert.equal(store.size, 40_951);
  assert.deepEqual([store.retain(), store.size], [dayOfTs(T0 - 3 * DAY), 39_900]);
  const oldest = Math.min(...trails.map((trail) => trail.crumbs[0].ts));
  assert.deepEqual([oldest - T0, trails.reduce((sum, trail) => sum + trail.dropped, 0)], [1050, 1050]);
  // 100 more crumbs fit before the next trim.
  for (let i = 0; i < 100; i++) store.end(trails[i % 21], T0 + 50_000 + i, 'done');
  assert.deepEqual([store.retain(), store.size], [null, 40_000]);
});

test('trail store: of the crumbs at the newest day\'s cut, only as many go as are over', () => {
  const { store } = open({ limits: { total: 3, slack: 0 } });
  const a = store.session(ref('a'));
  const b = store.session(ref('b'));
  // A move writes three crumbs at one time; here four crumbs, two of them at T0.
  store.end(a, T0, 'quiet');
  store.end(b, T0, 'done');
  store.end(a, T0 + 1, 'done');
  store.end(b, T0 + 2, 'done');
  store.retain();
  assert.deepEqual([store.size, a.dropped + b.dropped], [3, 1]);
  assert.deepEqual(store.list().flatMap((trail) => trail.crumbs.map((crumb) => crumb.ts - T0)).sort(), [0, 1, 2]);
});

test('trail store: a build keeps only a project-relative file: no root, drive, share or .. name', () => {
  const { store } = open();
  const trail = store.session(ref());
  for (const file of ['/home/alice/a.js', '\\work\\a.js', 'C:\\Users\\alice\\a.js', 'c:a.js', '\\\\host\\share\\a.js',
    '//host/share/a.js', '../a.js', 'src/../../a.js', 'src\\..\\a.js']) {
    store.build(trail, edit(T0, file));
  }
  store.build(trail, edit(T0 + 1 * SEC, 'src/..a.js'));
  store.build(trail, edit(T0 + 2 * SEC, path.join('src', 'b.js')));
  assert.deepEqual(trail.crumbs.map((crumb) => crumb.file), ['src/..a.js', path.join('src', 'b.js')]);
});

test('trail store: forgetting a project drops its sessions only, a change to each day they had', () => {
  const { store, days } = open();
  const kept = store.session(ref('kept', 'vega-ui'));
  store.end(kept, T0, 'done');
  for (const session of ['a', 'b']) store.end(store.session(ref(session)), T0 - DAY, 'done');
  days.clear();
  store.forgetProject('orion-api');
  assert.deepEqual([store.list().map((trail) => trail.session), store.size, [...days]], [['kept'], 1, ['2026-07-20']]);
});

test('trail store: a session joins the log with its first crumb, so one asked for and left empty breaks nothing', () => {
  const { store } = open({ limits: { total: 1 } });
  const gone = store.session(ref('gone'));
  store.end(gone, T0 - DAY, 'done');
  store.end(store.session(ref('kept')), T0, 'done');
  store.retain();
  const again = store.session(ref('gone'));
  store.describe(again, { model: 'gpt-5-codex', alias: 'Claude-1' });
  store.closeWait(again, T0 + 3 * SEC);
  store.retain();
  assert.deepEqual(store.list().map((trail) => [trail.session, trail.crumbs.length]), [['kept', 1]]);
});

test('trail store: the days its changes touch are those of the crumbs added, changed or dropped', () => {
  const { store, days } = open();
  const trail = store.session(ref());
  store.describe(trail, { alias: 'Claude-1' });
  assert.deepEqual([...days], [], 'a header with no crumb is no change');
  store.build(trail, edit(T0 - DAY, 'src/a.js'));
  store.work(trail, T0, 'Exploring');
  days.clear();
  store.build(trail, edit(T0 + 1 * SEC, 'src/a.js'));
  assert.deepEqual([...days], ['2026-07-20'], 'a merged edit changes the first edit\'s day');
  days.clear();
  store.describe(trail, { model: 'claude-sonnet-4-5' });
  assert.deepEqual([...days], ['2026-07-21'], 'a new header changes the newest crumb\'s day');
});

test('trail store: a title is kept only while the log records words, only as one plain line, and only on a session with a crumb', () => {
  let words = true;
  const changed = [];
  const store = createTrailStore({ now: () => T0, keepsTitles: () => words, onChange: (ts, session) => changed.push(session.session) });
  const trail = store.session(ref());
  store.describe(trail, { title: 'Before any crumb' });
  assert.equal(Object.hasOwn(trail, 'title'), false, 'one the log does not hold yet');
  store.enter(trail, T0);
  words = false;
  store.describe(trail, { title: 'Signals only' });
  assert.equal(Object.hasOwn(trail, 'title'), false, 'level 1');
  words = true;
  changed.length = 0;
  for (const bad of [42, null, '', ' a', 'a ', 'a\nb', 'a\u0000b', 'a\u202eb', 'a  b', 'x'.repeat(121), 'é'.repeat(241), ['a']]) {
    store.describe(trail, { title: bad });
  }
  assert.deepEqual([Object.hasOwn(trail, 'title'), changed], [false, []]);
  store.describe(trail, { title: 'Add a CSV export' });
  store.describe(trail, { title: 'Add a CSV export' });
  assert.deepEqual([trail.title, changed], ['Add a CSV export', ['s-1']], 'one change');
  // As the adapter cuts a long one: 119 characters and an ellipsis, one of them a surrogate pair.
  const cut = `\u{1F680}${'x'.repeat(117)}…`;
  store.describe(trail, { title: cut });
  assert.equal(trail.title, cut);
  // A ref never brings a title in.
  assert.equal(Object.hasOwn(store.session({ ...ref('s-2'), title: 'Sneaked in' }), 'title'), false);
  assert.deepEqual(store.clearTitles().map((session) => session.session), ['s-1']);
  assert.deepEqual([Object.hasOwn(trail, 'title'), store.clearTitles()], [false, []]);
});

test('trail store: a session read back keeps its title only while the log records words, and says when its file must lose one', () => {
  let words = true;
  const store = createTrailStore({ now: () => T0, keepsTitles: () => words });
  const saved = (title, ts, session = 's-1') => ({
    provider: 'claude', project: 'orion-api', session, kind: 'main', parent: null, model: null, alias: 'Claude-1', dropped: 0,
    crumbs: [{ ts, kind: 'enter', resumed: false }], ...(title ? { title } : {}),
  });
  assert.equal(store.restore(saved('Newest', T0)), false);
  assert.equal(store.restore(saved('Older', T0 - SEC)), true, 'its file holds a title the session no longer has');
  assert.equal(store.restore(saved('Newest', T0 - 2 * SEC)), false);
  assert.equal(store.session(ref()).title, 'Newest', 'the newer header wins');
  store.restore(saved(null, T0 + SEC, 's-2'));
  store.restore(saved('Older', T0, 's-2'));
  assert.equal(store.session(ref('s-2')).title, 'Older', 'an older one fills a session that has none');
  words = false;
  assert.equal(store.restore(saved('Unkept', T0 + 2 * SEC, 's-3')), true);
  assert.equal(store.restore({ ...saved('Unkept', T0, 's-4'), crumbs: [] }), true, 'with no crumb left, its file still holds it');
  assert.equal(store.restore(saved('Unkept', T0 + 3 * SEC)), true);
  assert.equal(store.restore(saved('Newest', T0 + 4 * SEC)), true, 'the one still held is no title to keep either');
  assert.equal(store.restore(saved(null, T0 + 3 * SEC, 's-5')), false);
  assert.deepEqual(store.list().map((session) => [session.session, session.title]),
    [['s-1', 'Newest'], ['s-2', 'Older'], ['s-3', undefined], ['s-5', undefined]], 'one kept before stays until cleared');
});

test('trail store: a newer day read after an older one replaces its title, and the older day is changed', () => {
  const { store, days } = open({ keepsTitles: () => true });
  const saved = (title, ts) => ({
    provider: 'claude', project: 'orion-api', session: 's-1', kind: 'main', parent: null, model: null, alias: 'Claude-1', dropped: 0,
    crumbs: [{ ts, kind: 'enter', resumed: false }], title,
  });
  assert.equal(store.restore(saved('Replaced', T0 - DAY)), false);
  assert.deepEqual([...days], [], 'reading a day back is no change');
  assert.equal(store.restore(saved('Newest', T0)), false);
  assert.deepEqual([store.session(ref()).title, [...days]], ['Newest', [dayOfTs(T0 - DAY)]]);
});

test('trail store: two days of one session read back, in either order: a day is written again exactly when its title is not the session\'s then', () => {
  const saved = (title, ts) => ({
    provider: 'claude', project: 'orion-api', session: 's-1', kind: 'main', parent: null, model: null, alias: 'Claude-1', dropped: 0,
    crumbs: [{ ts, kind: 'enter', resumed: false }], ...(title ? { title } : {}),
  });
  const TITLES = [undefined, 'Alpha', 'Beta'];
  for (const keeps of [true, false]) {
    for (const olderFirst of [true, false]) {
      for (const older of TITLES) {
        for (const newer of TITLES) {
          const { store, days } = open({ keepsTitles: () => keeps });
          const files = [{ title: older, ts: T0 - DAY }, { title: newer, ts: T0 }];
          const order = olderFirst ? files : [...files].reverse();
          const flagged = new Map(order.map((file) => [file, store.restore(saved(file.title, file.ts))]));
          const held = store.session(ref()).title;
          const form = JSON.stringify({ keeps, olderFirst, older, newer });
          assert.equal(held, keeps ? newer ?? older : undefined, form);
          for (const file of files) {
            assert.equal(flagged.get(file) || days.has(dayOfTs(file.ts)), file.title !== held, `${form}: the day of ${file.title}`);
          }
        }
      }
    }
  }
});
