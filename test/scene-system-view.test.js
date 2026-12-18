'use strict';

// The system view (src/renderer/scene/system/view.js) building its first planets through the real
// planets part, and its planets' size each frame; a ship's log route through the real route part. Babylon, the helpers that draw and the other parts
// are stand-ins that accept anything; the worlds part's makeWorld is the one thing that can fail.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');
const { accepting, anything, travelCamera } = require('./support/scene-fakes');

// Opens the system view on `planets`; a planet named in `failing` has no world. Its scene runs its
// frame on `frame()`, and has its own camera until a test gives it another.
function openSystem(planets, failing = [], buildingFolders) {
  const window = { AUR_POLISH: anything() }, logged = [], asked = [], disposed = [], globes = {}, frames = [], glare = [], lines = [];
  const marked = []; // what the ships part's markShip and the focus part's focusShip were asked, in order
  const camera = { name: 'scam', alpha: -1.57, beta: 0.92, radius: 50 }; // as the view opens it
  const light = { x: 0, y: 0, z: 0 };
  let shared = null; // the view's state its parts share
  runRenderer('util.js', { window, document: {} });
  const real = Object.assign(window.AUR, { views: {}, log: (...args) => logged.push(args.join(' ')) });
  const none = () => ({});
  const common = { AUR: new Proxy({}, accepting) };
  runRenderer('scene/common.js', { window: common, document: {}, BABYLON: anything() });
  real.travelDraws = common.AUR.travelDraws;
  real.stillCamera = common.AUR.stillCamera;
  real.unitsPerPixel = common.AUR.unitsPerPixel;
  real.sceneParts = {
    system: {
      exhaust: none, belt: () => ({ rotation: { y: 0 } }),
      focus: () => ({ focusShip: (id) => marked.push(['focus', id]) > 0 }),
      ships: (view) => {
        shared = view;
        return { buildShip() {}, animateShips() {}, update() {}, markShip: (id) => marked.push(['mark', id]) > 0 };
      },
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
  // The pointer over the planet `pointed` at, or none.
  let pointed = null;
  const pointers = [];
  const scene = new Proxy({
    activeCamera: camera, onBeforeRenderObservable: { add: (fn) => frames.push(fn) }, onPointerObservable: { add: (fn) => pointers.push(fn) },
    pick: () => (pointed ? { hit: true, pickedMesh: { metadata: { planetName: pointed, isPlanet: true } } } : null),
  }, accepting);
  const BABYLON = new Proxy({
    Scene: function Scene() { return scene; },
    // A route's line: the strip written into its vertex buffer each frame, and whether it was disposed.
    Mesh: function Mesh() {
      const line = { frames: [], dispose() { line.disposed = true; },
        getVertexBuffer: () => ({ updateDirectly(data) { line.frames.push(Array.from(data)); } }) };
      return lines[lines.push(line) - 1];
    },
    VertexData: function VertexData() { return { applyToMesh() {} }; },
    // A route's badges, laid out as Babylon GUI does: with a width.
    GUI: new Proxy({}, { get: () => function Control() { return new Proxy({ widthInPixels: 30 }, accepting); } }),
    MeshBuilder: {
      CreateSphere: () => new Proxy({ rotation: { y: 0 } }, accepting), // the sun, which spins
    },
  }, accepting);
  real.viewCamera = () => camera;
  real.guiLayer = () => new Proxy({ getSize: () => ({ width: 1800, height: 1000 }) }, accepting);
  // A planet's place on its orbit is its angle, so a frame's motion shows.
  real.orbitPoint = (angle, radius, y, out) => Object.assign(out, { x: angle, y, z: radius });
  runRenderer('scene/system/planets.js', { window, BABYLON });
  real.unlitMaterial = (scene, name, color, alpha) => ({ name, alpha });
  runRenderer('scene/system/route.js', { window, BABYLON });
  runRenderer('scene/system/view.js', { window, BABYLON });
  const engine = { getRenderingCanvas: () => ({ style: {}, clientHeight: 1000 }), getDeltaTime: () => 1000 / 60 };
  const data = { projectId: 'p', system: { project: { id: 'p', seed: 1, totalBytes: 0 }, planets: planets.map((name) => ({ name, key: name, files: 1 })) } };
  const ctx = { store: { ships: new Map() }, quality: { sky: 1 }, orbitRings: true, shown: () => '1', buildingFolders, openPlanet() {} };
  const view = real.views.system(engine, data, ctx);
  const frame = () => { for (const fn of frames) fn(); };
  const hover = (name) => {
    pointed = name;
    for (const fn of pointers) fn({ type: BABYLON.PointerEventTypes.POINTERMOVE });
  };
  return { view, logged, asked, disposed, globes, scene, camera, light, frame, glare, hover, marked, shared, lines, planets: shared.planets };
}

test('the active folder keeps its label on hover exit, then moves it on the first edit in a new folder', () => {
  let key = 'docs';
  const { view, planets, hover, shared } = openSystem(['src', 'lib', 'test', 'docs'], [],
    project => new Set(project === 'p' && key ? [key] : []));
  const docs = planets.get('docs').label;
  hover('docs');
  hover(null);
  assert.deepEqual([docs.isVisible, docs.text], [true, 'docs · Building']);
  key = 'migrations';
  view.update([{ type: 'build', project: 'p', key, isNew: true }]);
  assert.deepEqual([docs.isVisible, docs.text], [false, 'docs']);
  // The system fetch returns after the original event was already processed.
  const { label } = shared.buildPlanet({ name: key, key, files: 1 }, 4);
  shared.showWork();
  assert.deepEqual([label.isVisible, label.text], [true, 'migrations · Building']);
  key = null;
  view.update([{ type: 'ship-departed', shipId: 's' }]);
  assert.deepEqual([label.isVisible, label.text], [false, 'migrations']);
});

test('system view: its opening distance and tilt come back at once, at the opening angle or turned about a point, with no drift left over', () => {
  const { camera, shared } = openSystem(['src']);
  const moved = { alpha: 2, beta: 0.3, radius: 19, inertialAlphaOffset: 0.4, inertialBetaOffset: 0.1, inertialRadiusOffset: 3, inertialPanningX: 2, inertialPanningY: -1 };
  const pose = () => Object.keys(moved).map((k) => Math.round(camera[k] * 1000) / 1000);
  Object.assign(camera, moved);
  const tried = [];
  // A point on the +z side (1.571 from +x): the opening angle, the point beyond the sun, then before it, which holds.
  assert.equal(shared.frameHomeIf({ getAbsolutePosition: () => ({ x: 0, z: 5 }) }, () => tried.push(pose().slice(0, 3)) === 3), true);
  assert.deepEqual([tried, pose()], [[[-1.57, 0.92, 50], [4.712, 0.92, 50], [1.571, 0.92, 50]], [1.571, 0.92, 50, 0, 0, 0, 0, 0]]);
});

test('system view: a framing that leaves the point out of view is not kept: the camera goes back where it was', () => {
  const { camera, shared } = openSystem(['src']);
  const moved = { alpha: 2, beta: 0.3, radius: 19, inertialAlphaOffset: 0.4, inertialBetaOffset: 0.1, inertialRadiusOffset: 3 };
  Object.assign(camera, moved);
  assert.equal(shared.frameHomeIf({ getAbsolutePosition: () => ({ x: 5, z: 0 }) }, () => false), false);
  assert.deepEqual(Object.keys(moved).map((k) => camera[k]), Object.values(moved));
});

test('system view: a Fleet row\'s mark is the ships part\'s, and following a ship takes it off first', () => {
  const { view, marked } = openSystem(['src']);
  assert.equal(view.markShip('s'), true);
  assert.equal(view.focusShip('s', { exterior: true }), true);
  assert.deepEqual(marked, [['mark', 's'], ['mark', null], ['focus', 's']]);
});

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
  assert.deepEqual([Boolean(sun.mesh), sun.mesh === globes.src, Object.keys(sun).sort(), sun.closeUp], [true, false, ['closeUp', 'mesh'], true]);
  assert.deepEqual([docs.mesh === globes.docs, docs.light === light, Object.keys(docs).sort()], [true, true, ['light', 'mesh']]);
  assert.deepEqual([ask({ view: 'planet', projectId: 'p', planetName: 'lib' }), ask({ view: 'planet', projectId: 'q', planetName: 'src' }),
    ask({ view: 'system', projectId: 'p' }), ask({ view: 'system', projectId: 'q' })], [null, null, null, null]);
});

