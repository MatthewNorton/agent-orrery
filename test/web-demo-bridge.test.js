'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  createDemoBridge, createWindowBridge, shiftTimes, shiftHistogram, shiftSession, install, HALF_HOUR, BINS, LOG_SESSIONS,
} = require('../web-demo/bridge.js');
const histogram = require('../src/main/shared/build-histogram');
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
        { type: 'build', project: 'p1', bucket: 'src', key: 'src', file: 'src/a.js', shipId: 's1', isNew: false, ts: CAPTURED + 1000, seq: 102 },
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
function run(feed = feedFixture(), startedAt = NOW) {
  let now = startedAt;
  let timer = null;
  const bridge = createDemoBridge(feed, { now: () => now, setTimer: (fn, ms) => { timer = { fn, at: now + ms }; } });
  const sent = [];
  bridge.listeners.push((batch, meta) => sent.push({ batch, meta }));
  const advance = (ms) => {
    const until = now + ms;
    while (timer && timer.at <= until) { const t = timer; timer = null; now = t.at; t.fn(); }
    now = until;
  };
  /** The page sleeps: the clock moves and no timer fires until it wakes, then those due do. */
  const sleep = (ms) => {
    now += ms;
    while (timer && timer.at <= now) { const t = timer; timer = null; t.fn(); }
  };
  return { bridge, sent, advance, sleep, events: () => sent.flatMap((s) => s.batch) };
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

test('later loops carry counts on and restore the first ships', () => {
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
  assert.equal(await AU.getSystem({ projectId: 'p1', sessionId: '0123456789abcdef' }), null);
  assert.equal((await AU.getPlanet('p1', 'src')).key, 'src');
  assert.deepEqual(await AU.openTerminal('p1'), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await AU.rootTaskCreate('x'), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await AU.universeExport(), { ok: false, code: 'FAILED' });
  assert.deepEqual(await AU.trailExport('p1'), { ok: false, code: 'WRITE_FAILED' });
  assert.equal(await AU.tasksGet('p1'), null);
  assert.deepEqual(await AU.rootTasksGet(), { items: [] });
  assert.equal((await AU.replay({ action: 'live' })).playback.available, false);
  timers.forEach((fn) => fn());
  assert.deepEqual(views, ['system']);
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

/** Runs the rest of the test in `zone`: main's wording and the bridge's both read the process's. */
function inZone(t, zone) {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  process.env.TZ = zone;
}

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

test('a log session recorded in UTC and moved in time reads as main would word it then, in the viewer\'s zone', (t) => {
  const t0 = Date.UTC(2026, 10, 10, 23, 40, 30);
  inZone(t, 'UTC');
  const view = worded(t0);
  assert.equal(view.leftOff.time, '23:50');
  assert.deepEqual(shiftSession(view, 0), view);
  // The last shift ends the session in New York's first hour of standard time, its last edit in daylight time.
  const acrossTheChange = Date.UTC(2026, 10, 1, 5, 45, 30) - t0;
  for (const zone of ['UTC', 'Asia/Kathmandu', 'America/St_Johns', 'Pacific/Kiritimati', 'America/New_York']) {
    process.env.TZ = zone;
    for (const shift of [0, 7 * MIN, 3 * 24 * HOUR + 7 * HOUR + 13 * MIN, -(5 * HOUR + 50 * MIN), acrossTheChange]) {
      assert.deepEqual(shiftSession(view, shift), worded(t0 + shift), zone + ' ' + shift);
    }
  }
  assert.equal(LOG_SESSIONS, words.PANEL.sessions);
});

test('the ship\'s log replays: a system answers with what was sent, and each loop\'s sessions are newer', (t) => {
  inZone(t, 'UTC');
  const feed = feedFixture();
  feed.cycleMs = MIN;
  const first = worded(CAPTURED - HOUR, 's-1');
  const second = worded(CAPTURED - 30 * MIN, 's-2');
  feed.systems.p1.trail = { rev: 5, total: 1, sessions: [first] };
  feed.batches[0].events.push({ type: 'trail', project: 'p1', rev: 7, total: 2, id: second.id, session: second });
  const { bridge, advance, events } = run(feed);
  const moved = NOW - CAPTURED;
  assert.deepEqual(bridge.system('p1').trail, { rev: 5, total: 1, sessions: [worded(CAPTURED - HOUR + moved, 's-1')] });
  bridge.start();
  advance(1000);
  const sent = () => events().filter((ev) => ev.type === 'trail');
  assert.deepEqual(sent(), [{ type: 'trail', project: 'p1', rev: 7, total: 2, id: second.id, session: worded(CAPTURED - 30 * MIN + moved, 's-2') }]);
  const trail = bridge.system('p1').trail;
  assert.deepEqual([trail.rev, trail.total, trail.sessions.map((s) => s.id)], [7, 2, [second.id, first.id]]);
  advance(MIN);
  const again = sent()[1];
  assert.equal(again.rev, 9, 'two revisions a loop');
  assert.deepEqual(again.session, worded(CAPTURED - 30 * MIN + moved + MIN, 's-2'), 'a loop later');
  assert.equal(bridge.system('p1').trail.sessions.length, 2, 'the session is replaced, not added');
});

test('a page opened mid-minute plays what the recording had by then at once, each event at its own moved time', () => {
  const feed = feedFixture();
  feed.cycleMs = MIN;
  const { bridge, advance, events } = run(feed, NOW + 42 * SECOND);
  assert.equal(bridge.snapshot().projects[0].lastActivity, NOW, 'moved by whole minutes');
  bridge.start();
  advance(0);
  const builds = () => events().filter((ev) => ev.type === 'build').map((ev) => ev.ts);
  assert.deepEqual(builds(), [NOW + 1000, NOW + 4000], 'both batches were due before the page opened');
  advance(18 * SECOND - 1);
  assert.equal(builds().length, 2);
  advance(1000 + 1); // the next loop starts a minute after the recording's moved moment
  assert.deepEqual(builds().slice(2), [NOW + MIN + 1000], 'sent at its own time');
});

test('the build histogram keeps the newest builds in the current half hour, also just after midnight', (t) => {
  inZone(t, 'UTC');
  const day = Date.UTC(2026, 10, 1);
  const bins = new Array(BINS).fill(0);
  bins[9] = 20; // 04:30 to 05:00
  bins[3] = 5;
  const captured = day + 4 * HOUR + 47 * MIN + 12 * SECOND;
  const at = (now) => {
    const delta = Math.floor((now - captured) / MIN) * MIN;
    return shiftHistogram({ day, bins }, delta, now).bins;
  };
  const afternoon = at(Date.UTC(2026, 10, 3, 14, 10, 5));
  assert.equal(afternoon[28], 20, 'the bar of 14:00 to 14:30');
  assert.equal(afternoon[22], 5, 'three hours earlier');
  const midnight = at(Date.UTC(2026, 10, 3, 0, 5, 0));
  assert.equal(midnight[0], 20);
  assert.equal(midnight.reduce((a, b) => a + b, 0), 20, 'yesterday\'s are not today\'s');
  assert.deepEqual([BINS, HALF_HOUR], [histogram.BINS, histogram.HALF_HOUR]);
});

test('a feed that cannot be loaded says so on the page, once', async () => {
  const errors = [];
  const body = [];
  const root = {
    setTimeout: () => {}, location: { search: '?view=system' }, console: { error: (line) => errors.push(line) },
    document: { createElement: () => ({}), body: { appendChild: (el) => body.push(el) } },
  };
  const AU = createWindowBridge(root, { load: async () => { throw new Error('demo feed 404'); } });
  AU.onDebugView(() => assert.fail('no view opens'));
  await assert.rejects(AU.snapshot(), /demo feed 404/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ['demo feed: demo feed 404']);
  assert.deepEqual(body.map((el) => [el.className, el.textContent]), [['demo-failed', "The demo's data could not be loaded. Reload the page to try again."]]);
});

test('a page that slept goes on from now: the loops it missed are not replayed', () => {
  const { bridge, advance, sleep, events } = run();
  bridge.start();
  advance(4000); // loop 0's two batches
  const before = events().length;
  sleep(96_500); // to half a second into the tenth cycle after, with no timer fired
  const woke = events().slice(before);
  assert.deepEqual(woke.map((ev) => ev.type).sort(), ['ship-departed', 'ship-spawned'], 'one loop starts, no batch of a missed one');
  advance(500);
  const [updated, build] = events().slice(-2);
  assert.equal(build.ts, NOW + 10 * 10_000 + 1000, 'the loop of this moment');
  assert.equal(updated.ship.builds, 4 + 2, 'counts go on from the one loop replayed');
  const seqs = events().map((ev) => ev.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
});
