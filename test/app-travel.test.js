'use strict';

// src/renderer/app/travel.js (test/support/travel-app.js): the next view is built and drawn before
// the camera moves, the camera hands the object it flies at from one scene to the next, and each
// view is left as a cut would leave it; the Settings choice and the test hold decide whether it travels.

const assert = require('node:assert/strict');
const test = require('node:test');
const { BABYLON, FRAME, KEY, REAL, load, atRest, settledState, flight, apart } = require('./support/travel-app');
const M = require('../src/renderer/travel-math.js');

// The universe, a system, back to the universe.
async function roundTrip(page) {
  const steps = [];
  page.app.goSystem('p');
  await page.turns();
  await atRest(page);
  steps.push(settledState(page));
  page.app.goUniverse();
  await page.turns();
  await atRest(page);
  steps.push(settledState(page));
  return steps;
}

test('travel: a system and back again end where the cuts end, with one scene, the view camera and its pointer', async () => {
  const travelled = await load();
  const cut = await load({ stored: 'never' });
  const [there, back] = await roundTrip(travelled);
  assert.deepEqual(await roundTrip(cut), [there, back]);
  assert.deepEqual([there.view, there.scenes, there.camera, there.pointer, there.effects, there.cameras, there.trip],
    ['system', 1, 'system-camera', true, 0, ['system-camera'], false]);
  assert.deepEqual([back.view, back.scenes, back.camera, back.cameras], ['universe', 1, 'universe-camera', ['universe-camera']]);
  assert.deepEqual([travelled.logged, cut.logged], [[], []]);
});

test('travel: the view left goes once the travel is over, not at its swap', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  const universe = page.views[0];
  while (page.shown() === universe.scene) page.frame();
  page.frame(3);
  await page.turns();
  const arriving = [Boolean(page.state.travel.trip), universe.scene.isDisposed];
  await atRest(page);
  assert.deepEqual([...arriving, universe.scene.isDisposed], [true, false, true]);
});

// Babylon frees a shader once the last pass using it goes, as each travel's streaks do at its end.
test('travel: a streak is kept for the graphics tier, never drawn, so each travel\'s streak finds its shader compiled', async () => {
  const page = await load();
  // The shader of the streak drawn now, once the travel has started.
  const shader = async (go) => {
    go();
    await page.turns();
    page.frame(3);
    const pass = page.shown().activeCamera._postProcesses.find(Boolean);
    await atRest(page);
    return pass.getEffect();
  };
  await shader(() => page.app.goSystem('p'));
  const kept = page.state.travel.streak.pass;
  const second = await shader(() => page.app.goUniverse());
  page.state.renderQuality.key = 'low';
  await shader(() => page.app.goSystem('p'));
  assert.deepEqual([second === kept.getEffect(), page.engine.postProcesses.includes(kept), page.engine.postProcesses.length, page.state.travel.streak.tier],
    [true, false, 1, 'low']);
});

test('travel: the object flown at keeps its size and place on screen across the swap, and the camera its speed', async () => {
  // From the universe; then, each from the end of the one before: out of a system, to a planet on its orbit, back to the system.
  const ways = { in: [], out: ['in'], planet: ['in'], back: ['in', 'planet'] };
  const routes = { in: (app) => app.goSystem('p'), out: (app) => app.goUniverse(), planet: (app) => app.goPlanet('p', 'src'), back: (app) => app.goSystem('p') };
  for (const [go, path] of Object.entries(ways)) {
    const page = await load();
    for (const step of path) {
      routes[step](page.app);
      await page.turns();
      await atRest(page);
    }
    routes[go](page.app);
    await page.turns();
    const seen = flight(page);
    const frames = seen.length;
    assert.ok(frames > 30 && frames <= Math.ceil(1.4 * 60) + 2, `${go}: ${frames} frames`);
    const swap = seen.findIndex((one, i) => i > 0 && one.scene !== seen[i - 1].scene);
    assert.ok(swap > 0, `${go}: the scene swaps`);
    const [before, after] = [seen[swap - 1], seen[swap]];
    // On screen it grows or shrinks across the swap by as much as in the next frame.
    const growth = Math.log(after.pixels / before.pixels) - Math.log(seen[swap + 1].pixels / after.pixels);
    assert.ok(Math.abs(growth) < 0.01, `${go}: ${before.pixels} px, ${after.pixels} px, ${seen[swap + 1].pixels} px`);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 2, `${go}: at ${before.x},${before.y} then ${after.x},${after.y}`);
    // A world lit in both views is lit from the same way in the camera's frame, its pole points the
    // same way, and it shows the camera the same face.
    if (before.light) {
      const turns = [apart(before.light, after.light), apart(before.pole, after.pole), Math.abs(M.nearestAngle(0, after.face - before.face))];
      assert.ok(Math.max(...turns) < 0.01, `${go}: the light, the pole and the face turn ${turns}`);
    }
    // The camera keeps the view's heading and pitch up to the swap; flying in to a planet, it has
    // turned to the planet view's own by then.
    const left = go === 'planet' ? after.left : before.left;
    assert.ok(Math.max(...left.map(Math.abs)) < 0.02, `${go}: ${left} left to turn`);
    // Into a system or a planet on the timing in, out of them on the timing out.
    assert.equal(seen[frames - 1].planned, (go === 'in' || go === 'planet' ? M.TIMING.in : M.TIMING.out).total, go);
    // The size on screen changes by about as much from the last frame of one scene to the first of
    // the next as in the frames on either side.
    const step = (i) => seen[i].lnDistance - seen[i - 1].lnDistance;
    const around = (step(swap - 1) + step(swap + 1)) / 2;
    assert.ok(Math.abs(step(swap) - around) <= Math.abs(around) * 0.15 + 1e-4, `${go}: steps ${step(swap - 1)}, ${step(swap)}, ${step(swap + 1)}`);
    await atRest(page, go);
  }
});

