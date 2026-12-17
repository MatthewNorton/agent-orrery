'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'capture-web-demo.mjs')).href);
const PROFILE = ['C:', 'Users', 'realperson', 'AppData', 'Local', 'Temp', 'agent-orrery-web-demo-abc123'].join('\\');

test('scrubPaths swaps the profile folder in every form main writes it, keys included', async () => {
  const { scrubPaths, FAKE_ROOT } = await load();
  const slug = PROFILE.replace(/[^A-Za-z0-9]/g, '-');
  const input = {
    path: PROFILE + '\\work\\orion-api',
    lower: PROFILE.toLowerCase().replace(/\\/g, '/') + '/work',
    galaxy: 'path:win:' + PROFILE.toLowerCase().replace(/\\/g, '/') + '/work',
    id: slug + '-work-orion-api',
    detail: 'src\\index.js',
    [PROFILE + '\\x']: 1,
    count: 3,
  };
  const out = scrubPaths(input, PROFILE);
  assert.equal(out.path, FAKE_ROOT + '/work/orion-api');
  assert.equal(out.lower, FAKE_ROOT + '/work');
  assert.equal(out.galaxy, 'path:posix:' + FAKE_ROOT + '/work');
  assert.equal(out.id, '-home-you-work-orion-api');
  assert.equal(out.detail, 'src/index.js');
  assert.equal(out[FAKE_ROOT + '/x'], 1);
  assert.equal(out.count, 3);
  assert.ok(!JSON.stringify(out).includes('realperson'));
});

test('feedLeaks catches the capturing user, the home folder and the profile name', async () => {
  const { feedLeaks } = await load();
  const where = { root: PROFILE, user: 'realperson', home: ['C:', 'Users', 'realperson'].join('\\') };
  assert.deepEqual(feedLeaks('{"path":"/home/you/work"}', where), []);
  assert.ok(feedLeaks('{"n":"RealPerson"}', where).length > 0);
  assert.ok(feedLeaks('{"n":"agent-orrery-web-demo-abc123"}', where).length > 0);
  // A POSIX root is found too (the profile above is Windows-shaped, on every system).
  assert.ok(feedLeaks('{"n":"agent-orrery-web-demo-xyz789"}', { root: '/tmp/agent-orrery-web-demo-xyz789' }).length > 0);
  assert.ok(feedLeaks('{"p":"/' + 'home/someoneelse/x"}', where).some((f) => f.startsWith('home-path')));
});

test('the committed feed is the shape the stand-in bridge replays, and leaks nothing', async () => {
  const { FEED_VERSION, feedLeaks, unreplayable } = await load();
  const feed = require('../web-demo/feed.json');
  assert.equal(feed.version, FEED_VERSION);
  assert.deepEqual(feedLeaks(JSON.stringify(feed), { root: 'agent-orrery-web-demo-' }), []);
  assert.ok(feed.snapshot.projects.length > 0 && feed.snapshot.ships.length > 0);
  assert.equal(feed.snapshot.playback.mode, 'live');
  for (const p of feed.snapshot.projects) {
    assert.ok(p.path.startsWith('/home/you/'), p.path);
    assert.ok(feed.systems[p.id], 'a system for ' + p.id);
    for (const planet of feed.systems[p.id].planets) assert.ok(feed.planets[p.id][planet.name], planet.name);
  }
  let at = 0;
  for (const batch of feed.batches) {
    assert.ok(batch.at >= at && batch.at < feed.cycleMs);
    at = batch.at;
  }
  assert.equal(unreplayable(feed), null);
  assert.equal(feed.cycleMs % 60_000, 0, 'a cycle of whole minutes');
  const logs = Object.values(feed.systems).map((system) => system.trail).filter((trail) => trail.sessions.length);
  assert.ok(logs.length > 0, 'a system with a ship\'s log');
  const updates = feed.batches.flatMap((batch) => batch.events).filter((ev) => ev.type === 'trail');
  assert.ok(updates.length > 0, 'the log grows as the cycle plays');
  for (const ev of updates) assert.ok(ev.rev > 0 && feed.systems[ev.project], ev.project);
  // The log's clock words are UTC's, whatever the recording machine's zone: the bridge turns them.
  const utc = (ts) => new Date(ts).toISOString().slice(11, 16);
  const sessions = [...logs.flatMap((trail) => trail.sessions), ...updates.map((ev) => ev.session).filter(Boolean)];
  for (const session of sessions) for (const row of session.rows) assert.equal(row.time, utc(row.ts), session.ship);
  // Each session carries its route for the map: each stop only the planet it went to.
  for (const session of sessions) for (const stop of session.route.stops) assert.deepEqual(Object.keys(stop).sort(), ['key', 'planet'], session.ship);
  assert.ok(sessions.some((session) => session.route.stops.length > 0), 'a session with a route');
  for (const session of sessions) assert.deepEqual(Object.keys(session.route).sort(), ['cut', 'earlier', 'stops'], session.ship);
  for (const session of sessions) assert.equal(typeof session.route.cut, 'boolean', session.ship);
  // And what it did, the panel's summary: no clock time in it, so the bridge moves nothing there.
  for (const session of sessions) {
    assert.deepEqual(Object.keys(session.did).sort(), ['lines', 'morePlanets', 'planets'], session.ship);
    for (const planet of session.did.planets) {
      assert.deepEqual(Object.keys(planet).sort(), ['files', 'key', 'more', 'planet', 'words'], session.ship);
    }
    for (const line of session.did.lines) assert.deepEqual(Object.keys(line).sort(), ['kind', 'words'], session.ship);
    assert.doesNotMatch(JSON.stringify(session.did), /\b\d\d:\d\d\b/, session.ship);
  }
  assert.ok(sessions.some((session) => session.did.planets.length > 0), 'a session that edited a planet');
});

