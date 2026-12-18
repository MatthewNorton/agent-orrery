'use strict';

// The routes (src/renderer/app/route.js): the system a route opens comes through AUR.fetchSystem,
// whatever main answers, the views main asks for in shots mode (kit/SPEC.md §8), and a Fleet row's
// body opening its system (openFleetSystem), and the map locator (showShipOnMap).

const test = require('node:test');
const assert = require('node:assert/strict');
const { fleetRowButton, readRenderer, runApp, turns } = require('./support/renderer-source');
const { fakeDocument } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');

// The routes in stream 1 over a stand-in for boot.js's A.setView, which records the view it is
// asked for and the system or planet it is given, and takes its route as setView does once a view
// is built; `logged` holds what AUR.log was given.
function setup(projects = []) {
  const shown = [], logged = [];
  let ready = 0;
  const state = {
    current: { view: 'universe', projectId: null, planetName: null },
    store: { projects: new Map(projects.map((project) => [project.id, project])) },
    routeRequestGeneration: 0, streamEpoch: 1, activeScene: null,
  };
  const window = { AU: { debugReady: () => { ready++; } } };
  const AUR = runApp(['app/replay.js', 'app/route.js'], {
    state, const: { CHROME: {} }, endTravel() {}, expectShipLog() {},
    setView(name, data) {
      shown.push([name, data.system || data.planet || null]);
      Object.assign(state.current, this.viewRoute(name, data));
    },
  }, { window, aur: { log: (...args) => logged.push(args.join(' ')) } });
  return { app: AUR.app, state, window, shown, logged, ready: () => ready };
}

test('route: a system being opened is told to the SHIP\'S LOG before main is asked for it', async () => {
  const { app, window } = setup();
  const order = [];
  app.expectShipLog = (id) => order.push(['expect', id]);
  window.AU.getSystem = async (id) => { order.push(['ask', id]); return null; };
  await app.openSystem('p');
  assert.deepEqual(order.slice(0, 2), [['expect', 'p'], ['ask', 'p']]);
});

test('route: a system answer without a list of planets is no system, so the universe is shown', async () => {
  const { app, state, window, shown, logged } = setup();
  window.AU.getSystem = async () => ({ project: { id: 'p' }, beltDensity: 0 });
  await app.openSystem('p');
  assert.deepEqual([shown, logged, state.current.view, state.current.projectId],
    [[['universe', null]], ['no system data for p'], 'universe', null]);
});

test('route: a system call that throws is logged with what it threw, then the universe is shown', async () => {
  const { app, window, shown, logged } = setup();
  window.AU.getSystem = async () => { throw new Error('main is away'); };
  await app.openSystem('p');
  assert.deepEqual([shown, logged], [[['universe', null]], ['getSystem err main is away', 'no system data for p']]);
});

test('route: a system opens as main answers it, unless a route or a stream came before the answer', async () => {
  const { app, state, window, shown } = setup();
  const system = { project: { id: 'p' }, planets: [], beltDensity: 0 };
  window.AU.getSystem = async () => system;
  await app.openSystem('p');
  assert.deepEqual([shown, state.current.view, state.current.projectId], [[['system', system]], 'system', 'p']);

  const routed = app.openSystem('q');
  app.showUniverse();
  await routed;
  const streamed = app.openSystem('q');
  state.streamEpoch = 2;
  await streamed;
  assert.deepEqual([shown.slice(1), state.current.projectId], [[['universe', null]], null], 'both answers are dropped');
});

test('route: the debug planet view opens the largest planet of the demo project, and only a planet', async () => {
  const { app, window, ready } = setup([
    { id: 'old', exists: true, lastActivity: 1 },
    { id: 'p', exists: true, lastActivity: 9 },
    { id: 'gone', exists: false, lastActivity: 99 },
  ]);
  const asked = [], opened = [];
  const planets = [{ name: 'src', files: 9, builds: 0 }, { name: 'docs', files: 2, builds: 2 }, { name: 'lib', files: 1, builds: 0 }];
  window.AU.getSystem = async (id) => { asked.push(id); return { project: { id }, planets, beltDensity: 0 }; };
  app.openPlanet = async (id, name) => { opened.push([id, name]); };
  await app.handleDebugView('planet');
  assert.deepEqual([asked, opened, ready()], [['p'], [['p', 'docs']], 1], 'the latest project with a folder; files + builds * 5');

  // An answer whose planets are not a list opens nothing, and main still hears the view is ready.
  window.AU.getSystem = async (id) => ({ project: { id }, planets: 'not a list', beltDensity: 0 });
  await app.handleDebugView('planet');
  window.AU.getSystem = async () => { throw new Error('main is away'); };
  await app.handleDebugView('planet');
  assert.deepEqual([opened.length, ready()], [1, 3]);
});