test('travel: each sun is measured at its true size: turned, or just settled from growing in', async () => {
  const page = await load();
  page.frame(3); // the universe's world matrices, at the roots' grow-in scale
  page.app.goSystem('p');
  await page.turns();
  const radii = [page.state.travel.trip.leg.radius, page.state.travel.trip.next.radius];
  await atRest(page);
  page.app.goUniverse(); // built and booked before it draws a frame
  radii.push(page.state.travel.trip.leg.radius, page.state.travel.trip.next.radius);
  await atRest(page);
  assert.deepEqual(radii.map((radius) => Math.round(radius * 1000) / 1000), [1.65, 4.5, 4.5, 1.65]);
});

test('travel: Back, a sun opened in the universe and a jump to a project each fly', async () => {
  const page = await load();
  const booked = () => Boolean(page.state.travel.trip && page.state.travel.trip.leg);
  const flew = [];
  page.views[0].ctx.openSystem('p');
  await page.turns();
  flew.push(booked());
  await atRest(page);
  page.document.getElementById('back-btn').fire('click');
  flew.push(booked());
  await atRest(page);
  page.app.jumpToProject('q');
  await page.turns();
  flew.push(booked());
  await atRest(page);
  assert.deepEqual([flew, settledState(page).view, settledState(page).projectId], [[true, true, true], 'system', 'q']);
});

test('travel: the camera stays still until the next view is built, drawn under the one shown and ready', async () => {
  const page = await load();
  const universe = page.views[0];
  page.app.goSystem('p');
  page.app.handleSequencedEvents([{ type: 'activity' }], { streamEpoch: 1 });
  page.frame(3);
  assert.deepEqual([page.state.travel.trip.phase, universe.scene.activeCamera === universe.camera, universe.camera.inputs.attachedToElement],
    ['wait', true, true], 'no travel camera before the system is built');
  await page.turns();
  const system = page.views[1];
  assert.deepEqual([page.state.activeScene === system.scene, page.shown() === universe.scene], [true, true], 'built, active, the universe still on top');
  page.app.handleSequencedEvents([{ type: 'build' }], { streamEpoch: 1 });
  assert.deepEqual([universe.batches, system.batches], [[[{ type: 'activity' }]], [[{ type: 'build' }]]]);
  // Ready the frame it is first drawn (under the universe), which is the last still one.
  const rig = universe.scene.activeCamera;
  const start = rig.position.clone();
  let under = 0;
  system.scene.onAfterRenderObservable.add(() => { if (page.shown() !== system.scene) under++; });
  page.frame();
  assert.deepEqual([under, page.state.travel.trip.phase, rig.position.equalsWithEpsilon(start, 1e-9)], [1, 'depart', true]);
  page.frame();
  assert.equal(rig.position.equalsWithEpsilon(start, 1e-9), false, 'moving from the next frame');
  // Ready at once, so it is not drawn under again; the universe drawn until the swap.
  let both = 2;
  while (page.shown() !== system.scene) { page.frame(); both++; }
  await page.turns();
  assert.equal(under, 1);
  assert.ok(both * FRAME <= 1000 * 0.55 + 3 * FRAME, `the universe drawn for ${both} frames`);
  page.app.handleSequencedEvents([{ type: 'ship-spawned' }], { streamEpoch: 1 });
  assert.equal(system.batches.length, 2);
  await atRest(page);
});