test('system view: flying at a planet, the sun and its glare dim as the travel speeds up, the planet view drawing neither; they are whole at rest and flying at the sun', () => {
  const { view, glare } = openSystem(['src']);
  const fade = (level) => { view.setTravelFade(level); return glare.at(-1); };
  view.travelAnchor({ view: 'planet', projectId: 'p', planetName: 'src' });
  const atPlanet = [0.5, 0.75].map(fade);
  const atRest = fade(0);
  fade(0.75);
  // Asked about the sun, the glare is whole again at once, and a travel at the sun leaves it so.
  view.travelAnchor({ view: 'universe', projectId: null, planetName: null });
  const [asked, set] = [glare.at(-1), glare.length];
  [0.75, 0].forEach(fade);
  view.travelAnchor({ view: 'universe', projectId: null, planetName: null });
  assert.deepEqual([atPlanet, atRest, asked, glare.length - set], [[0.5, 0.25], 1, 1, 0]);
});

test('system view: a planet a travel flies at is at its full size from the ask, and keeps it, without its pulse, while a travel\'s camera draws the system', () => {
  // Asked as the system is left for the planet, or as it is booked on Back: either way the travel's
  // camera then has the scene, and a build or a ship's arrival may pulse the planet meanwhile.
  for (const start of ['pulsing', 'appearing']) {
    const { view, globes, scene, camera, frame, planets } = openSystem(['src', 'docs']);
    const [src, docs] = [planets.get('src'), planets.get('docs')];
    if (start === 'pulsing') src.pulseUntil = performance.now() + 600;
    else src.appear = 0.01;
    frame();
    const before = globes.src.scale;
    const fields = [src.appear, src.pulseUntil];
    view.travelAnchor({ view: 'planet', projectId: 'p', planetName: 'src' });
    const asked = [globes.src.scale, src.appear, src.pulseUntil];
    scene.activeCamera = travelCamera();
    src.pulseUntil = docs.pulseUntil = performance.now() + 600;
    const held = [];
    for (let i = 0; i < 10; i++) {
      frame();
      held.push(globes.src.scale);
    }
    const others = globes.docs.scale;
    scene.activeCamera = camera;
    frame();
    // Its own camera back, it grows in and pulses as it would have: past full size if it was whole,
    // still short of it if it was growing in.
    const after = start === 'pulsing' ? globes.src.scale > 1 : globes.src.scale > held.length * 1.6 / 60 && globes.src.scale < 1;
    assert.deepEqual([before !== 1, asked, held.every((scale) => scale === 1), others > 1, after],
      [true, [1, ...fields], true, true, true], start);
  }
});

