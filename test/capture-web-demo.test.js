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
  assert.ok(feedLeaks('{"p":"/' + 'home/someoneelse/x"}', where).some((f) => f.startsWith('home-path')));
});

test('the committed feed is the shape the stand-in bridge replays, and leaks nothing', async () => {
  const { FEED_VERSION, feedLeaks, firstGap, formsPlanet } = await load();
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
  assert.equal(firstGap(feed), null, 'every event after the snapshot, in order');
  assert.equal(formsPlanet(feed), false, 'no planet the replay could not draw');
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
});

test('firstGap names the first event the recording lacks, and formsPlanet a planet formed in it', async () => {
  const { firstGap, formsPlanet } = await load();
  const builds = (...isNew) => ({ batches: [{ events: [{ type: 'feed' }] }, { events: isNew.map((flag) => ({ type: 'build', isNew: flag })) }] });
  assert.deepEqual([formsPlanet(builds(false, false)), formsPlanet(builds(false, true)), formsPlanet(builds())], [false, true, false]);
  const feed = (...seqs) => ({ snapshot: { eventSequence: 10 }, batches: [{ events: seqs.map((seq) => (seq === null ? { type: 'trail', rev: 3 } : { type: 'build', seq })) }] });
  assert.equal(firstGap(feed(11, null, 12, 13)), null);
  assert.equal(firstGap(feed(12, 13)), 11, 'lost between the snapshot and the first batch');
  assert.equal(firstGap(feed(11, 13)), 12);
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