// The Fleet and map routes on a page showing `view` of project p, whose view draws the
// ships in `drawn`; a view it switches to draws those in `onMap`. A view draws the ships keyed in `hidden`
// where no framing puts them in view, and says why: the value. `steps` records what it did, in order.
// Given `tasks`, what the page queues as a microtask goes there instead, for the test to run.
function mapPage({ view = 'system', drawn = [], onMap = ['s'], hidden = {}, focus = null, tasks = null } = {}) {
  const document = fakeDocument();
  const steps = [];
  const viewOf = (name, ships) => ({ markShip: (id) => { steps.push([name + ' mark', id]); return hidden[id] || ships.includes(id); } });
  const state = {
    current: { view, projectId: view === 'universe' ? null : 'p', planetName: null },
    store: { projects: new Map([['p', { id: 'p' }], ['q', { id: 'q' }]]), ships: new Map([['s', { id: 's', name: 'Sigma', project: 'p' }]]) },
    routeRequestGeneration: 0, streamEpoch: 1, activeScene: null, activeView: viewOf(view, drawn),
    agentFocus: { shipId: focus, pendingShipId: null }, planetSystem: {}, retiredEpochs: new Set(), deferredEpochBatches: [], booting: false,
  };
  const window = { AU: {} };
  const AUR = runApp(['app/replay.js', 'app/route.js'], {
    state, const: { CHROME: {} }, endTravel() {}, expectShipLog() {}, fleetRowButton: fleetRowButton(document),
    requestPlanetSystem: async () => null, planetSystemOpened() {}, renderChrome() {},
    // A history seek's snapshot: the store keeps its ships; `gone` is a project not there at the cursor.
    seedStore(snap) { if (snap.gone) state.store.projects.delete(snap.gone); },
    exitAgentFocus(restore) { steps.push(['exit focus', restore]); state.agentFocus.shipId = null; },
    setView(name, data) {
      steps.push(['show', name]);
      state.activeView = viewOf(name, onMap);
      Object.assign(state.current, this.viewRoute(name, data));
    },
    goUniverse() { steps.push(['travel']); this.showUniverse(); },
    goSystem(id) { steps.push(['system', id]); return this.openSystem(id); },
    showToast(text) { steps.push(['toast', text]); },
  }, { window, document, globals: { CSS: { escape: String }, ...(tasks ? { queueMicrotask: (task) => tasks.push(task) } : {}) } });
  return { app: AUR.app, state, window, document, steps };
}

test('Fleet opens the current ship project from the universe, another system or a planet', async () => {
  for (const view of ['universe', 'system', 'planet']) {
    const { app, state, window, steps } = mapPage({ view, drawn: ['s'] });
    state.store.ships.set('s', { id: 's', name: 'Codex-20', project: 'q' });
    window.AU.getSystem = async id => ({ project: { id }, planets: [] });
    await app.openFleetSystem('s');
    assert.deepEqual(steps, [['system', 'q'], ['show', 'system'], ['system mark', 's']], view);
    assert.deepEqual(state.current, { view: 'system', projectId: 'q', planetName: null });
  }
});

test('Fleet stays in the selected system even when the ship cannot be framed', async () => {
  const { app, steps, state } = mapPage({ focus: 's', hidden: { s: 'covered' } });
  await app.openFleetSystem('s');
  assert.deepEqual(steps, [['exit focus', false], ['system mark', 's'], ['toast', 'Sigma is behind a panel.']]);
  assert.equal(state.current.projectId, 'p');
  state.store.projects.delete('p');
  await app.openFleetSystem('s');
  await app.openFleetSystem('gone');
  assert.equal(steps.length, 3);
});