test('system view: a ship\'s log row lights its planet by key, label up and one pulse, and gives the light back when let go', () => {
  // The three heaviest planets keep their labels up anyway; web and test show theirs on hover alone.
  const { view, planets, hover } = openSystem(['src', 'docs', 'lib', 'web', 'test']);
  const shown = () => [...planets.values()].filter((p) => p.label.isVisible).map((p) => p.name);
  const before = shown();
  const lit = view.markPlanet('web', 'web');
  const web = planets.get('web');
  const pulsing = web.pulseUntil > performance.now();
  const onWeb = shown();
  // The pointer crossing the lit planet leaves its label up; crossing another takes that one's back.
  hover('web');
  hover('test');
  hover(null);
  const afterHover = shown();
  // Another planet takes the light; one that is up anyway keeps its label as the light moves on.
  view.markPlanet('test', 'test');
  const onTest = shown();
  view.markPlanet('src', 'src');
  const onSrc = shown();
  const missing = view.markPlanet('gone', 'gone');
  const afterMissing = shown();
  // A planet under the pointer keeps its label as the light leaves it.
  view.markPlanet('test', 'test');
  hover('test');
  view.markPlanet(null);
  const underPointer = shown();
  hover(null);
  assert.deepEqual([before, lit, pulsing, onWeb, afterHover, onTest, onSrc, missing, afterMissing, underPointer, shown()], [
    ['src', 'docs', 'lib'], true, true, ['src', 'docs', 'lib', 'web'], ['src', 'docs', 'lib', 'web'], ['src', 'docs', 'lib', 'test'],
    ['src', 'docs', 'lib'], false, ['src', 'docs', 'lib'], ['src', 'docs', 'lib', 'test'], ['src', 'docs', 'lib'],
  ]);
});

