'use strict';

// src/renderer/app/boot.js A.setView, under the routes of app/route.js: a view takes the place of
// the one shown, and its route becomes the app's, once it is built. A system or planet view that
// cannot be built falls back to the universe; a universe that cannot be built leaves the view
// shown, its route and the page as they were. And the event routing's answer to a click on a
// desktop notification.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer, withoutBoot } = require('./support/renderer-source');

// The app with the system view of project p shown. The helpers setView calls once a view is built
// are noted in `calls`; `logged` holds what AUR.log was given.
function loadApp() {
  const window = { AU: {} }, document = { body: { dataset: { view: 'system' } } };
  const logged = [], calls = [];
  runRenderer('util.js', { window, document });
  Object.assign(window.AUR, { log: (...args) => logged.push(args.join(' ')), ships: { dispose() {} } });
  runRenderer('scene/common.js', { window, document });
  const old = { scene: { name: 'old' }, disposed: 0, dispose() { this.disposed++; } };
  const state = {
    engine: { scenes: [] }, activeView: old, activeScene: old.scene, current: { view: 'system', projectId: 'p', planetName: null },
    store: {}, agentFocus: { shipId: null }, planetSystem: {}, routeRequestGeneration: 0, streamEpoch: 1, retiredEpochs: new Set(),
  };
  const note = (name) => (...args) => { calls.push([name, ...args]); };
  window.AUR.app = {
    state, const: { CHROME: {} },
    clearProjectSearch: note('clearProjectSearch'), exitAgentFocus: note('exitAgentFocus'), stopTasksView: note('stopTasksView'),
    renderChrome: note('renderChrome'), startTasksView: note('startTasksView'), refreshProjectSearchFromStore: note('refreshProjectSearch'),
    showShipLog: note('showShipLog'), expectShipLog() {}, requestPlanetSystem: async () => null, planetSystemOpened() {}, endTravel() {},
  };
  for (const file of ['app/replay.js', 'app/route.js']) runRenderer(file, { window, document });
  runRenderer('app/boot.js', { window, document }, withoutBoot);
  window.AU.getSystem = async (id) => ({ project: { id }, planets: [] });
  window.AU.getPlanet = async (id) => ({ name: 'Src', project: { id } });
  return { AUR: window.AUR, AU: window.AU, app: window.AUR.app, state, old, calls, logged, document };
}

// The three views as stand-ins that build, each scene named for its view and holding the data it was
// given; `onBuild` hears each build.
function stubViews(onBuild = () => {}) {
  const view = (name) => (engine, data) => {
    onBuild();
    return { scene: { name, data }, update() {}, dispose() {} };
  };
  return { universe: view('universe'), system: view('system'), planet: view('planet') };
}

test('setView: when no view can be built, the one shown and its route stay, whichever route asked', async () => {
  const { AUR, app, state, old, calls, logged, document } = loadApp();
  const failing = (engine) => {
    const half = { dispose: () => engine.scenes.splice(engine.scenes.indexOf(half), 1) };
    engine.scenes.push(half);
    throw new Error('no glyphs');
  };
  Object.assign(AUR.views, { universe: failing, system: failing, planet: failing });
  app.showUniverse();
  await app.openSystem('q');
  await app.openPlanet('q', 'src');
  assert.deepEqual([state.current, state.activeView, old.disposed, document.body.dataset.view, state.engine.scenes, calls],
    [{ view: 'system', projectId: 'p', planetName: null }, old, 0, 'system', [], []]);
  // A route whose view fails falls back to the universe, which fails here too.
  assert.deepEqual(logged.map((line) => line.split(':')[1]), [' universe no glyphs', ' system no glyphs', ' universe no glyphs', ' planet no glyphs', ' universe no glyphs']);
});

test('setView: a system or planet view that cannot be built falls back to the universe', async () => {
  for (const failing of ['system', 'planet']) {
    const { AUR, app, state, old, logged, document } = loadApp();
    Object.assign(AUR.views, stubViews(), { [failing]: () => { throw new Error('no glyphs'); } });
    await (failing === 'system' ? app.openSystem('q') : app.openPlanet('q', 'src'));
    assert.deepEqual([state.current, state.activeScene.name, old.disposed, document.body.dataset.view, logged],
      [{ view: 'universe', projectId: null, planetName: null }, 'universe', 1, 'universe', [`view build failed: ${failing} no glyphs`]], failing);
  }
});

