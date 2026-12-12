'use strict';

// src/renderer/app/travel.js (test/support/travel-app.js): every way a camera travel ends early or
// waits, and what it leaves: one scene, the view's own camera with its pointer, no effect.

const assert = require('node:assert/strict');
const test = require('node:test');
const { BABYLON, FRAME, load, atRest, settledState } = require('./support/travel-app');

test('travel: a system whose data has not come by the wait ends the travel still, then opens as a cut; one with none falls back as a cut', async () => {
  const page = await load();
  let release;
  page.answerWith((id) => new Promise((resolve) => { release = () => resolve({ project: { id }, planets: [] }); }));
  const universe = page.views[0];
  const framed = [universe.camera.alpha, universe.camera.beta, universe.camera.radius, universe.camera.target.clone()];
  page.app.goSystem('p');
  page.frame(30);
  page.waitOut();
  assert.deepEqual([Boolean(page.state.travel.trip), settledState(page).view, universe.scene.activeCamera === universe.camera], [false, 'universe', true]);
  // The universe's own camera never moved, so the view still takes it for untouched and frames itself.
  assert.deepEqual([universe.camera.alpha, universe.camera.beta, universe.camera.radius, universe.camera.target], framed);
  release();
  await page.turns();
  page.frame();
  assert.deepEqual([settledState(page).view, Boolean(page.state.travel.trip), page.engine.scenes.length, page.views[1].fades], ['system', false, 1, []]);
  await atRest(page);

  page.answerWith(() => null);
  page.app.goUniverse();
  await page.turns();
  await atRest(page);
  page.app.goSystem('q');
  await page.turns();
  await atRest(page);
  assert.equal(settledState(page).view, 'universe');
  assert.deepEqual(page.logged, ['no system data for q']);
});

test('travel: a view built but never drawn ends the travel at the wait, as a cut', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.views[1].scene.render = () => { throw new Error('no frame'); };
  page.frame(60); // past START_BY: a view never drawn does not start the clock
  assert.equal(page.state.travel.trip.phase, 'wait');
  page.waitOut();
  page.views[1].scene.render = BABYLON.Scene.prototype.render;
  await atRest(page);
  assert.deepEqual([settledState(page).view, settledState(page).pointer], ['system', true]);
});

// Frames from the travel's start to its swap; NaN if it has not started 2 s after the click.
function framesToSwap(page) {
  for (let i = 0; i < 120 && page.state.travel.trip.phase === 'wait'; i++) page.frame();
  if (page.state.travel.trip.phase === 'wait') return NaN;
  let frames = 0;
  while (page.shown() !== page.state.activeScene && frames < 600) { page.frame(); frames++; }
  return frames;
}

test('travel: a new view not ready to draw holds the swap a second at most', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.views[1].ready = false;
  const frames = framesToSwap(page);
  assert.ok(frames * FRAME >= 1000 * (0.55 + 1) - FRAME && frames * FRAME <= 1000 * 1.6, `${frames} frames`);
  await atRest(page);
  assert.equal(settledState(page).view, 'system');
});

test('travel: a streak not yet compiled, so on no camera, holds the swap a second at most and still goes with its scene', async () => {
  const page = await load({ compiled: false });
  page.app.goSystem('p');
  await page.turns();
  page.frame();
  assert.equal(page.engine.postProcesses.length, 2, 'one for each scene');
  const frames = framesToSwap(page);
  assert.ok(frames * FRAME >= 1000 * (0.55 + 1) - FRAME && frames * FRAME <= 1000 * 1.6, `${frames} frames`);
  await atRest(page);
});

test('travel: a view that throws as it is built, an error in a frame, or a lost WebGL context leaves one scene at its own framing', async () => {
  // Going in: the route falls back to the universe as it does without travel.
  {
    const page = await load();
    page.failBuilding('system');
    page.app.goSystem('p');
    await page.turns();
    await atRest(page, 'in');
    assert.deepEqual([settledState(page).view, page.logged], ['universe', ['view build failed: system boom']]);
  }
  // Going out: the system stays as it was.
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    await atRest(page);
    const before = settledState(page);
    page.failBuilding('universe');
    page.app.goUniverse();
    await atRest(page, 'out');
    assert.deepEqual(settledState(page), before);
    assert.deepEqual(page.logged, ['view build failed: universe boom']);
  }
  // An error in the travel's frame ends it, rather than leave the view without its camera and pointer.
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(3);
    page.state.travel.trip.leg.anchor.getAbsolutePosition = () => { throw new Error('gone'); };
    page.frame();
    await atRest(page, 'error');
    assert.deepEqual([settledState(page).view, settledState(page).pointer, page.logged], ['system', true, ['camera travel stopped: Error: gone']]);
  }
  // The context lost while waiting for the build or while both scenes are alive: the travel ends at once.
  for (const built of [false, true]) {
    const page = await load();
    page.app.goSystem('p');
    if (built) await page.turns();
    page.frame(5);
    page.engine.onContextLostObservable.notifyObservers(page.engine);
    assert.equal(Boolean(page.state.travel.trip), false, `built ${built}`);
    await page.turns();
    await atRest(page, `built ${built}`);
    const now = settledState(page);
    assert.deepEqual([now.view, now.pointer, now.effects], ['system', true, 0], `built ${built}`);
  }
});