test('travel: a view drawn but not ready keeps the camera still until it is ready, or START_BY seconds after its booking', async () => {
  for (const comes of [true, false]) {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    const system = page.views[1];
    system.ready = false; // its sky still loading
    const rig = page.views[0].scene.activeCamera;
    const start = rig.position.clone();
    page.frame(10);
    assert.deepEqual([page.state.travel.trip.phase, rig.position.equalsWithEpsilon(start, 1e-9)], ['wait', true], `drawn, not ready (${comes})`);
    if (comes) {
      system.ready = true;
      page.frame();
      assert.equal(page.state.travel.trip.phase, 'depart', 'starts the frame it is ready');
    } else {
      let frames = 10;
      while (page.state.travel.trip.phase === 'wait' && frames < 200) { page.frame(); frames++; }
      assert.ok(Math.abs(frames * FRAME - 1000 * M.START_BY) <= FRAME, `starts ${frames} frames after its booking`);
      system.ready = true;
    }
    await atRest(page, String(comes));
    assert.deepEqual([settledState(page).view, settledState(page).pointer], ['system', true]);
  }
});

test('travel: a mesh added to the new view while it is not ready yet holds the clock until it is compiled', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  const system = page.views[1];
  system.ready = false;
  page.frame(3);
  const ship = BABYLON.MeshBuilder.CreateBox('ship', { size: 1 }, system.scene);
  let shipReady = false;
  ship.isReady = () => shipReady;
  system.ready = true;
  page.frame(3);
  assert.equal(page.state.travel.trip.phase, 'wait', 'the ship still compiling');
  shipReady = true;
  page.frame();
  assert.equal(page.state.travel.trip.phase, 'depart');
  await atRest(page);
});

test('travel: a new view is drawn under the one shown only until it is ready, and again for a mesh added after', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  const system = page.views[1];
  let under = 0;
  system.scene.onAfterRenderObservable.add(() => { if (page.shown() !== system.scene) under++; });
  system.ready = false;
  page.frame(10);
  assert.equal(under, 10, 'drawn under while its sky loads');
  system.ready = true;
  page.frame(3);
  assert.equal(under, 11, 'drawn under until the frame it is ready in');
  const ship = BABYLON.MeshBuilder.CreateBox('ship', { size: 1 }, system.scene);
  let shipReady = false;
  ship.isReady = () => shipReady;
  page.frame(3);
  assert.equal(under, 13, 'a new mesh: drawn under again from the next frame, while it compiles');
  shipReady = true;
  page.frame(3);
  assert.equal(under, 14);
  await atRest(page);
});

test('travel: a mesh added once the new view is drawn leaves it drawn, and only the new mesh is checked', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(3);
  const next = page.state.travel.trip.next;
  assert.deepEqual([page.state.travel.trip.phase, next.drawn, next.ready], ['depart', true, true]);
  const system = page.views[1].scene;
  const sun = system.getMeshByName('sun');
  let asked = 0; // how often the travel asks the sun, checked before, again
  sun.isReady = (complete) => { if (complete) asked++; return true; }; // Babylon asks too as it draws
  const ship = BABYLON.MeshBuilder.CreateBox('ship', { size: 1 }, system);
  let shipReady = false;
  ship.isReady = () => shipReady;
  page.frame();
  const compiling = [next.drawn, next.ready, asked];
  shipReady = true;
  page.frame();
  assert.deepEqual([...compiling, next.drawn, next.ready, asked], [true, false, 0, true, true, 0]);
  await atRest(page);
});

test('travel: meshes added in the frame another goes are each compiled before the new view is ready', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  const system = page.views[1].scene;
  const dust = BABYLON.MeshBuilder.CreateBox('dust', { size: 1 }, system); // there at the first check
  page.frame(3);
  const next = page.state.travel.trip.next;
  const compiled = { first: false, second: true };
  dust.dispose();
  for (const name of ['first', 'second']) BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, system).isReady = () => compiled[name];
  page.frame(2);
  const waiting = next.ready;
  compiled.first = true;
  page.frame();
  assert.deepEqual([waiting, next.ready], [false, true]);
  await atRest(page);
});

test('travel: a mesh added in the frame another goes, so the count stays, holds the swap until it is compiled', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  const system = page.views[1].scene;
  const dust = BABYLON.MeshBuilder.CreateBox('dust', { size: 1 }, system); // there at the first check
  page.frame(3);
  const trip = page.state.travel.trip;
  const next = trip.next;
  let compiled = false;
  dust.dispose();
  BABYLON.MeshBuilder.CreateBox('ship', { size: 1 }, system).isReady = () => compiled;
  page.frame();
  const waiting = next.ready;
  while (trip.t < M.TIMING.in.swap + 0.2) page.frame(); // past the swap's time, within TIMING.ready
  const held = [trip.phase, next.ready];
  compiled = true;
  page.frame();
  assert.deepEqual([waiting, ...held, trip.phase], [false, 'depart', false, 'arrive']);
  await atRest(page);
});

