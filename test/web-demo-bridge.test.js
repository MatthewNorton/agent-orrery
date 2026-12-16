'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDemoBridge, createWindowBridge, shiftTimes, shiftSession, LOG_SESSIONS, install } = require('../web-demo/bridge.js');
const words = require('../src/main/trail/words');

const CAPTURED = Date.UTC(2026, 10, 1, 12, 0, 0);
const NOW = CAPTURED + 5 * 86_400_000;
const project = (id, totalBuilds) => ({ id, name: id, path: '/home/you/work/' + id, exists: true, firstSeen: CAPTURED - 1000, lastActivity: CAPTURED, totalBuilds });
const ship = (id, builds, extra = {}) => ({ id, name: id, project: 'p1', kind: 'main', provider: 'claude', status: 'Building', lastEvent: CAPTURED, attention: null, attentionSince: null, builds, ...extra });

function feedFixture() {
  return {
    version: 1, capturedAt: CAPTURED, cycleMs: 10_000,
    snapshot: {
      projects: [project('p1', 10)], ships: [ship('s1', 3), ship('s2', 1)],
      feed: [{ kind: 'spawn', text: 's1 entered p1', project: 'p1', ts: CAPTURED - 500 }],
      eventSequence: 100, streamEpoch: 1, warnings: [],
      buildHistogram: { day: Date.UTC(2026, 10, 1), bins: new Array(48).fill(0).map((_, i) => (i === 24 ? 7 : 0)) },
      playback: { mode: 'live', available: false },
    },
    systems: { p1: { project: project('p1', 10), beltDensity: 1, planets: [{ name: 'src', key: 'src', files: 8, builds: 6 }, { name: 'Docs', key: 'docs', files: 2, builds: 4 }] } },
    planets: { p1: { src: { name: 'src', key: 'src', builds: 6, files: 8, project: project('p1', 10) }, Docs: { name: 'Docs', key: 'docs', builds: 4, files: 2, project: project('p1', 10) } } },
    batches: [
      { at: 1000, events: [
        { type: 'ship-updated', ship: ship('s1', 4), seq: 101 },
        { type: 'build', project: 'p1', bucket: 'src', key: 'src', file: 'src/a.js', shipId: 's1', isNew: true, ts: CAPTURED + 1000, seq: 102 },
      ] },
      { at: 4000, events: [
        { type: 'ship-departed', shipId: 's2', ts: CAPTURED + 4000, seq: 103 },
        { type: 'ship-spawned', ship: ship('s3', 0, { kind: 'drone' }), seq: 104 },
        { type: 'build', project: 'p1', bucket: 'Docs', key: 'docs', file: 'Docs/b.md', shipId: 's1', isNew: false, ts: CAPTURED + 4000, seq: 105 },
      ] },
    ],
  };
}

/** A bridge on a hand-run clock: `advance` fires the timers that come due. */
function run(feed = feedFixture()) {
  let now = NOW;
  let timer = null;
  const bridge = createDemoBridge(feed, { now: () => now, setTimer: (fn, ms) => { timer = { fn, at: now + ms }; } });
  const sent = [];
  bridge.listeners.events.push((batch, meta) => sent.push({ batch, meta }));
  const advance = (ms) => {
    const until = now + ms;
    while (timer && timer.at <= until) { const t = timer; timer = null; now = t.at; t.fn(); }
    now = until;
  };
  return { bridge, sent, advance, events: () => sent.flatMap((s) => s.batch) };
}

test('shiftTimes moves only timestamp fields, deeply, and copies', () => {
  const input = { ts: 1, n: 2, nested: [{ lastEvent: 3, builds: 4 }], firstSeen: null };
  const out = shiftTimes(input, 10);
  assert.deepEqual(out, { ts: 11, n: 2, nested: [{ lastEvent: 13, builds: 4 }], firstSeen: null });
  assert.equal(input.ts, 1);
});

