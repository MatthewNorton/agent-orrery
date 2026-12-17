'use strict';

// src/main/trail/format.js: a day file as it is written and read back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FORMAT, VERSION, MAX_SPANS } = require('../src/main/trail/format');
const { MAX_FILE_BYTES, createTrailDisk } = require('../src/main/trail/disk');
const { readVersionedJson } = require('../src/main/trail/versioned');
const { createTrailStore } = require('../src/main/trail/store');
const { tempDir } = require('./support/main-wiring');
const { SEC, DAY, T0, TODAY, ref, sessionOf, brief, read, at, end, dayFile, open } = require('./support/trail');

test('trail format: a day file is read only as the day its name gives, of this version or older; a later one whatever its shape', (t) => {
  const { readDay } = require('../src/main/trail/format');
  const file = path.join(tempDir(t, 'au-trail-'), 'day.json');
  const day = '2026-07-20';
  const from = at(day, 0);
  const ok = { format: FORMAT, version: VERSION, day, watched: [], sessions: [] };
  const state = (value) => {
    fs.writeFileSync(file, JSON.stringify(value));
    const read = readVersionedJson(file, FORMAT, VERSION);
    return read.state === 'ok' ? readDay(read.value, day, T0 + DAY).state : read.state;
  };
  // A later version may name its day, or anything else, as it likes.
  const later = { format: FORMAT, version: VERSION + 1, days: ['2026-07-19', '2026-07-20'], sessions: {} };
  assert.deepEqual([null, [], { ...ok, format: 'other' }, { ...ok, day: '2026-07-19' }, { ...ok, version: 0 }, { ...ok, version: 1.5 },
    { ...ok, version: VERSION + 1 }, later, ok].map(state),
  ['unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'newer', 'newer', 'ok']);
  const spans = [[from + 5, from + 9], [from + 9, from + 5], [from + 1], [from + 1, from + 2, from + 3], [from - 1, from + 1], [from + 1, from + DAY]];
  assert.equal(JSON.stringify(readDay({ ...ok, watched: spans }, day, T0 + DAY).watched), JSON.stringify([[from + 5, from + 9]]));
  const many = Array.from({ length: MAX_SPANS + 1 }, (_, i) => [from + i, from + i]);
  assert.equal(readDay({ ...ok, watched: many }, day, T0 + DAY).watched[0][0], from + 1, 'the newest spans');
  // Tomorrow's file holds nothing after the latest time the run reads.
  const tomorrow = { ...ok, day: '2026-07-22', sessions: [sessionOf([end(at('2026-07-22', 1)), end(at('2026-07-22', 23))])] };
  assert.deepEqual(readDay(tomorrow, '2026-07-22', at('2026-07-22', 12)).sessions[0].crumbs.map((crumb) => crumb.ts), [at('2026-07-22', 1)]);
});

test('trail format: a day file that lists its crumbs newest first loads at the cost of one sort', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const crumbs = Array.from({ length: 80_000 }, (_, i) => end(T0 - i - 1));
  crumbs.push(end(T0 - 1));
  fs.writeFileSync(path.join(dir, `${TODAY}.json`), dayFile(TODAY, [sessionOf(crumbs)]));
  const started = process.hrtime.bigint();
  const { store } = open(dir, { limits: { total: 1e6, perSession: 1e6 } });
  // An insert each walks the whole trail for every crumb: seconds here, where one sort takes milliseconds.
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1000);
  const times = store.list()[0].crumbs.map((crumb) => crumb.ts);
  assert.deepEqual([times.length, times[0], times.at(-1), times.every((ts, i) => i === 0 || times[i - 1] <= ts)],
    [80_001, T0 - 80_000, T0 - 1, true]);
});

test('trail format: a day file that lists one session 30,000 times is read as one session, restored once', (t) => {
  const dir = tempDir(t, 'au-trail-');
  // As short as an entry gets, so 30,000 of them fit in one day file.
  const entries = Array.from({ length: 30_000 }, (_, i) => ({
    provider: 'codex', project: 'p', session: 's', kind: 'main', parent: null, crumbs: [end(T0 - DAY + i)], ...(i === 7 ? { dropped: 4 } : {}),
  }));
  const text = dayFile('2026-07-20', entries);
  assert.ok(Buffer.byteLength(text) > 0.99 * MAX_FILE_BYTES && Buffer.byteLength(text) < MAX_FILE_BYTES);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), text);
  const disk = createTrailDisk(dir, { forgotten: () => ({}), log: () => {} });
  const store = createTrailStore({ onChange: disk.touch, now: () => T0, limits: { total: 1e6, perSession: 1e6 } });
  const restore = t.mock.method(store, 'restore');
  disk.load(store, T0);
  assert.equal(restore.mock.callCount(), 1);
  assert.deepEqual(store.list().map((trail) => [trail.session, trail.crumbs.length, trail.dropped]), [['s', 30_000, 4]]);
});

test('trail format: a day of 10,000 spans loads 50,000 waits a run left open in well under a second', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const from = at('2026-07-20', 0);
  const spans = Array.from({ length: MAX_SPANS }, (_, i) => [from + i * 2, from + i * 2 + 1]);
  const waits = Array.from({ length: 50_000 }, (_, i) => ({ ts: from + 2 * MAX_SPANS + i, kind: 'wait', reason: 'question', until: null }));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [sessionOf(waits)], spans));
  const started = process.hrtime.bigint();
  const { store } = open(dir, { limits: { total: 1e6, perSession: 1e6 } });
  // Every span looked at for every wait: seconds here, where a search over the spans takes milliseconds.
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1000);
  assert.deepEqual(store.list()[0].crumbs.slice(0, 2).map((crumb) => crumb.until - from), [2 * MAX_SPANS, 2 * MAX_SPANS + 1]);
});