test('travel: a second navigation before the build, while both scenes are alive or while arriving ends in the view asked last', async () => {
  for (const when of ['waiting', 'overlapping', 'arriving']) {
    const page = await load();
    page.app.goSystem('p');
    if (when !== 'waiting') await page.turns();
    page.frame(when === 'arriving' ? 50 : 5);
    assert.equal(page.state.travel.trip.phase, { waiting: 'wait', overlapping: 'depart', arriving: 'arrive' }[when], when);
    assert.equal(page.engine.scenes.length, when === 'waiting' ? 1 : 2, when); // the view left goes as the travel ends
    page.app.goSystem('q');
    await page.turns();
    await atRest(page, when);
    const now = settledState(page);
    assert.deepEqual([now.view, now.projectId, now.pointer, now.effects, now.cameras], ['system', 'q', true, 0, ['system-camera']], when);
    assert.deepEqual(page.logged, [], when);
  }
});

test('travel: the view flown from and to fade their overlays, and get 0 once their own camera has the scene back', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  await atRest(page);
  const [universe, system] = page.views;
  assert.ok(universe.fades.some(([level, own]) => level > 0.5 && !own), 'the universe faded under the travel camera');
  assert.deepEqual([system.fades[0], system.fades.at(-1)], [[1, false], [0, true]], 'the system: faded once booked, then at rest with its own camera');
  page.app.goUniverse();
  await page.turns();
  page.frame(5);
  page.window.fire('keydown', { key: 'Escape' });
  assert.deepEqual(page.views[2].fades.at(-1), [0, true], 'a travel ended early: the view it went to');
});

test('travel: never, following a system that asks for reduced motion, and in a test run, a navigation is the cut it was', async () => {
  for (const [label, options, hold] of [['never', { stored: 'never' }], ['reduced motion', { reduced: true }], ['test run', {}, true]]) {
    const page = await load(options);
    if (hold) page.app.holdTravel();
    const asked = [];
    const setView = page.app.setView;
    page.app.setView = (...args) => { asked.push(args); return setView(...args); };
    page.app.goSystem('p');
    assert.equal(Boolean(page.state.travel.trip), false, label);
    await page.turns();
    assert.deepEqual(asked.map((args) => [args[0], Boolean(args[2])]), [['system', false]], label);
    const now = settledState(page);
    assert.deepEqual([now.view, now.scenes, now.cameras, page.views[1].fades], ['system', 1, ['system-camera'], []], label);
  }
});

test('travel: each setting against both answers of the system, a stored value that is no choice, and the test hold', async () => {
  const cases = [
    ['system', false, true], ['system', true, false], ['always', false, true], ['always', true, true], ['never', false, false], ['never', true, false],
    [undefined, false, true], [undefined, true, false], ['on', false, true], ['on', true, false], [false, true, false], [7, false, true], [null, true, false],
  ];
  for (const [stored, reduced, travels] of cases) {
    const label = `${JSON.stringify(stored)}, reduced motion ${reduced}`;
    const page = await load({ stored, reduced });
    assert.equal(page.state.travel.mode, REAL.const.TRAVEL_CHOICES.some((c) => c.key === stored) ? stored : 'system', label);
    page.app.goSystem('p');
    assert.equal(Boolean(page.state.travel.trip), travels, label);
    await page.turns();
    await atRest(page, label);
  }
  // A test run's hold beats every choice and writes nothing.
  for (const stored of ['system', 'always', 'never']) {
    const page = await load({ stored });
    page.app.holdTravel();
    page.app.goSystem('p');
    assert.deepEqual([Boolean(page.state.travel.trip), page.saved], [false, []], stored);
  }
});

test('travel: Settings draws the three choices, and a pick is stored and ends a travel it turns off', async () => {
  const page = await load({ settings: true, reduced: true, stored: 'always' });
  const group = page.document.getElementById('camera-travel');
  const value = page.document.getElementById('camera-travel-value');
  const [follow, always, never] = group.children;
  assert.deepEqual(group.children.map((b) => [b.textContent, b.className, b.getAttribute('aria-pressed')]),
    [['Follow system', 'settings-locate', 'false'], ['Always', 'settings-locate', 'true'], ['Never', 'settings-locate', 'false']]);
  assert.equal(value.textContent, 'Always');
  page.app.goSystem('p');
  await page.turns();
  page.frame(5);
  never.fire('click');
  assert.deepEqual([page.state.travel.mode, page.saved, value.textContent, Boolean(page.state.travel.trip)], ['never', [[KEY, 'never']], 'Never', false]);
  await atRest(page);
  follow.fire('click');
  page.app.goUniverse();
  assert.equal(Boolean(page.state.travel.trip), false, 'the system asks for reduced motion');
  always.fire('click');
  assert.deepEqual(group.children.map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false']);
  await atRest(page);
});
