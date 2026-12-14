'use strict';

// The planet view (src/renderer/scene/planet/view.js) under a camera travel (app/travel.js): what it
// gives a travel to fly at, the pose a travel takes it through, and its labels and readiness while a
// travel's camera draws it. Babylon's vectors are its own; the rest of Babylon, the worlds and the
// drawing helpers are stand-ins.

const assert = require('node:assert/strict');
const test = require('node:test');
const { Vector3 } = require('babylonjs');
const { loadView, travelCamera } = require('./support/scene-fakes');

// A planet view of planet src of project p, its detail map never made: each world it makes (the
// globe first, then its moons), its tilt node and its key light.
function loadPlanet() {
  const camera = { name: 'pcam' };
  const gui = { rootContainer: { alpha: 1 }, dispose() {} };
  const worlds = [], nodes = [], lights = [];
  const createWorld = (scene, spec, opts) => {
    const world = { globe: { name: opts.name }, spec: { cls: 'rocky' }, outerRadius: 7, sun: null,
      setSun(at) { world.sun = at; }, setClouds() {}, update() {}, show: () => new Promise(() => {}) };
    worlds.push(world);
    return world;
  };
  const loaded = loadView('scene/planet/view.js', {
    aur: {
      viewCamera: () => camera, guiLayer: () => gui,
      worlds: { textures: { SIZES: { high: { detail: 2048 } }, PLACEHOLDER: { planet: 64 } }, createWorld, worldSpec: () => ({}), moonSpec: () => ({}) },
    },
    babylon: {
      Vector3,
      TransformNode: function TransformNode(name) { Object.assign(this, { name, rotation: { x: 0, y: 0, z: 0 } }); nodes.push(this); },
      DirectionalLight: function DirectionalLight(name, direction) { Object.assign(this, { name, direction }); lights.push(this); },
    },
  });
  const data = { planet: { name: 'src', project: { id: 'p', seed: 1 } }, projectId: 'p', name: 'src' };
  const ctx = { store: { ships: new Map() }, worldMaps: { open: () => 1 }, quality: { key: 'high', sky: 1024 }, skyLook: 'soft' };
  const view = loaded.AUR.buildView(loaded.AUR.views.planet, loaded.engine, data, ctx);
  const scene = loaded.made[0];
  scene.activeCamera = camera;
  return { ...loaded, view, scene, camera, gui, worlds, tilt: nodes.find((node) => node.name === 'planet-tilt'), key: lights.find((light) => light.name === 'key') };
}
const round = (v) => [v.x, v.y, v.z].map((n) => Math.round(n * 1e6) / 1e6);
const unit = (v) => round(v.clone().normalize());

test('planet view: a travel flies at the globe, a lit world and the close-up, to and from its own system, and at nothing else', () => {
  const { view, worlds } = loadPlanet();
  const ask = (route) => view.travelAnchor({ projectId: null, planetName: null, ...route });
  const anchor = ask({ view: 'system', projectId: 'p' });
  const lit = round(worlds[0].sun);
  assert.deepEqual([anchor.mesh === worlds[0].globe, round(anchor.light), Object.keys(anchor).sort(), anchor.closeUp],
    [true, lit, ['closeUp', 'light', 'mesh'], true]);
  // Its light is where the world's stands at rest, and stays there as a travel's pose moves the world's.
  view.setTravelPose(new Vector3(1, 0, 0), 1);
  assert.deepEqual([round(anchor.light), round(ask({ view: 'system', projectId: 'p' }).light), round(worlds[0].sun).join() === lit.join()], [lit, lit, false]);
  assert.deepEqual([ask({ view: 'system', projectId: 'q' }), ask({ view: 'universe' }), ask({ view: 'planet', projectId: 'p', planetName: 'docs' })],
    [null, null, null]);
});

test('planet view: a travel\'s pose takes it from rest to the system\'s, untilted and lit from the light given, its moons and key light with it', () => {
  const { view, worlds, tilt, key } = loadPlanet();
  const sun = worlds[0].sun;
  const rest = [tilt.rotation.z, ...unit(sun)];
  // The system's light, level with the planet, at the heading the planet view's light comes from.
  const light = new Vector3(sun.x, 0, sun.z).normalize();
  const posed = (level) => {
    view.setTravelPose(light, level);
    return [Math.round(tilt.rotation.z * 1e6) / 1e6, ...unit(sun), ...round(key.direction.scale(-1))];
  };
  const [full, half] = [posed(1), posed(0.5)];
  assert.deepEqual(full, [0, ...round(light), ...round(light)], 'the system\'s pose');
  assert.equal(half[0], Math.round(rest[0] / 2 * 1e6) / 1e6, 'half the tilt');
  assert.ok(half[2] > 0 && half[2] < rest[2], `lit from between, ${half[2]} high`);
  view.setTravelPose(null, 0);
  assert.deepEqual([tilt.rotation.z, ...unit(sun)], rest, 'at rest again');
  assert.deepEqual([rest[0], rest[2] > 0.3, worlds.length > 1, worlds.every((world) => world.sun === sun)], [0.35, true, true, true],
    'tilted and lit from above at rest; the globe and its moons share one sun');
});

test('planet view: once a travel\'s camera has its scene, its readiness waits for no detail map; its labels fade with the travel', () => {
  const { view, scene, camera, gui, timers } = loadPlanet();
  const state = () => [gui.rootContainer.alpha, scene.pendingData.size];
  assert.deepEqual(state(), [1, 1], 'held for the detail map, as a cut is');
  view.setTravelFade(1);
  assert.deepEqual(state(), [0, 1], 'a fade alone lifts nothing');
  scene.activeCamera = camera;
  assert.deepEqual(state(), [0, 1], 'its own camera again lifts nothing');
  scene.activeCamera = { name: 'another camera' };
  assert.deepEqual(state(), [0, 1], 'nor does a camera not a travel\'s');
  scene.activeCamera = travelCamera();
  assert.deepEqual([...state(), timers.delays()], [0, 0, []], 'shown as a cut shows it, with the map at hand');
  view.setTravelFade(0.25);
  scene.activeCamera = camera;
  view.setTravelFade(0);
  assert.deepEqual(state(), [1, 0]);
});