test('Fleet never marks a departed or reassigned ship or overrides a newer navigation', async () => {
  for (const change of ['depart', 'move', 'navigate']) {
    const { app, state, window, steps } = mapPage({ view: 'planet' });
    const answer = deferred();
    window.AU.getSystem = () => answer.promise;
    const opening = app.openFleetSystem('s');
    if (change === 'depart') state.store.ships.delete('s');
    if (change === 'move') state.store.ships.get('s').project = 'q';
    if (change === 'navigate') app.showUniverse();
    answer.resolve({ project: { id: 'p' }, planets: [] });
    await opening;
    assert.deepEqual(steps, [['system', 'p'], ['show', change === 'navigate' ? 'universe' : 'system']], change);
  }
});

test('Fleet waits for a history rebuild and uses the ship’s latest project', async () => {
  const { app, state, window, steps } = mapPage({ view: 'system' });
  const answer = deferred();
  window.AU.getSystem = id => id === 'p' ? answer.promise : Promise.resolve({ project: { id }, planets: [] });
  const rebuilding = app.rebuildRoute({ view: 'system', projectId: 'p' });
  await app.openFleetSystem('s');
  assert.deepEqual(steps, []);
  state.store.ships.get('s').project = 'q';
  answer.resolve({ project: { id: 'p' }, planets: [] });
  await rebuilding;
  await turns();
  assert.deepEqual(steps, [['show', 'system'], ['system', 'q'], ['show', 'system'], ['system mark', 's']]);
});

test('Fleet preserves keyboard focus through a rebuild unless another control takes it', async () => {
  for (const moveFocus of [false, true]) {
    const { app, document, window } = mapPage({ drawn: ['s'] });
    const old = document.body.appendChild(document.createElement('button'));
    const fresh = document.body.appendChild(document.createElement('button'));
    const other = document.body.appendChild(document.createElement('button'));
    app.fleetRowButton = () => fresh;
    const answer = deferred();
    window.AU.getSystem = () => answer.promise;
    old.focus();
    const rebuilding = app.rebuildRoute({ view: 'system', projectId: 'p' });
    await app.openFleetSystem('s');
    old.remove();
    if (moveFocus) other.focus();
    answer.resolve({ project: { id: 'p' }, planets: [] });
    await rebuilding;
    await turns();
    assert.equal(document.activeElement, moveFocus ? other : fresh);
  }
});

test('route: Locate marks a ship in place where the view shown draws it', () => {
  const { app, steps } = mapPage({ view: 'system', drawn: ['s'] });
  assert.equal(app.showShipOnMap('s'), true);
  assert.deepEqual(steps, [['system mark', 's']]);
});

test('route: a ship the view shown does not draw is shown on the universe map, marked once the map is up', () => {
  for (const view of ['planet', 'system']) {
    const { app, state, steps } = mapPage({ view });
    assert.equal(app.showShipOnMap('s'), true, view);
    assert.deepEqual([steps, state.current.view], [[[view + ' mark', 's'], ['travel'], ['show', 'universe'], ['universe mark', 's']], 'universe'], view);
  }
});

test('route: the ship view is left first, and a ship the map shown does not draw is said in a toast, with no travel to it', () => {
  const left = mapPage({ view: 'system', drawn: ['s'], focus: 's' });
  left.app.showShipOnMap('s');
  assert.deepEqual(left.steps, [['exit focus', false], ['system mark', 's']]);
  const unmapped = mapPage({ view: 'universe', onMap: [] });
  assert.equal(unmapped.app.showShipOnMap('s'), false);
  assert.deepEqual(unmapped.steps, [['universe mark', 's'], ['toast', 'Sigma is not on the map.']], 'no travel to the map already up');
});

test('route: a ship gone before the click is not marked; one the map does not draw once it is up is said in a toast', () => {
  const before = mapPage();
  assert.equal(before.app.showShipOnMap('gone'), false);
  assert.deepEqual(before.steps, []);
  const after = mapPage({ view: 'planet', onMap: [] });
  assert.equal(after.app.showShipOnMap('s'), false);
  assert.deepEqual(after.steps.slice(-2), [['universe mark', 's'], ['toast', 'Sigma is not on the map.']]);
});

test('route: a system on its way is dropped when Locate shows a ship on the map', async () => {
  const { app, state, window, steps } = mapPage({ view: 'universe', onMap: ['s'] });
  state.activeView = { markShip: (id) => { steps.push(['universe mark', id]); return true; } };
  const answer = deferred();
  window.AU.getSystem = () => answer.promise;
  const opening = app.openSystem('q');
  app.showShipOnMap('s');
  answer.resolve({ project: { id: 'q' }, planets: [], beltDensity: 0 });
  await opening;
  assert.deepEqual([steps, state.current.view], [[['universe mark', 's']], 'universe']);
});

