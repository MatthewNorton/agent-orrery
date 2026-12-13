'use strict';

// The system view (src/renderer/scene/system/view.js) building its first planets through the real
// planets part, and its planets' size each frame. Babylon, the helpers that draw and the other parts
// are stand-ins that accept anything; the worlds part's makeWorld is the one thing that can fail.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');
const { anything } = require('./support/scene-fakes');

// Opens the system view on `planets`; a planet named in `failing` has no world. Its scene runs its
// frame on `frame()`, and has its own camera until a test gives it another.
function openSystem(planets, failing = []) {
  const window = { AUR_POLISH: anything() }, logged = [], asked = [], disposed = [], globes = {}, frames = [], glare = [];
  const camera = { name: 'scam' };
  const light = { x: 0, y: 0, z: 0 };
  let shared = null; // the view's state its parts share
  runRenderer('util.js', { window, document: {} });
  const real = Object.assign(window.AUR, { views: {}, log: (...args) => logged.push(args.join(' ')) });
  const none = () => ({});
  const accepting = { get: (target, key) => (key in target ? target[key] : (target[key] = anything())) };
  real.sceneParts = {
    system: {
      exhaust: none, focus: none, belt: () => ({ rotation: { y: 0 } }),
      ships: (view) => { shared = view; return { buildShip() {}, animateShips() {}, update() {} }; },
      worlds: () => ({
        makeWorld(name) {
          asked.push(name);
          if (failing.includes(name)) throw new Error('no globe');
          const globe = { name, position: {}, rotation: { y: 0 }, scale: 1, scaling: { setAll(value) { globe.scale = value; } } };
          return { spec: { cls: 'rocky' }, globe: (globes[name] = globe), update() {}, dispose: () => disposed.push(name) };
        },
        prefetchDetail() {}, worldStats() {}, worldLight: light,
        sunFx: new Proxy({ setGlare: (share) => glare.push(share) }, accepting),
      }),
    },
  };
  // What util.js does not define (the Babylon-facing helpers) accepts anything.
  window.AUR = new Proxy(real, accepting);
  const scene = new Proxy({ activeCamera: camera, onBeforeRenderObservable: { add: (fn) => frames.push(fn) } }, accepting);
  const BABYLON = new Proxy({
    Scene: function Scene() { return scene; },
    MeshBuilder: { CreateSphere: () => new Proxy({ rotation: { y: 0 } }, accepting) }, // the sun, which spins
  }, accepting);
  real.viewCamera = () => camera;
  runRenderer('scene/system/planets.js', { window, BABYLON });
  runRenderer('scene/system/view.js', { window, BABYLON });
  const engine = { getRenderingCanvas: () => ({ style: {} }), getDeltaTime: () => 1000 / 60 };
  const data = { projectId: 'p', system: { project: { id: 'p', seed: 1, totalBytes: 0 }, planets: planets.map((name) => ({ name, key: name, files: 1 })) } };
  const ctx = { store: { ships: new Map() }, quality: { sky: 1 }, orbitRings: true, shown: () => '1', openPlanet() {} };
  const view = real.views.system(engine, data, ctx);
  const frame = () => { for (const fn of frames) fn(); };
  return { view, logged, asked, disposed, globes, scene, camera, light, frame, glare, planets: shared.planets };
}

test('system view: a planet that cannot be built at first does not stop the view or the planets after it', () => {
  const { view, logged, asked, disposed } = openSystem(['src', 'bad', 'docs'], ['bad']);
  assert.ok(view.scene, 'the view opens');
  assert.deepEqual([asked, disposed, logged], [['src', 'bad', 'docs'], [], ['planet not drawn bad no globe']]);
  assert.equal(view.systemData.planets.length, 3, 'the system is as it was read; the next refetch tries the planet again');
});

test('system view: a travel flies at the sun, the close-up, to and from the universe, and at a planet, lit from the sun, to and from its own view', () => {
  const { view, globes, light } = openSystem(['src', 'docs']);
  const ask = (route) => view.travelAnchor({ projectId: null, planetName: null, ...route });
  const [sun, docs] = [ask({ view: 'universe' }), ask({ view: 'planet', projectId: 'p', planetName: 'docs' })];
  assert.deepEqual([Boolean(sun.mesh), sun.mesh === globes.src, Boolean(sun.light), sun.kind, sun.closeUp], [true, false, false, 'sun', true]);
  assert.deepEqual([docs.mesh === globes.docs, docs.light === light, docs.kind, Boolean(docs.closeUp)], [true, true, 'world', false]);
  assert.deepEqual([ask({ view: 'planet', projectId: 'p', planetName: 'lib' }), ask({ view: 'planet', projectId: 'q', planetName: 'src' }),
    ask({ view: 'system', projectId: 'p' }), ask({ view: 'system', projectId: 'q' })], [null, null, null, null]);
});

test('system view: flying at a planet, the sun and its glare dim as the travel speeds up, the planet view drawing neither; they are whole at rest and flying at the sun', () => {
  const { view, glare } = openSystem(['src']);
  const fade = (level) => { view.setTravelFade(level); return glare.at(-1); };
  view.travelAnchor({ view: 'planet', projectId: 'p', planetName: 'src' });
  const atPlanet = [0.5, 0.75].map(fade);
  const atRest = fade(0);
  view.travelAnchor({ view: 'universe', projectId: null, planetName: null });
  assert.deepEqual([atPlanet, atRest, fade(0.75)], [[0.5, 0.25], 1, 1]);
});

test('system view: a planet a travel flies at is at its full size from the ask, and keeps it while a travel\'s camera draws the system', () => {
  // Asked as the system is left for the planet, or as it is booked on Back: either way the travel's
  // camera then has the scene, and a build or a ship's arrival may pulse the planet meanwhile.
  for (const start of ['pulsing', 'appearing']) {
    const { view, globes, scene, camera, frame, planets } = openSystem(['src', 'docs']);
    const [src, docs] = [planets.get('src'), planets.get('docs')];
    if (start === 'pulsing') src.pulseUntil = performance.now() + 600;
    else src.appear = 0.01;
    frame();
    const before = globes.src.scale;
    view.travelAnchor({ view: 'planet', projectId: 'p', planetName: 'src' });
    const asked = [globes.src.scale, src.appear, src.pulseUntil];
    scene.activeCamera = { name: 'travel-camera' };
    src.pulseUntil = docs.pulseUntil = performance.now() + 600;
    const held = [];
    for (let i = 0; i < 10; i++) {
      frame();
      held.push(globes.src.scale);
    }
    const others = globes.docs.scale;
    scene.activeCamera = camera;
    frame();
    assert.deepEqual([before !== 1, asked, held.every((scale) => scale === 1), others > 1, globes.src.scale > 1],
      [true, [1, 1, 0], true, true, true], start);
  }
});