test('the snapshot is the recorded one moved to now, with its histogram on today', () => {
  const { bridge } = run();
  const snap = bridge.snapshot();
  const delta = NOW - CAPTURED;
  assert.equal(snap.projects[0].lastActivity, CAPTURED + delta);
  assert.equal(snap.ships[0].lastEvent, NOW);
  assert.equal(snap.feed[0].ts, NOW - 500);
  assert.equal(snap.eventSequence, 100);
  const today = new Date(NOW); today.setHours(0, 0, 0, 0);
  assert.equal(snap.buildHistogram.day, today.getTime());
  assert.equal(snap.buildHistogram.bins.reduce((a, b) => a + b, 0), 7);
});

test('batches replay at their offsets with fresh sequence numbers, in the live stream', () => {
  const { bridge, sent, advance, events } = run();
  bridge.start();
  advance(999);
  assert.equal(sent.length, 0);
  advance(1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].meta, { streamEpoch: 1, mode: 'live' });
  advance(3000);
  const seqs = events().map((e) => e.seq);
  assert.deepEqual(seqs, [101, 102, 103, 104, 105]);
  assert.equal(events()[1].ts, NOW + 1000);
});

test('later loops carry counts on, form no planet twice and restore the first ships', () => {
  const { bridge, advance, events } = run();
  bridge.start();
  advance(10_000 + 1000); // loop 0, the boundary, and loop 1's first batch
  const all = events();
  const boundary = all.slice(5, all.length - 2);
  assert.deepEqual(boundary.map((e) => e.type).sort(), ['ship-departed', 'ship-spawned']);
  assert.equal(boundary.find((e) => e.type === 'ship-spawned').ship.id, 's2');
  assert.equal(boundary.find((e) => e.type === 'ship-departed').shipId, 's3');
  const [updated, build] = all.slice(-2);
  assert.equal(updated.ship.builds, 4 + 2, 'two builds of s1 per loop');
  assert.equal(build.isNew, false);
  assert.equal(build.ts, NOW + 10_000 + 1000);
  for (let i = 1; i < all.length; i++) assert.ok(all[i].seq > all[i - 1].seq);
});

test('systems and planets count the builds replayed since the snapshot', () => {
  const { bridge, advance } = run();
  assert.equal(bridge.system('p1').planets[0].builds, 6);
  bridge.start();
  advance(4000);
  const system = bridge.system('p1');
  assert.deepEqual(system.planets.map((p) => p.builds), [7, 5]);
  assert.equal(system.project.totalBuilds, 12);
  assert.equal(bridge.planet('p1', 'src').builds, 7);
  assert.equal(bridge.planet('p1', 'docs').name, 'Docs', 'found by key');
  assert.equal(bridge.planet('p1', 'DOCS').builds, 5, 'and by name in any case');
  assert.equal(bridge.planet('p1', 'nope'), null);
  assert.equal(bridge.system('missing'), null);
  assert.equal(bridge.planet('missing', 'src'), null);
});

test('the window bridge waits for the feed, keeps early listeners and refuses host actions', async () => {
  const timers = [];
  const root = { setTimeout: (fn) => timers.push(fn), location: { search: '?view=system' } };
  const AU = createWindowBridge(root, { load: async () => feedFixture() });
  const seen = [];
  AU.onEvents((batch) => seen.push(batch));
  const views = [];
  AU.onDebugView((view) => views.push(view));
  const snap = await AU.snapshot();
  assert.equal(snap.projects.length, 1);
  assert.equal((await AU.getSystem('p1')).planets.length, 2);
  assert.equal((await AU.getPlanet('p1', 'src')).key, 'src');
  assert.deepEqual(await AU.openTerminal('p1'), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await AU.rootTaskCreate('x'), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await AU.universeExport(), { ok: false, code: 'FAILED' });
  assert.deepEqual(await AU.trailExport('p1'), { ok: false, code: 'FAILED' });
  assert.equal(await AU.tasksGet('p1'), null);
  assert.deepEqual(await AU.rootTasksGet(), { items: [] });
  assert.equal((await AU.replay({ action: 'live' })).playback.available, false);
  timers.forEach((fn) => fn());
  assert.deepEqual(views, ['system']);
  AU.debugReady();
  assert.equal(root.AU_DEMO_READY, true);
});