test('a recording the bridge could not replay is refused, with the reason', async () => {
  const { unreplayable } = await load();
  const build = (seq, extra = {}) => ({ type: 'build', seq, isNew: false, ...extra });
  const trail = (rev) => ({ type: 'trail', rev });
  /** A recording whose answers were read 800 ms in, the log then at revision 5. */
  const feed = (...batches) => ({
    snapshot: { eventSequence: 10 }, answersAt: 800, systems: { p1: { trail: { rev: 5 } }, p2: { trail: null }, p3: null },
    batches: batches.map(([at, ...events]) => ({ at, events })),
  });
  assert.equal(unreplayable(feed([50, { type: 'feed', seq: 11 }], [900, build(12), trail(6), build(13)])), null);
  assert.equal(unreplayable(feed([900, build(12)])), 'event 11 is missing from the recording');
  assert.equal(unreplayable(feed([900, build(11), build(13)])), 'event 12 is missing from the recording');
  assert.equal(unreplayable(feed([900, build(11, { isNew: true })])), 'a planet formed during the recording');
  assert.equal(unreplayable(feed([900, { type: 'project-added', seq: 11 }])), 'a project was added during the recording');
  assert.equal(unreplayable(feed([800, build(11)])), 'a build came while the systems and planets were read');
  assert.equal(unreplayable(feed([50, trail(5)])), "the ship's log changed while the systems were read");
  assert.equal(unreplayable({ ...feed([900, build(11)]), answersAt: undefined }), 'the recording does not say when its answers were read');
});

test('the bridge moves every time the committed feed holds', () => {
  const { TIME_KEYS } = require('../web-demo/bridge.js');
  const feed = require('../web-demo/feed.json');
  const DAY = 86_400_000;
  /** The keys under which `value` holds a number within a day of the recording: a time. */
  const timesIn = (value, key = '', found = new Set()) => {
    if (typeof value === 'number' && Math.abs(value - feed.capturedAt) < DAY) found.add(key);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) timesIn(v, Array.isArray(value) ? key : k, found);
    return found;
  };
  const { buildHistogram, ...snapshot } = feed.snapshot; // the histogram is moved by its own rule
  const events = feed.batches.flatMap((batch) => batch.events).filter((ev) => ev.type !== 'trail');
  const moved = [...timesIn([snapshot, events])].filter((key) => !TIME_KEYS.has(key));
  assert.deepEqual(moved, [], 'a time the bridge leaves at the recording\'s day');
  // Systems and planets answer as recorded, but for the project and the log, which the bridge keeps.
  const still = Object.values(feed.systems).map(({ project, trail, ...system }) => system);
  assert.deepEqual([...timesIn([still, feed.planets])], []);
});

test('the recorder keeps one cycle of batches, each at its ms since the recording\'s moment', async () => {
  const { createRecorder } = await load();
  let now = 5000;
  const recorder = createRecorder(60_000, () => now);
  recorder.record(['before']);
  now = 7000;
  assert.equal(recorder.start(), 7000, 'the moment the feed gives as capturedAt');
  now = 7085;
  recorder.record(['first']);
  now = 7000 + 59_999;
  recorder.record(['last']);
  now = 7000 + 60_000;
  recorder.record(['past the cycle']);
  recorder.stop();
  now = 7100;
  recorder.record(['after']);
  assert.deepEqual(recorder.batches, [{ at: 85, events: ['first'] }, { at: 59_999, events: ['last'] }]);
});