test('system view: a planet asked about for a travel that then cuts keeps its pulse and its growing in', () => {
  for (const start of ['pulsing', 'appearing']) {
    const { view, globes, frame, planets } = openSystem(['src']);
    const src = planets.get('src');
    if (start === 'pulsing') src.pulseUntil = performance.now() + 600;
    else src.appear = 0.01;
    frame();
    const before = globes.src.scale;
    view.travelAnchor({ view: 'planet', projectId: 'p', planetName: 'src' }); // its own camera keeps the scene
    frame();
    const drawn = globes.src.scale;
    assert.deepEqual([before !== 1, start === 'pulsing' ? drawn > 1 : drawn > before && drawn < 1], [true, true], start);
  }
});

test('system view: a ship\'s log route is drawn through its planets, follows them after they move each frame, and goes when cleared', () => {
  const { view, frame, lines, planets, camera } = openSystem(['src', 'docs']);
  Object.assign(camera, { globalPosition: { x: 0, y: 40, z: -60 }, fov: 0.8, getDirectionToRef: (axis, ref) => Object.assign(ref, { x: 1, y: 0, z: 0 }) });
  assert.equal(view.showRoute([{ key: 'docs', planet: 'docs' }, { key: 'lib', planet: 'lib' }, { key: 'src', planet: 'src' }], '#d97757', 1), 2);
  frame();
  const [docs, src] = [planets.get('docs'), planets.get('src')];
  // The strip's two vertices at each end straddle the planet, where it is this frame, after it moved.
  const strip = lines[0].frames[0];
  const middle = (at) => [0, 1, 2].map((k) => (strip[at + k] + strip[at + 3 + k]) / 2);
  const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-3);
  assert.equal(lines[0].frames.length, 1);
  assert.ok(near(middle(0), [docs.a, 0, docs.r]) && near(middle(strip.length - 6), [src.a, 0, src.r]), 'from docs to src');
  view.showRoute([{ key: 'src', planet: 'src' }, { key: 'docs', planet: 'docs' }], '#d97757', 1);
  assert.deepEqual([lines.length, lines[0].disposed], [2, true], 'one route at a time');
  // Left on a camera travel, the line fades with the badges, and a route drawn then is as faded.
  view.setTravelFade(0.75);
  assert.equal(lines[1].material.alpha, 0.9 * 0.25);
  view.setTravelFade(0);
  assert.equal(lines[1].material.alpha, 0.9);
  view.clearRoute();
  frame();
  assert.deepEqual([lines[1].disposed, lines[1].frames], [true, []]);
  view.setTravelFade(0.5);
  view.showRoute([{ key: 'src', planet: 'src' }, { key: 'docs', planet: 'docs' }], '#d97757', 1);
  assert.equal(lines[2].material.alpha, 0.9 * 0.5);
});
