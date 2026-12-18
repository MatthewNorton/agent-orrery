'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { startClaude, appendAndPoll } = require('./support/live-session');
const { T0, SEC, SLUG, claude, ofType } = require('./support/transcripts');
const { edit, ref } = require('./support/trail');
const { createTrailLog } = require('../src/main/trail/log');
const { surfaceModel, recordBuild, deckCount } = require('../src/renderer/settlement/layout');

test('the surface keeps empty folders empty, grows from tracker events and reopens from the log', async (t) => {
  const session = startClaude(t);
  const { tracker, dir } = session;
  const read = () => tracker.getPlanet(SLUG, 'src');
  const planet = await read();
  const surface = surfaceModel(planet);
  assert.equal(surface.files.size, 0);
  function batch(names, start) {
    const records = names.map((name, i) => claude.tool(dir, T0 + (start + i) * SEC,
      'write-' + (start + i), 'Edit', { file_path: path.join(dir, name) }));
    return ofType(appendAndPoll(session, records, T0 + (start + names.length) * SEC), 'build');
  }
  const file = path.join('src', 'one.js');
  const first = batch([file, 'docs/readme.md'], 1);
  first.forEach(event => recordBuild(planet, event));
  surface.refresh();
  assert.deepEqual([...surface.visits], [[file, 1]]);
  const plot = surface.files.get(file).plot;
  const address = { ...surface.sites[plot] };
  const edits = batch(['src/two.js', file, file, file], 4);
  for (const event of edits) recordBuild(planet, event);
  surface.refresh();
  assert.equal(deckCount(surface.visits.get(file)), 3);
  assert.deepEqual(surface.sites[plot], address);
  const reopened = await read();
  // A batch already counted by the getPlanet snapshot cannot be applied twice.
  for (const event of edits) recordBuild(reopened, event);
  assert.deepEqual(reopened.settlement.plots, planet.settlement.plots);
  assert.deepEqual([...surfaceModel(reopened).visits], [...surface.visits]);
});

test('log projection keeps only this project and planet and observes the home-folder rule after a move', () => {
  let root = '/srv/code/orion';
  const log = createTrailLog({ dir: null, shipRecord: () => undefined, projectPath: () => root,
    forgotten: () => ({}), now: () => T0 });
  const here = log.store.session(ref('main'));
  const other = log.store.session(ref('another', 'elsewhere'));
  const codex = log.store.session(ref('patch', 'orion-api', 'codex'));
  log.store.build(here, edit(T0, 'src/one.js'));
  log.store.build(here, edit(T0 + SEC, 'docs/one.js'));
  log.store.build(codex, edit(T0 + 2 * SEC, 'src/one.js'));
  log.store.build(other, edit(T0 + 3 * SEC, 'src/elsewhere.js'));
  const read = () => log.settlement('orion-api', 'src', 27);
  assert.deepEqual(read().plots, [['src/one.js', 2]]);
  log.store.build(codex, edit(T0 + 4 * SEC, 'src/two.js'));
  log.store.build(here, edit(T0 + 5 * SEC, 'src/three.js'));
  assert.deepEqual(read().plots, [['src/one.js', 2], ['src/two.js', 1], ['src/three.js', 1]]);
  root = os.homedir();
  assert.equal(read(), undefined);
  root = null;
  assert.equal(read(), undefined);
});

test('bounded layout rejects untrusted labels and foreign builds, still grows occupied plots at capacity', () => {
  const planet = { name: 'Src', key: 'src', project: { id: 'p', seed: 1 },
    settlement: { limit: 84, plots: [], through: 4, overflow: 0 } };
  let seq = 4;
  const add = (file, override = {}) => recordBuild(planet, {
    type: 'build', project: 'p', key: 'src', seq: ++seq, file, ...override,
  });
  add('src/no', { key: null });
  add('src/no', { project: 'other' });
  add('src/no', { type: 'activity' });
  for (const bad of ['../name', '/abs', 'src/../../dir', 'src/line\nfeed', 'src/\u009b', 'x'.repeat(513)]) add(bad);
  assert.deepEqual(planet.settlement.plots, []);
  for (let i = 0; i < 84; i++) add('src/' + i);
  assert.equal(planet.settlement.overflow, 0);
  add('src/past-the-limit');
  add('src/0');
  const model = surfaceModel(planet);
  assert.equal(planet.settlement.overflow, 1);
  assert.equal(model.files.size, 85);
  assert.equal(model.plotPath('src/past-the-limit'), '');
  assert.equal(model.visits.get(''), 1);
  assert.equal(model.visits.get('src/0'), 2);
  assert.equal(new Set(model.sites.map(p => p.path)).size, 85);
  assert.equal(new Set(model.sites.map(p => p.kind)).size, 4);
});

