'use strict';

// src/renderer/app/travel.js (test/support/travel-app.js): every way a camera travel ends early or
// waits, and what it leaves: one scene, the view's own camera with its pointer, no effect.

const assert = require('node:assert/strict');
const test = require('node:test');
const { BABYLON, FRAME, load, atRest, settledState } = require('./support/travel-app');
const M = require('../src/renderer/travel-math.js');

// The frames that end one frame short of the wait, and the few more that pass it.
const UNDER_WAIT = Math.floor(M.WAIT * 1000 / FRAME) - 1;
const PAST_WAIT = 3;

test('travel: a system whose data has not come by the wait ends the travel still, then opens as a cut; one with none falls back as a cut', async () => {
  const page = await load();
  let release;
  page.answerWith((id) => new Promise((resolve) => { release = () => resolve({ project: { id }, planets: [] }); }));
  const universe = page.views[0];
  const framed = [universe.camera.alpha, universe.camera.beta, universe.camera.radius, universe.camera.target.clone()];
  page.app.goSystem('p');
  page.frame(UNDER_WAIT);
  page.waitDue();
  const held = Boolean(page.state.travel.trip);
  page.frame(PAST_WAIT);
  page.waitDue();
  assert.deepEqual([held, Boolean(page.state.travel.trip), settledState(page).view, universe.scene.activeCamera === universe.camera], [true, false, 'universe', true]);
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

test('travel: a view built but never drawn ends the travel at the wait, as a cut, and each scene that throws is logged', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.views[1].scene.render = () => { throw new Error('no frame'); };
  const undrawn = 60; // frames, past START_BY: a view never drawn does not start the clock
  page.frame(undrawn);
  assert.equal(page.state.travel.trip.phase, 'wait');
  page.views[0].scene.render = () => { throw new Error('no map'); };
  page.frame(UNDER_WAIT - undrawn);
  page.waitDue();
  assert.equal(page.state.travel.trip.phase, 'wait', 'held until the wait is over');
  page.frame(PAST_WAIT);
  page.waitDue();
  assert.equal(page.state.travel.trip, null);
  page.views[1].scene.render = BABYLON.Scene.prototype.render;
  await atRest(page);
  assert.deepEqual([settledState(page).view, settledState(page).pointer, page.logged], ['system', true, ['frame failed: Error: no frame', 'frame failed: Error: no map']]);
});

test('travel: a scene that throws each frame before the travel runs in it, once the clock runs, ends the travel by its timer, at rest; one ended otherwise takes its timer', async () => {
  for (const phase of ['depart', 'arrive']) {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(phase === 'depart' ? 5 : 50);
    assert.equal(page.state.travel.trip.phase, phase);
    const scene = page.state.travel.trip.leg.scene; // the scene whose frame runs the travel
    scene.render = () => { throw new TypeError('no frame'); };
    // Its timer runs from the travel's last frame: it holds until the wait is over, and ends the travel then.
    page.frame(UNDER_WAIT);
    page.waitDue();
    const held = Boolean(page.state.travel.trip);
    page.frame(PAST_WAIT);
    page.waitDue();
    const ended = !page.state.travel.trip;
    scene.render = BABYLON.Scene.prototype.render;
    await atRest(page, phase);
    const now = settledState(page);
    assert.deepEqual([held, ended, now.view, now.pointer, now.cameras, now.effects], [true, true, 'system', true, ['system-camera'], 0], phase);
  }
  // A travel ended any other way takes its timer with it.
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(5);
  const armed = page.queued();
  page.app.endTravel();
  assert.deepEqual([armed, page.queued()], [1, 0]);
  await atRest(page);
});

test('travel: a travel whose frames each take longer than its clock steps, but come within the wait of each other, runs to its own end', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(5);
  const trip = page.state.travel.trip;
  assert.equal(trip.phase, 'depart');
  const ms = 300; // each frame's wall time: more than the clock's step, less than the wait
  let frames = 0;
  for (; page.state.travel.trip && frames < 100; frames++) {
    page.frame(1, ms);
    page.waitDue(); // its timers due by now
  }
  // Its whole run takes over 2.6 s of wall time, longer than its clock can run into a system.
  assert.deepEqual([ms > M.MAX_STEP * 1000, ms < M.WAIT * 1000, frames * ms > 2600, trip.phase, trip.t - trip.start >= trip.course.d],
    [true, true, true, 'arrive', true]);
  await atRest(page);
});

test('travel: a scene that throws each frame logs its error once, again when the error changes, and five at most', async () => {
  const page = await load();
  let message = 'same';
  page.views[0].scene.render = () => { throw new Error(message); };
  page.frame(60);
  const once = page.logged.length;
  message = 'other';
  page.frame(10);
  const twice = page.logged.length;
  let flood = 0;
  page.views[0].scene.render = () => { throw new Error(`flood ${flood++}`); };
  page.frame(60);
  assert.deepEqual([once, twice, page.logged.length, page.logged[1], page.logged[4]],
    [1, 2, 5, 'frame failed: Error: other', 'frame failed: Error: flood 2']);
});