test('setView: a view that is built takes the place of the one shown, and only then its route', async () => {
  const { AUR, app, state, old, calls, document } = loadApp();
  const routes = [];
  // What the app says is shown while each view is built.
  Object.assign(AUR.views, stubViews(() => routes.push({ ...state.current })));
  await app.openSystem('q');
  assert.deepEqual([state.current, state.activeScene.name, old.disposed, document.body.dataset.view],
    [{ view: 'system', projectId: 'q', planetName: null }, 'system', 1, 'system']);
  assert.deepEqual(calls.filter(([name]) => name === 'startTasksView'), [['startTasksView', 'q']], 'the task panel opens for the system now shown');
  // Main answers with the planet's name as the system view draws it.
  await app.openPlanet('q', 'src');
  assert.deepEqual(state.current, { view: 'planet', projectId: 'q', planetName: 'Src' });
  app.showUniverse();
  assert.deepEqual([state.current, document.body.dataset.view], [{ view: 'universe', projectId: null, planetName: null }, 'universe']);
  // The ship's log is handed the system shown, with main's answer, and nothing for any other view.
  assert.deepEqual(calls.filter(([name]) => name === 'showShipLog').map(([, data]) => data && [data.projectId, data.system.project.id]),
    [['q', 'q'], null, null]);
  assert.deepEqual(routes, [
    { view: 'system', projectId: 'p', planetName: null },
    { view: 'system', projectId: 'q', planetName: null },
    { view: 'planet', projectId: 'q', planetName: 'Src' },
  ]);
});

test('events: a notification\'s click is answered with its whole batch applied, and a failed answer is logged', async () => {
  const { app, state, logged } = loadApp();
  Object.assign(state, { store: { projects: new Map(), ships: new Map() }, activeView: null, lastEventSequence: -Infinity, playback: { mode: 'live' } });
  const answered = [];
  Object.assign(app, {
    applyEvent: (ev) => { if (ev.type === 'ship-spawned') state.store.ships.set(ev.ship.id, ev.ship); },
    chromeMaskFor: () => 0, refreshShipHulls() {}, workedShipIds: () => new Set(), scheduleChrome() {},
    answerNeedsYouNotification: async (shown) => {
      answered.push([shown, state.store.ships.has(shown.id)]);
      throw new Error('no scene');
    },
  });
  app.handleSequencedEvents([
    { type: 'attention-answer', seq: 1, shipId: 'Claude-3', name: 'Claude-3' },
    { type: 'ship-spawned', seq: 2, ship: { id: 'Claude-3', name: 'Claude-3' } },
  ], { streamEpoch: 1, mode: 'live' });
  assert.deepEqual(answered, [[{ id: 'Claude-3', name: 'Claude-3' }, true]], 'the agent spawned later in the batch is there');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(logged, ['attention-answer handler failed: Error: no scene']);
});

test('setView: a rebuild whose view falls back to the universe takes the click that waited on it along, and marks the ship there', async () => {
  for (const failing of ['missing', 'throws']) {
    const { AUR, app, state, old } = loadApp();
    state.store = { projects: new Map([['p', { id: 'p' }]]), ships: new Map([['s', { id: 's', name: 'Sigma', project: 'p' }]]) };
    const marked = [];
    old.markShip = () => false; // the system shown before the seek does not draw it
    app.showToast = (text) => marked.push(['toast', text]);
    const universe = () => ({ scene: { name: 'universe' }, update() {}, dispose() {}, markShip: (id) => marked.push(id) > 0 });
    Object.assign(AUR.views, stubViews(), { universe }, { system: failing === 'missing' ? undefined : () => { throw new Error('no glyphs'); } });
    app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
    assert.equal(app.showShipOnMap('s'), false, 'waits on the rebuild');
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([state.current.view, marked], ['universe', ['s']], failing);
  }
});

test('events: a project that comes back while a rebuild is on its way takes the click that waited on it along to its own rebuild', async () => {
  const { AUR, AU, app, state, old } = loadApp();
  state.store = { projects: new Map([['p', { id: 'p', exists: false }]]), ships: new Map([['s', { id: 's', name: 'Sigma', project: 'p' }]]) };
  Object.assign(state, { lastEventSequence: -Infinity, playback: { mode: 'live' } });
  Object.assign(app, {
    applyEvent: (ev) => state.store.projects.set(ev.project.id, ev.project),
    chromeMaskFor: () => 0, refreshShipHulls() {}, workedShipIds: () => new Set(), scheduleChrome() {},
  });
  const marked = [];
  old.markShip = () => false; // the system shown before the seek does not draw it
  app.showToast = (text) => marked.push(['toast', text]);
  const system = () => ({ scene: { name: 'system' }, update() {}, dispose() {}, markShip: (id) => marked.push(id) > 0 });
  Object.assign(AUR.views, stubViews(), { system });
  // The first rebuild's answer stays out until the project has come back.
  const getSystem = AU.getSystem;
  let answer = () => {}, asked = 0;
  const held = new Promise((resolve) => { answer = resolve; });
  AU.getSystem = (id) => (asked++ === 0 ? held.then(() => getSystem(id)) : getSystem(id));
  const turns = async () => { for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve)); };

  app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  assert.equal(app.showShipOnMap('s'), false, 'waits on the rebuild');
  app.handleSequencedEvents([{ type: 'project-updated', seq: 1, project: { id: 'p', exists: true } }], { streamEpoch: 1, mode: 'live' });
  await turns();
  assert.deepEqual([state.current.view, state.activeView === old, marked], ['system', false, ['s']], 'marked in the system built for the project that came back');
  answer();
  await turns();
  assert.deepEqual(marked, ['s'], 'the first rebuild, landing late, marks nothing again');
});
