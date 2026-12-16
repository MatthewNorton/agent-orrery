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
  const { FEED_VERSION, feedLeaks } = await load();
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
  let at = 0, seq = feed.snapshot.eventSequence;
  for (const batch of feed.batches) {
    assert.ok(batch.at >= at && batch.at < feed.cycleMs);
    at = batch.at;
    for (const ev of batch.events) {
      if (ev.type === 'trail') continue; // numbered by the log's revision, checked below
      assert.ok(ev.seq > seq);
      seq = ev.seq;
    }
  }
  assert.ok(Number.isInteger(feed.zoneOffset));
  const logs = Object.values(feed.systems).map((system) => system.trail).filter((trail) => trail.sessions.length);
  assert.ok(logs.length > 0, 'a system with a ship\'s log');
  const updates = feed.batches.flatMap((batch) => batch.events).filter((ev) => ev.type === 'trail');
  assert.ok(updates.length > 0, 'the log grows as the cycle plays');
  for (const ev of updates) assert.ok(ev.rev > 0 && feed.systems[ev.project], ev.project);
});