test('travel: a frame error is logged by its name and message, cut where it names a path and at a fixed length', async () => {
  const page = await load();
  const errors = [new Error('Unable to load C:\\Users\\alice\\orrery\\sky.webp'), new TypeError('Failed to fetch file:///C:/Users/alice/x.glb'),
    new Error('ENOENT: no such file, open:/home/alice/state.json'), new Error('Shared at \\\\server\\alice\\x'), new Error('x'.repeat(500))];
  for (const error of errors) {
    page.views[0].scene.render = () => { throw error; };
    page.frame();
  }
  assert.deepEqual([...page.logged.slice(0, 4), page.logged[4].length], ['frame failed: Error: Unable to load (path)', 'frame failed: TypeError: Failed to fetch (path)',
    'frame failed: Error: ENOENT: no such file, open: (path)', 'frame failed: Error: Shared at (path)', 'frame failed: '.length + 200]);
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
  assert.equal(page.engine.postProcesses.length, 3, 'one for each scene, and the one kept');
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

test('travel: a booking that throws partway leaves both views at rest and disposes the one left once', async () => {
  const throws = (message) => () => { throw new Error(message); };
  // Each case: what goes wrong in the old view's leg, then in the new view's, and the lines logged.
  // In the old view's leg: as its rig is placed. In the new view's: as its rig is placed, once the
  // travel's camera has its scene, as its own camera lets go of the pointer, as the travel watches
  // its first frame; after both legs, as the new scene lets go of the pointer, and once both have
  // let go of it. Last, a booking that throws and an undo that throws too: the rest still runs.
  const cases = {
    first: [(rig) => { rig.place = throws('first'); }, null],
    place: [null, (rig) => { rig.place = throws('place'); }],
    taken: [null, (rig, scene, from) => { scene.onActiveCameraChanged.add(() => { if (scene.activeCamera !== from) throw new Error('taken'); }); }],
    pointer: [null, (rig, scene, from) => { from.detachControl = throws('pointer'); }],
    primed: [null, (rig, scene) => { scene.onAfterRenderObservable.addOnce = throws('primed'); }],
    scene: [null, (rig, scene) => { scene.detachControl = throws('scene'); }],
    watch: [null, (rig, scene, from, left) => { left.onBeforeRenderObservable.add = throws('watch'); }],
    undo: [(rig) => { const dispose = rig.dispose; rig.dispose = () => { dispose(); throw new Error('rest'); }; },
      (rig, scene, from, left) => { left.onBeforeRenderObservable.add = throws('undo'); }],
  };
  for (const [name, fails] of Object.entries(cases)) {
    const page = await load();
    const universe = page.views[0];
    const view = page.state.activeView;
    let disposed = 0;
    const dispose = view.dispose;
    view.dispose = () => { disposed++; dispose(); };
    const real = page.rig();
    let [rigs, control] = [0, true]; // whether the new scene has the pointer
    page.rig((scene, from, ...rest) => {
      const rig = real(scene, from, ...rest);
      const fail = fails[rigs++];
      if (rigs === 2) {
        const [detach, attach] = [scene.detachControl, scene.attachControl];
        scene.detachControl = () => { detach.call(scene); control = false; };
        scene.attachControl = (...args) => { attach.apply(scene, args); control = true; };
      }
      if (fail) fail(rig, scene, from, universe.scene);
      return rig;
    });
    page.app.goSystem('p');
    await page.turns();
    await atRest(page, name);
    const now = settledState(page);
    const logged = [...(name === 'undo' ? ['camera travel undo failed: Error: rest'] : []), `camera travel failed: Error: ${name}`];
    assert.deepEqual([disposed, universe.left, now.view, now.camera, now.pointer, control, now.cameras, now.effects, page.logged],
      [1, [true, true], 'system', 'system-camera', true, true, ['system-camera'], 0, logged], name);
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

test('travel: a route that ends a travel builds its view with two scenes alive at most', async () => {
  // Back to the universe before the swap or after it, a jump to another system, focus on its ship
  // and a rebuilt route: the view the travel left goes before the route's view is built.
  for (const [phase, how] of [['depart', 'back'], ['arrive', 'back'], ['arrive', 'jump'], ['arrive', 'focus'], ['arrive', 'rebuild']]) {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(phase === 'depart' ? 5 : 50);
    assert.equal(page.state.travel.trip.phase, phase, how);
    page.state.store.ships.set('t', { id: 't', project: 'q' });
    if (how === 'back') page.app.goUniverse();
    else if (how === 'jump') page.app.jumpToProject('q');
    else if (how === 'focus') page.app.enterAgentFocus('t');
    else page.app.rebuildRoute({ view: 'universe', projectId: null, planetName: null });
    await page.turns();
    assert.deepEqual([page.views.length, page.views[2].alive], [3, 2], `${phase} ${how}`);
  }
});

test('travel: a route rebuilt (a replay seek, a new stream), a planet gone when its data comes and agent focus end a travel', async () => {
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
  // A planet gone by the time its data comes: the travel ends where it stands, and the system opens again as a cut.
  {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(50);
    page.answerPlanetWith(() => null);
    page.app.goPlanet('p', 'src');
    assert.equal(page.state.travel.trip.phase, 'wait');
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
  // Esc ends the travel at once: built or not, the view shown is at rest, and no other key handler
  // gets that Esc. With no travel, or while an input method composes, it is not the travel's.
  for (const built of [false, true]) {
    const page = await load();
    page.app.goSystem('p');
    if (built) await page.turns();
    page.frame(5);
    const composing = page.window.fire('keydown', { key: 'Escape', isComposing: true });
    const ended = page.window.fire('keydown', { key: 'Escape' });
    assert.deepEqual([Boolean(page.state.travel.trip), composing.prevented, composing.stopped, ended.prevented, ended.stopped],
      [false, 0, 0, 1, 1], `built ${built}`);
    await page.turns();
    await atRest(page, `built ${built}`);
    const now = settledState(page);
    const after = page.window.fire('keydown', { key: 'Escape' });
    assert.deepEqual([now.view, now.pointer, now.effects, after.prevented, after.stopped], ['system', true, 0, 0, 0], `built ${built}`);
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
