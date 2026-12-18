'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { runRenderer } = require('./support/renderer-source');
const { load, atRest } = require('./support/travel-app');

// Actual route, store, orbit and travel rigs. Only the worksite geometry stands in.
async function system(options) {
  const page = await load(options);
  const { window, app, state, document } = page;
  const env = { window, BABYLON, document, queueMicrotask };
  window.AUR.living = require('../src/renderer/settlement/layout');
  runRenderer('app/store.js', env);
  runRenderer('app/surface.js', env);
  runRenderer('scene/planet/landing.js', env);
  window.AUR.sceneParts.planet.markers = (_scene, ctx, pd, radius, snapshot) => {
    page.select = id => ctx.landOnBuild(pd, id, {
      ...snapshot(), point: new BABYLON.Vector3(1, 0, -Math.sqrt(radius ** 2 - 1)),
    });
    return { fade() {}, resize() {}, update() {} };
  };
  state.playback = { mode: 'live' };
  const plots = [['src/old.js', 3]];
  page.answerPlanetWith((id, name) => ({ project: { id, seed: 7 }, name, key: name, builds: 3, resources: [],
    settlement: { plots: structuredClone(plots), through: 0, overflow: 0, limit: 84 } }));
  app.surfaceView = (engine, data) => {
    const scene = new BABYLON.Scene(engine);
    const camera = new BABYLON.ArcRotateCamera('survey', -1.8, .89, 95, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(null, true);
    const ground = BABYLON.MeshBuilder.CreateGround('regolith', { width: 678, height: 678 }, scene);
    ground.isReady = () => true;
    return {
      scene, shipId: data.shipId, planetData: data.planet, update() {}, setTravelFade() {},
      leaveSurface: () => app.returnToOrbit(data.planet, data.orbit),
      travelAnchor: () => ({ mesh: ground, closeUp: true }),
      dispose: () => scene.dispose(),
    };
  };
  let seq = 0;
  page.edit = (key, shipId = 's', project = 'p') => {
    const ev = { type: 'build', project, shipId, key, bucket: key, file: key + '/old.js', seq: ++seq };
    app.applyEvent(ev);
    state.activeView.update([ev]);
  };
  await page.walk(['system']);
  return page;
}

test('active folders keep the globe until a marker is chosen, then fly to that lot and back', async () => {
  const page = await system({ settings: true, reduced: true });
  const { app, state } = page;
  app.setCameraTravel('always');
  page.edit('src');
  await page.walk(['planet']);
  const camera = state.activeScene.activeCamera;
  assert.equal(camera.name, 'pcam');
  camera.alpha += .21;
  camera.beta = 1.12;
  camera.radius = 18;
  const planet = app.activePlanetData();
  for (const inward of [true, false]) {
    if (inward) page.select('s');
    else state.activeView.leaveSurface();
    const trip = state.travel.trip;
    assert.ok(trip?.next);
    assert.equal(trip.route.landing, true);
    assert.equal(trip.leg.anchor.name, inward ? 'planet' : 'regolith');
    assert.equal(trip.next.anchor.name, inward ? 'regolith' : 'planet');
    const phases = new Set();
    page.framesWhile(() => state.travel.trip, () => {
      phases.add(trip.phase);
      const eye = trip.leg.rig.camera.position;
      assert.ok(Number.isFinite(eye.length()));
      if (!trip.leg.closeUp) assert.ok(eye.length() > 6, 'camera stays outside the globe');
    });
    assert.ok(phases.has('depart') && phases.has('arrive'));
    await atRest(page);
    assert.equal(state.activeScene.activeCamera.name, inward ? 'survey' : 'pcam');
    assert.ok(state.activeScene.activeCamera.inputs.attachedToElement);
    assert.equal(app.activePlanetData(), planet);
    assert.deepEqual(page.logged, []);
  }
  for (const key of ['alpha', 'beta', 'radius']) assert.equal(state.activeScene.activeCamera[key], camera[key]);
});

test('an arriving edit never navigates, and only a matching current ship can initiate descent', async () => {
  const page = await system();
  const { app, state } = page;
  page.edit('docs');
  await page.walk(['planet']);
  page.edit('src', 's', 'q');
  page.edit('docs');
  page.select('s');
  assert.equal(state.travel.trip, null);
  const pd = app.activePlanetData();
  page.edit('src');
  page.frame(3);
  await page.turns();
  assert.equal(state.activeScene.activeCamera.name, 'pcam');
  assert.equal(state.travel.trip, null);
  assert.equal(pd.settlement.plots[0][1], 4);
  app.applyEvent({ type: 'ship-spawned', ship: { id: 's2', project: 'p', name: 'Agent two' } });
  page.edit('src', 's2');
  assert.deepEqual(Array.from(app.folderBuilds('p', 'src'), b => b.ship.id), ['s', 's2']);
  page.select('s');
  assert.ok(state.travel.trip?.next);
  page.frame(10);
  app.endTravel();
  await atRest(page);
  assert.equal(app.activePlanetData(), pd);
  assert.equal(state.activeScene.activeCamera.name, 'survey');
  assert.equal(state.activeView.shipId, 's');
});

test('a delayed replacement snapshot cannot be cancelled by returning to the old orbit', async () => {
  const page = await system({ reduced: true });
  const { app, state } = page;
  page.edit('src');
  await app.goPlanet('p', 'src');
  state.replayTransitionPending = true;
  page.select('s');
  assert.equal(state.activeScene.activeCamera.name, 'pcam');
  state.replayTransitionPending = false;
  page.select('s');
  const old = app.activePlanetData();
  const release = page.holdAnswers();
  state.playback.mode = 'replay';
  state.streamEpoch++;
  const opening = app.rebuildRoute({ ...state.current });
  const request = state.routeRequestGeneration;
  state.activeView.leaveSurface();
  page.edit('src');
  assert.equal(old.settlement.through, 0);
  assert.equal(state.routeRequestGeneration, request);
  state.playback.mode = 'live';
  state.activeView.leaveSurface();
  assert.equal(state.routeRequestGeneration, request);
  release();
  await opening;
  assert.notEqual(app.activePlanetData(), old);
  assert.equal(state.activeScene.activeCamera.name, 'pcam');
});

test('a new turn can build before the previous done attention clears at the end of a poll', async () => {
  const page = await system({ reduced: true });
  const { app } = page;
  const ship = { id: 's', project: 'p', turnOutcome: 'running', attention: 'done' };
  app.applyEvent({ type: 'ship-updated', ship });
  page.edit('src');
  assert.equal(app.folderBuild('p', 'src'), null);
  app.applyEvent({ type: 'ship-updated', ship: { ...ship, attention: null } });
  assert.equal(app.folderBuild('p', 'src').ship.id, 's');
});

test('last folder follows each ship and clears on completion, departure or a new stream', async () => {
  const page = await system({ reduced: true });
  const { app, state } = page;
  const ship = { id: 's2', project: 'p', name: 'Agent two' };
  app.applyEvent({ type: 'ship-spawned', ship });
  page.edit('src');
  page.edit('docs', 's2');
  assert.equal(app.folderBuild('p', 'src').ship.id, 's');
  await app.goPlanet('p', 'src');
  assert.equal(state.travel.trip, null);
  assert.equal(state.activeScene.activeCamera.name, 'pcam');
  page.select('s');
  assert.equal(state.travel.trip, null);
  assert.equal(state.activeScene.activeCamera.name, 'survey');
  page.edit('docs');
  assert.equal(app.folderBuild('p', 'src'), null);
  app.applyEvent({ type: 'ship-departed', shipId: 's' });
  assert.equal(app.folderBuild('p', 'docs').ship.id, 's2');
  assert.deepEqual([...app.buildingFolders('p')], ['docs']);
  assert.equal(app.buildingFolders('q').size, 0);
  app.applyEvent({ type: 'ship-updated', ship: { ...ship, attention: 'done' } });
  assert.equal(app.folderBuild('p', 'docs'), null);
  assert.equal(app.buildingFolders('p').size, 0);
  app.applyEvent({ type: 'ship-updated', ship });
  page.edit('src', 's2');
  app.applyEvent({ type: 'ship-updated', ship: { ...ship, project: 'q' } });
  app.applyEvent({ type: 'ship-updated', ship });
  assert.equal(app.folderBuild('p', 'src'), null);
  page.edit('src', 's2');
  app.applyEvent({ type: 'ship-updated', ship: { ...ship, turnOutcome: 'aborted' } });
  const lot = app.activePlanetData().settlement.plots[0];
  const before = lot[1];
  page.edit('src', 's2');
  assert.equal(lot[1], before + 1);
  app.applyEvent({ type: 'ship-updated', ship: { ...ship, turnOutcome: 'running' } });
  assert.equal(app.folderBuild('p', 'src'), null);
  page.edit('src', 's2');
  page.edit('../private', 's2');
  assert.equal(app.folderBuild('p', 'src'), null);
  assert.equal(app.folderBuild('p', '../private'), null);
  page.edit('src', 's2');
  state.playback.mode = 'replay';
  assert.equal(app.buildingFolders('p').size, 0);
  assert.equal(app.folderBuild('p', 'src'), null);
  state.playback.mode = 'live';
  app.seedStore({ ships: [ship] });
  assert.equal(app.folderBuild('p', 'src'), null);
});