test('route: focus goes back to the row\'s body when the view switch draws the Fleet again', () => {
  const { app, document } = mapPage({ view: 'planet' });
  const rowOf = () => {
    const row = Object.assign(document.createElement('div'), { className: 'agent-row' });
    row.appendChild(Object.assign(document.createElement('button'), { className: 'agent-body' }));
    return document.body.appendChild(row);
  };
  const old = rowOf();
  old.children[0].focus();
  const query = document.querySelector;
  let fresh = null;
  app.goUniverse = () => { old.remove(); fresh = rowOf(); app.showUniverse(); };
  document.querySelector = (selector) => (selector === '.agent-row[data-ship-id="s"]' ? fresh : query(selector));
  app.showShipOnMap('s');
  assert.ok(document.activeElement === fresh.children[0], 'the new row\'s body has focus');
});

test('route: a ship no framing puts in view is said in a toast, "behind a panel" only when one covers it; from a system, the universe is tried first', () => {
  const universe = mapPage({ view: 'universe', hidden: { s: 'covered' } });
  assert.equal(universe.app.showShipOnMap('s'), false);
  assert.deepEqual(universe.steps, [['universe mark', 's'], ['toast', 'Sigma is behind a panel.']]);
  const away = mapPage({ view: 'universe', hidden: { s: 'away' } });
  assert.equal(away.app.showShipOnMap('s'), false);
  assert.deepEqual(away.steps, [['universe mark', 's'], ['toast', 'Sigma could not be brought into view.']]);
  const system = mapPage({ view: 'system', drawn: ['s'], hidden: { s: 'covered' } });
  system.app.showShipOnMap('s');
  assert.deepEqual(system.steps, [['system mark', 's'], ['travel'], ['show', 'universe'], ['universe mark', 's'], ['toast', 'Sigma is behind a panel.']]);
});

test('route: Locate clicked while a history seek rebuilds the view lets the rebuild land, and marks the ship in it', async () => {
  const { app, state, window, steps } = mapPage({ view: 'system', drawn: ['s'], onMap: ['s'] });
  const answer = deferred();
  window.AU.getSystem = () => answer.promise;
  app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  const request = state.routeRequestGeneration;
  assert.equal(app.showShipOnMap('s'), true, 'marked in the view shown meanwhile');
  assert.equal(state.routeRequestGeneration, request, 'the rebuild is still the route on its way');
  answer.resolve({ project: { id: 'p' }, planets: [], beltDensity: 0 });
  await turns();
  assert.deepEqual(steps, [['system mark', 's'], ['show', 'system'], ['system mark', 's']]);
  assert.equal(state.rebuild, null);
});

test('route: while a rebuild is on its way, a ship the view shown does not draw waits for the view rebuilt: no travel, no toast', async () => {
  const { app, window, steps } = mapPage({ view: 'system', drawn: [], onMap: ['s'] });
  const answer = deferred();
  window.AU.getSystem = () => answer.promise;
  app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  assert.equal(app.showShipOnMap('s'), false);
  assert.deepEqual(steps, [['system mark', 's']], 'asked, then left to the rebuild');
  answer.resolve({ project: { id: 'p' }, planets: [], beltDensity: 0 });
  await turns();
  assert.deepEqual(steps, [['system mark', 's'], ['show', 'system'], ['system mark', 's']], 'marked in the system rebuilt');
});

test('route: a rebuild that falls back to the universe takes the click that waited on it along, and marks the ship there', async () => {
  const { app, window, steps } = mapPage({ view: 'system', drawn: [], onMap: ['s'] });
  const answer = deferred();
  window.AU.getSystem = () => answer.promise;
  app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  app.showShipOnMap('s');
  answer.resolve(null); // main has no such system now: the route falls back to the universe
  await turns();
  assert.deepEqual(steps, [['system mark', 's'], ['show', 'universe'], ['universe mark', 's']]);
});