test('unprintable and long paths have no named plot live or after reopening', () => {
  const log = createTrailLog({ dir: null, shipRecord: () => undefined, projectPath: () => '/srv/code/orion',
    forgotten: () => ({}), now: () => T0 });
  const session = log.store.session(ref());
  const planet = { name: 'src', key: 'src', project: { id: 'orion-api' },
    settlement: { limit: 84, plots: [], through: 0, overflow: 0 } };
  const model = surfaceModel(planet);
  let seq = 0;
  for (const file of ['src/\u202eprivate', 'src/' + 'a'.repeat(120), 'src/a  b', 'src/public.js']) {
    log.store.build(session, edit(T0 + SEC * ++seq, file));
    recordBuild(planet, { type: 'build', project: 'orion-api', key: 'src', file, seq });
    model.refresh();
  }
  const snapshot = log.settlement('orion-api', 'src', seq);
  assert.deepEqual(snapshot.plots, [['src/public.js', 1]]);
  assert.equal(snapshot.overflow, 3);
  assert.deepEqual(snapshot, planet.settlement);
  const again = surfaceModel({ ...planet, settlement: snapshot });
  assert.deepEqual(model.sites, again.sites);
  assert.equal(model.files.get('').plot, 84);
});

test('surface names are plain lines without changing the key used by a plot', () => {
  const { displayName } = require('../src/renderer/settlement/layout');
  const paths = ['src/a.js', 'src/\u202ea.js'];
  const planet = { name: 'src', project: { id: 'p' }, settlement: { limit: 2, plots: paths.map(file => [file, 1]) } };
  assert.deepEqual(paths.map(displayName), ['src/a.js', 'src/a.js']);
  assert.equal(displayName('one\u2028two\u2029three'), 'one two three');
  assert.deepEqual([...surfaceModel(planet).files.keys()], paths);
});

test('builds during a delayed system answer reach the opening planet exactly once', async () => {
  const { runApp, turns } = require('./support/renderer-source');
  const { deferred } = require('./support/main-wiring');
  const system = deferred();
  const pending = { name: 'src', key: 'src', project: { id: 'p' }, builds: 0,
    settlement: { limit: 84, plots: [], through: 8, overflow: 0 } };
  const state = { streamEpoch: 1, playback: { mode: 'live' }, current: { view: 'universe' }, planetSystem: {}, routeRequestGeneration: 0,
    store: { projects: new Map(), ships: new Map() } };
  const app = { state, const: { CHROME: {} }, endTravel() {}, requestPlanetSystem: () => system.promise,
    activePlanetData: () => null, planetSystemOpened() {}, setView: (name, data) => { state.shown = data.planet; } };
  runApp(['app/store.js', 'app/replay.js', 'app/route.js'], app, {
    window: { AU: { getPlanet: async () => pending } }, aur: { living: { recordBuild } },
  });
  const opening = app.openPlanet('p', 'src');
  await turns();
  for (const seq of [8, 9]) app.applyEvent({ type: 'build', seq, file: 'src/new.js', project: 'p', key: 'src' });
  system.resolve(null);
  await opening;
  assert.deepEqual(state.shown.settlement.plots, [['src/new.js', 1]]);
  assert.equal(state.shown.builds, 1);
  assert.equal(state.planetSystem.arriving, null);
});

test('an unavailable log cannot take down the planet card', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const log = createTrailLog({ dir: null, projectPath: () => '/srv/code/orion', shipRecord: () => undefined,
    forgotten: () => ({}), now: () => T0 });
  t.mock.method(log.store, 'list', () => { throw new Error('log unavailable'); });
  assert.equal(log.settlement('orion-api', 'src', 1), undefined);
  assert.equal(warn.mock.callCount(), 1);
});