test('install leaves a bridge that is already there', () => {
  const real = { snapshot() {} };
  const root = { AU: real };
  install(root);
  assert.equal(root.AU, real);
});

test('the stand-in has every call of the app\'s bridge, and no other', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  const calls = [...preload.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).sort();
  assert.ok(calls.includes('snapshot') && calls.includes('trailExport'), 'the calls were read');
  assert.deepEqual(Object.keys(createWindowBridge({ location: null }, { load: async () => feedFixture() })).sort(), calls);
});

const SECOND = 1000, MIN = 60 * SECOND, HOUR = 60 * MIN;

/** One session of the ship's log as main words it, entered at `t0`: an edit, then quiet. */
function worded(t0, id = 's-1') {
  const session = {
    provider: 'claude', project: 'p1', session: id, kind: 'main', parent: null, model: null, alias: 'Orion-' + id, dropped: 0,
    crumbs: [
      { kind: 'enter', ts: t0, resumed: false },
      { kind: 'build', ts: t0 + 65 * SECOND, until: t0 + 9 * MIN + 55 * SECOND, file: 'src/a.js', bucket: 'src', key: 'src', isNew: true, count: 2 },
      { kind: 'end', ts: t0 + 25 * MIN, outcome: 'quiet' },
    ],
  };
  return words.sessionView(session, { running: false, parent: null, rows: words.PANEL.rows, files: words.PANEL.files });
}

test('a log session moved in time reads as main would word it then', () => {
  const t0 = Date.UTC(2026, 10, 10, 23, 40, 30);
  const zone = new Date(t0).getTimezoneOffset();
  const view = worded(t0);
  assert.match(view.leftOff.time, /^\d\d:\d\d$/);
  assert.deepEqual(shiftSession(view, 0, zone), view);
  for (const shift of [7 * MIN, 3 * 24 * HOUR + 7 * HOUR + 13 * MIN, -(5 * HOUR + 50 * MIN)]) {
    assert.deepEqual(shiftSession(view, shift, zone), worded(t0 + shift), String(shift));
  }
  assert.equal(shiftSession(view, 0, zone + 60).leftOff.time, worded(t0 + HOUR).leftOff.time, 'worded an hour further west');
  assert.equal(LOG_SESSIONS, words.PANEL.sessions);
});

test('the ship\'s log replays: a system answers with what was sent, and each loop\'s sessions are newer', () => {
  const feed = feedFixture();
  const first = worded(CAPTURED - HOUR, 's-1');
  const second = worded(CAPTURED - 30 * MIN, 's-2');
  feed.zoneOffset = new Date(CAPTURED).getTimezoneOffset();
  feed.systems.p1.trail = { rev: 5, total: 1, sessions: [first] };
  feed.batches[0].events.push({ type: 'trail', project: 'p1', rev: 7, total: 2, id: second.id, session: second });
  const { bridge, advance, events } = run(feed);
  const moved = NOW - CAPTURED;
  assert.deepEqual(bridge.system('p1').trail, { rev: 5, total: 1, sessions: [worded(CAPTURED - HOUR + moved, 's-1')] });
  bridge.start();
  advance(1000);
  const sent = events().filter((ev) => ev.type === 'trail');
  assert.deepEqual(sent, [{ type: 'trail', project: 'p1', rev: 7, total: 2, id: second.id, session: worded(CAPTURED - 30 * MIN + moved, 's-2') }]);
  const trail = bridge.system('p1').trail;
  assert.deepEqual([trail.rev, trail.total, trail.sessions.map((s) => s.id)], [7, 2, [second.id, first.id]]);
  advance(10_000);
  const again = events().filter((ev) => ev.type === 'trail')[1];
  assert.equal(again.rev, 9, 'two revisions a loop');
  assert.equal(bridge.system('p1').trail.sessions.length, 2, 'the session is replaced, not added');
});