test('route: a route the viewer begins while a rebuild is on its way drops the click that waited on it', async () => {
  const { app, window, steps } = mapPage({ view: 'system', drawn: [], onMap: ['s'] });
  const answer = deferred();
  window.AU.getSystem = () => answer.promise;
  app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  app.showShipOnMap('s');
  app.goUniverse();
  answer.resolve(null);
  await turns();
  assert.deepEqual(steps, [['system mark', 's'], ['travel'], ['show', 'universe']]);
});

test('route: a rebuild that fails still rejects with its own reason, left unhandled by its callers, and what waited on it still runs', async () => {
  const tasks = [];
  const { app, steps } = mapPage({ view: 'system', drawn: [], onMap: ['s'], tasks });
  const boom = new Error('the rebuild failed');
  app.expectShipLog = () => { throw boom; };
  const rebuilt = app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  app.showShipOnMap('s');
  await assert.rejects(rebuilt, boom);
  assert.equal(tasks.length, 1, 'landing waits in a task of its own');
  tasks[0]();
  assert.deepEqual(steps, [['system mark', 's'], ['system mark', 's'], ['travel'], ['show', 'universe'], ['universe mark', 's']]);
  // What runs after a failed rebuild throws on its own; the rebuild's reason stays the one that surfaces.
  const againTasks = [];
  const again = mapPage({ view: 'system', tasks: againTasks });
  again.app.expectShipLog = () => { throw boom; };
  const failed = again.app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
  again.state.rebuild.after = () => { throw new Error('after'); };
  await assert.rejects(failed, boom);
  assert.throws(againTasks[0], /after/);
  for (const source of [readRenderer('app/replay.js'), readRenderer('app/boot.js')]) {
    assert.doesNotMatch(source, /rebuildRoute\([^)]*\)\s*\.(?:catch|then|finally)\(/, 'its callers leave it unhandled');
  }
});

test('route: a click waiting on a rebuild goes on to the rebuild a second seek starts, or to the universe where that seek lands', async () => {
  for (const second of [{ streamEpoch: 3 }, { streamEpoch: 3, gone: 'p' }]) {
    const { app, window, steps } = mapPage({ view: 'system', drawn: [], onMap: ['s'] });
    const answers = [];
    window.AU.getSystem = () => { const answer = deferred(); answers.push(answer); return answer.promise; };
    app.adoptLiveRestart({ snapshot: { streamEpoch: 2 }, streamEpoch: 2 }); // rebuild 1 opens the system again
    assert.equal(app.showShipOnMap('s'), false, 'waits on it');
    app.adoptLiveRestart({ snapshot: second, streamEpoch: 3 }); // a second seek before it lands
    for (const answer of answers) answer.resolve({ project: { id: 'p' }, planets: [], beltDensity: 0 });
    await turns();
    assert.deepEqual(steps, second.gone
      ? [['system mark', 's'], ['show', 'universe'], ['universe mark', 's']]
      : [['system mark', 's'], ['show', 'system'], ['system mark', 's']], JSON.stringify(second));
  }
});

test('route: a planet rebuild that falls back to its system takes the click that waited on it along, and marks the ship there', async () => {
  const { app, window, steps } = mapPage({ view: 'planet', drawn: [], onMap: ['s'] });
  window.AU.getPlanet = async () => null; // main has no such planet now
  window.AU.getSystem = async () => ({ project: { id: 'p' }, planets: [], beltDensity: 0 });
  app.rebuildRoute({ view: 'planet', projectId: 'p', planetName: 'src' });
  app.showShipOnMap('s');
  await turns();
  assert.deepEqual(steps, [['planet mark', 's'], ['show', 'system'], ['system mark', 's']]);
});

test('route: what waited on a rebuild runs in a task of its own when the next rebuild only shows the universe, after its caller has finished', () => {
  const tasks = [];
  const { app } = mapPage({ view: 'system', tasks });
  let ran = 0;
  app.rebuildRoute({ view: 'universe', projectId: null, planetName: null }, () => { ran++; });
  assert.deepEqual([ran, tasks.length], [0, 1], 'not inside the seek that called it');
  tasks[0]();
  assert.equal(ran, 1);
  // A route begun before that task runs (an event applied by the caller opened one) drops it.
  app.rebuildRoute({ view: 'universe', projectId: null, planetName: null }, () => { ran++; });
  app.beginRoute();
  tasks[1]();
  assert.equal(ran, 1, 'the newer route wins');
});