test('trail format: a session over several days is one trail; the newer day names it, the cap\'s count is the largest', (t) => {
  const dir = tempDir(t, 'au-trail-');
  fs.writeFileSync(path.join(dir, '2026-07-19.json'), dayFile('2026-07-19', [
    { ...sessionOf([end(T0 - 2 * DAY)]), model: 'claude-opus-4-1', alias: 'Claude-4', dropped: 3 },
  ]));
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), dayFile('2026-07-20', [
    { ...sessionOf([end(T0 - DAY)]), model: 'claude-sonnet-4-5', alias: 'Claude-2', dropped: 7 },
  ]));
  const { store } = open(dir);
  assert.deepEqual(store.list().map((trail) => [trail.model, trail.alias, trail.dropped, trail.crumbs.map(brief)]),
    [['claude-sonnet-4-5', 'Claude-2', 7, [['end', -2 * DAY, 'done'], ['end', -DAY, 'done']]]]);
});

test('trail format: every crumb kind and header field, at the gate\'s limits, reads back as it was saved', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const first = open(dir);
  const { store } = first;
  const main = store.session({ ...ref('s'.repeat(256)), project: 'p'.repeat(256) });
  store.describe(main, { model: 'm'.repeat(64), alias: 'A'.repeat(64) });
  store.enter(main, T0);
  const edit = { file: `src/${'é'.repeat(508)}`, bucket: 'b'.repeat(256), key: null, isNew: true };
  store.build(main, { ts: T0 + 1 * SEC, ...edit });
  store.work(main, T0 + 2 * SEC, 'Exploring');
  store.work(main, T0 + 3 * SEC, 'Gathering Resources');
  store.build(main, { ts: T0 + 4 * SEC, ...edit, isNew: false });
  store.build(main, { ts: T0 + 5 * SEC, file: 'docs/b.md', bucket: 'docs', key: 'k'.repeat(256), isNew: false });
  store.drone(main, T0 + 6 * SEC, 'launched', 'N'.repeat(64));
  store.drone(main, T0 + 7 * SEC, 'returned', 'N'.repeat(64));
  store.drone(main, T0 + 7 * SEC, 'timed-out', 'Claude-5');
  store.openWait(main, T0 + 8 * SEC, 'permission');
  store.closeWait(main, T0 + 9 * SEC);
  store.end(main, T0 + 10 * SEC, 'done');
  store.end(main, T0 + 11 * SEC, 'aborted');
  store.openWait(main, T0 + 12 * SEC, 'stalled');
  store.end(main, T0 + 13 * SEC, 'quiet');
  store.end(main, T0 + DAY, 'done');
  const child = store.session({ provider: 'codex', project: 'vega-ui', session: 'child-55', kind: 'drone', parent: 'parent-44' });
  store.describe(child, { model: 'gpt-5-codex', alias: 'Codex-2' });
  store.enter(child, T0 + 1 * SEC);
  first.save(T0 + 20 * SEC, true);

  const flat = (trail) => [
    trail.provider, trail.project, trail.session, trail.kind, trail.parent, trail.model, trail.alias, trail.dropped,
    ...trail.crumbs.map((crumb) => JSON.stringify(Object.entries(crumb).sort())),
  ];
  const expected = store.list().map(flat);
  // The wait the run left open ends with the run's span.
  const left = expected[0].findIndex((item) => String(item).includes('"stalled"'));
  expected[0][left] = expected[0][left].replace('["until",null]', `["until",${T0 + 20 * SEC}]`);
  assert.deepEqual(open(dir, { now: T0 + 30 * SEC }).store.list().map(flat), expected);
});

test('trail format: a day keeps its newest spans', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  const spans = Array.from({ length: MAX_SPANS + 2 }, (_, i) => [at(TODAY, 0) + i * 2, at(TODAY, 0) + i * 2 + 1]);
  fs.writeFileSync(file, dayFile(TODAY, [sessionOf([end(at(TODAY, 1))])], spans));
  const { save } = open(dir);
  save(T0 + 30 * SEC, true);
  const watched = read(file).watched;
  // The file's newest 10,000 and this run's: the oldest of those goes.
  assert.deepEqual([watched.length, watched[0][0], watched.at(-2)[1], JSON.stringify(watched.at(-1))],
    [MAX_SPANS, spans[3][0], spans.at(-1)[1], JSON.stringify([T0, T0 + 30 * SEC])]);
});

test('trail format: a title reads back as it was saved; one the gate refuses reads as none, and a day file written before titles reads as before', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, `${TODAY}.json`);
  const titled = (title, session) => ({ ...sessionOf([end(at(TODAY, 1))], session), title });
  const refused = [42, null, '', ' a', 'a\nb', 'a\u0000b', 'a\u2028b', 'a  b', 'x'.repeat(121), ['a'], { text: 'a' }];
  fs.writeFileSync(file, dayFile(TODAY, [
    titled('Add a CSV export', 's-1'), ...refused.map((title, i) => titled(title, `bad-${i}`)), sessionOf([end(at(TODAY, 2))], 'before'),
  ]));
  const first = open(dir, { keepsTitles: () => true });
  const titles = () => first.store.list().filter((session) => Object.hasOwn(session, 'title')).map((session) => [session.session, session.title]);
  assert.deepEqual(titles(), [['s-1', 'Add a CSV export']]);
  assert.equal(first.store.list().length, refused.length + 2, 'a refused title costs its session nothing else');
  first.save(T0 + 30 * SEC, true);
  const written = read(file).sessions;
  assert.deepEqual(written.filter((session) => 'title' in session).map((session) => session.session), ['s-1']);
  assert.equal(written.find((session) => session.session === 'before').title, undefined);
});