test('travel: a travel that throws as it starts or as it books the new view opens the route as a cut, the camera and pointer where they were', async () => {
  for (const where of ['depart', 'first rig', 'second rig']) {
    const page = await load();
    const universe = page.views[0];
    if (where === 'depart') page.state.activeView.travelAnchor = () => { throw new Error('no anchor'); };
    else {
      let rigs = 0;
      const real = page.rig();
      page.rig((...args) => { if (++rigs === (where === 'first rig' ? 1 : 2)) throw new Error('no rig'); return real(...args); });
    }
    page.app.goSystem('p');
    await page.turns();
    assert.deepEqual(universe.left, [true, true], `${where}: the universe went with the cut, its own camera and pointer back`);
    await atRest(page, where);
    const now = settledState(page);
    assert.deepEqual([now.view, now.pointer, now.effects, page.logged], ['system', true, 0, [`camera travel failed: Error: ${where === 'depart' ? 'no anchor' : 'no rig'}`]], where);
  }
});

test('travel: the scene left disposed by anything but the travel ends it, and the new view is drawn at rest', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(5);
  page.shown().dispose();
  assert.equal(Boolean(page.state.travel.trip), false);
  await atRest(page);
  const now = settledState(page);
  assert.deepEqual([now.view, now.pointer, now.effects], ['system', true, 0]);
});

test('travel: a route rebuilt (a replay seek, a new stream), a step to a planet and agent focus end a travel at once', async () => {
  for (const phase of ['wait', 'depart', 'arrive']) {
    const page = await load();
    page.app.goSystem('p');
    if (phase !== 'wait') await page.turns();
    page.frame({ wait: 0, depart: 3, arrive: 50 }[phase]);
    page.state.routeRequestGeneration++;
    page.state.streamEpoch = 2;
    page.app.rebuildRoute({ view: 'system', projectId: 'p', planetName: null });
    assert.equal(Boolean(page.state.travel.trip), false, phase);
    await page.turns();
    await atRest(page, phase);
    const now = settledState(page);
    assert.deepEqual([now.view, now.pointer, now.effects], ['system', true, 0], phase);
  }
  // A step to a planet: a cut (here to no planet, so back to the system).
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(50);
    Object.assign(page.app, { requestPlanetSystem: async () => null });
    page.app.goPlanet('p', 'src');
    assert.equal(Boolean(page.state.travel.trip), false);
    await page.turns();
    await atRest(page);
    assert.deepEqual([settledState(page).view, settledState(page).pointer, page.logged.at(-1)], ['system', true, 'no planet data for p src']);
  }
  // A ship of the system the travel arrives in: focus finds no travel holding the camera.
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(50);
    page.app.enterAgentFocus('s');
    assert.equal(Boolean(page.state.travel.trip), false);
    await page.turns();
    await atRest(page);
    assert.deepEqual([settledState(page).view, settledState(page).pointer], ['system', true]);
  }
});

test('travel: Esc, a resize and a camera taken mid-travel each leave the view as a cut would', async () => {
  // Esc ends the travel at once: built or not, the view shown is at rest.
  for (const built of [false, true]) {
    const page = await load();
    page.app.goSystem('p');
    if (built) await page.turns();
    page.frame(5);
    page.document.fire('keydown', { key: 'Escape' });
    assert.equal(Boolean(page.state.travel.trip), false, `built ${built}`);
    await page.turns();
    await atRest(page, `built ${built}`);
    const now = settledState(page);
    assert.deepEqual([now.view, now.pointer, now.effects], ['system', true, 0], `built ${built}`);
  }
  // A resize while arriving: the travel ends at the view's new framing.
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    await atRest(page);
    page.app.goUniverse();
    await page.turns();
    page.frame(30);
    page.state.activeView.resize();
    await atRest(page);
    assert.equal(settledState(page).pose[2], 200);
  }
  // Something else takes the scene's camera mid-travel: the travel lets it (a guard; routes end a travel first).
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(50);
    const scene = page.state.activeScene;
    scene.activeCamera = new BABYLON.TargetCamera('ship-focus-camera', new BABYLON.Vector3(0, 5, -20), scene);
    page.frame();
    await page.turns();
    assert.deepEqual([Boolean(page.state.travel.trip), scene.activeCamera.name, scene.cameras.map((c) => c.name), page.engine.scenes.length],
      [false, 'ship-focus-camera', ['system-camera', 'ship-focus-camera'], 1]);
  }
});
