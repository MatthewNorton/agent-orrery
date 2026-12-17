'use strict';

// The helpers the views share (src/renderer/scene/common.js): AUR.buildView, which app/boot.js
// builds every view through, and the views built through it. The engine keeps its scenes as Babylon's does.

const assert = require('node:assert/strict');
const test = require('node:test');
const { fakeDocument, fakeElement } = require('./support/fake-dom');
const { readRenderer, runRenderer } = require('./support/renderer-source');
const { assertNoDisposeErrors, fakeScene, loadView, travelCamera } = require('./support/scene-fakes');

function loadCommon() {
  const window = {}, logged = [], hullsReleased = [];
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    log: (...args) => logged.push(args.join(' ')),
    ships: { dispose: (scene) => hullsReleased.push(scene.name) },
  });
  runRenderer('scene/common.js', { window, document: {} });
  const engine = { scenes: [] };
  // A scene as `new BABYLON.Scene(engine)` leaves it: listed by its engine until it is disposed.
  const makeScene = (name, stuck = false) => {
    const scene = {
      name,
      dispose() {
        if (stuck) throw new Error('stuck');
        engine.scenes.splice(engine.scenes.indexOf(scene), 1);
      },
    };
    engine.scenes.push(scene);
    return scene;
  };
  const shown = () => engine.scenes.map((scene) => scene.name);
  return { AUR: window.AUR, engine, makeScene, shown, logged, hullsReleased };
}

test('buildView: a view is what its factory returns, and the scenes already there stay', () => {
  const { AUR, engine, makeScene, shown } = loadCommon();
  makeScene('universe'); // the view being replaced, disposed later by its owner
  const view = AUR.buildView((...args) => ({ scene: makeScene('system'), args }), engine, 'data', 'ctx');
  assert.deepEqual([view.args, shown()], [[engine, 'data', 'ctx'], ['universe', 'system']]);
});

test('buildView: a factory that throws leaves no scene behind', () => {
  const { AUR, engine, makeScene, shown, logged, hullsReleased } = loadCommon();
  makeScene('universe');
  const failing = () => {
    makeScene('system'); // its sky, sun and half its planets are in it by now
    throw new Error('no planet');
  };
  assert.throws(() => AUR.buildView(failing, engine, {}, {}), /no planet/);
  assert.deepEqual([shown(), hullsReleased, logged], [['universe'], ['system'], []], 'the half-built scene went, hull materials included');
});

test('buildView: a half-built scene that will not go is logged, and the build\'s own error is the one thrown', () => {
  const { AUR, engine, makeScene, shown, logged } = loadCommon();
  const failing = () => {
    makeScene('stuck', true);
    makeScene('system');
    throw new Error('no planet');
  };
  assert.throws(() => AUR.buildView(failing, engine, {}, {}), /no planet/);
  assert.deepEqual([shown(), logged], [['stuck'], ['half-built scene not removed: stuck']]);
});

test('buildView: app/boot.js builds every view through it', () => {
  const boot = readRenderer('app/boot.js');
  assert.ok(boot.includes('AUR.buildView(factory, S.engine, data, makeCtx())'));
  assert.ok(!/\bfactory\(/.test(boot), 'no view factory is called bare');
});

// The universe view with its label part, and stand-ins for its other parts; `failAt` names the part
// that throws once a label layout is due.
function loadUniverse(failAt = null) {
  let labels = null;
  const loaded = loadView('scene/universe/view.js', {
    partFiles: ['scene/universe/labels.js'],
    parts: (sceneParts) => {
      const real = sceneParts.universe.labels;
      const stand = { glyphs: { refreshRecencyRanks() {} }, galaxies: { rebuildGalaxyLayout() {} }, stars: {}, ships: {}, stats: {} };
      sceneParts.universe.labels = (view) => (labels = real(view));
      for (const [name, part] of Object.entries(stand)) {
        sceneParts.universe[name] = () => {
          labels.markLabelLayoutDirty(); // a label layout is due
          if (name === failAt) throw new Error('no ' + name);
          return part;
        };
      }
    },
  });
  const ctx = { store: { projects: new Map(), ships: new Map() }, quality: {} };
  return { ...loaded, build: () => loaded.AUR.buildView(loaded.AUR.views.universe, loaded.engine, {}, ctx) };
}

// The planet view of a world whose maps are never made, or whose first map throws with `failing`.
function loadPlanet(failing = false) {
  const world = {
    globe: {}, spec: { cls: 'rocky' }, outerRadius: 7, setSun() {}, setClouds() {}, update() {},
    show() { if (failing) throw new Error('no map'); return new Promise(() => {}); },
  };
  const loaded = loadView('scene/planet/view.js', {
    aur: { worlds: { textures: { SIZES: { high: { detail: 2048 } }, PLACEHOLDER: { planet: 64 } }, createWorld: () => world, worldSpec: () => ({}), moonSpec: () => ({}) } },
  });
  const data = { planet: { name: 'src', project: { id: 'p', seed: 1 } }, projectId: 'p', name: 'src' };
  const ctx = { store: { ships: new Map() }, worldMaps: { open: () => 1 }, quality: { key: 'high', sky: 1024 }, skyLook: 'soft' };
  return { ...loaded, build: () => loaded.AUR.buildView(loaded.AUR.views.planet, loaded.engine, data, ctx) };
}

test('buildView: a universe view that fails leaves nothing of its own on the page or on the clock', () => {
  for (const failAt of ['glyphs', 'stats']) {
    const { engine, document, dialog, timers, build } = loadUniverse(failAt);
    assert.throws(build, new RegExp('no ' + failAt));
    assert.deepEqual([engine.scenes, document.body.children, timers.delays(), dialog.listeners], [[], [], [], 0],
      `no scene, no repository status layer, no label layout timer, no dialog listener (${failAt})`);
    assertNoDisposeErrors(engine);
  }
});

test('a built universe view takes what it put on the page and on the clock along when it is disposed', () => {
  const { engine, document, dialog, timers, build } = loadUniverse();
  const view = build();
  assert.deepEqual([document.body.children.map((el) => el.className), timers.delays(), dialog.listeners], [['universe-vcs-layer'], [16], 1]);
  view.dispose();
  assert.deepEqual([engine.scenes, document.body.children, timers.delays(), dialog.listeners], [[], [], [], 0]);
  assertNoDisposeErrors(engine);
});

test('buildView: a planet view that fails after it holds its scene unready leaves no timer to release it', () => {
  const { engine, timers, made, build } = loadPlanet(true);
  assert.throws(build, /no map/);
  assert.deepEqual([engine.scenes, timers.delays(), made[0].pendingData.size], [[], [], 0]);
  assertNoDisposeErrors(engine);
});

test('a built planet view releases the scene it holds unready when it is disposed', () => {
  const { engine, timers, made, build } = loadPlanet();
  const view = build();
  assert.deepEqual([timers.delays(), made[0].pendingData.size], [[6000], 1], 'held until the detail map is bound');
  view.dispose();
  assert.deepEqual([engine.scenes, timers.delays(), made[0].pendingData.size], [[], [], 0]);
  assertNoDisposeErrors(engine);
});

test('the stand-in scene disposes as Babylon 9.36 does: once, and past an observer that throws, whose error it keeps', () => {
  const engine = { scenes: [] };
  const [first, other] = [fakeScene(engine), fakeScene(engine)];
  const ran = [];
  first.onDisposeObservable.add(() => { ran.push('throws'); throw new Error('observer failed'); });
  first.onDisposeObservable.add(() => ran.push('after'));
  first.dispose();
  first.dispose();
  // The error is not thrown and the observers after it are skipped; the scene leaves the list once.
  assert.deepEqual([ran, engine.scenes], [['throws'], [other]]);
  assert.deepEqual(engine.disposeErrors.map((error) => error.message), ['observer failed']);
  assert.throws(() => assertNoDisposeErrors(engine), /a dispose observer threw/);
});

test('disposeView: the scene goes, and what was tied to it, also when a step before it throws', () => {
  const { AUR } = loadCommon();
  const engine = { scenes: [], getRenderingCanvas: () => ({ style: {} }) };
  for (const stuck of ['gui', 'hulls']) {
    const scene = fakeScene(engine);
    let tied = 0;
    scene.onDisposeObservable.addOnce(() => tied++);
    const gui = { dispose() { if (stuck === 'gui') throw new Error('stuck gui'); } };
    AUR.ships.dispose = () => { if (stuck === 'hulls') throw new Error('stuck hulls'); };
    assert.throws(() => AUR.disposeView(scene, gui), new RegExp('stuck ' + stuck), 'the error is still thrown');
    assert.deepEqual([engine.scenes, tied], [[], 1], stuck);
  }
});

test('disposeView: the canvas cursor stays as the view with the pointer set it', () => {
  const { AUR } = loadCommon();
  const canvas = { style: { cursor: 'pointer' } }; // a planet hovered in the view shown
  const engine = { scenes: [], getRenderingCanvas: () => canvas };
  AUR.disposeView(fakeScene(engine), { dispose() {} }); // a view whose scene let the pointer go before
  assert.equal(canvas.style.cursor, 'pointer');
});

test('chromeBounds: given the room the panels take, it measures only the top bar and keeps the gap from each edge', () => {
  const document = fakeDocument(['topbar', 'rail-left', 'sidebar', 'history-bar']);
  const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  document.getElementById('topbar').getBoundingClientRect = () => box(0, 0, 1186, 48);
  // Live rails and a timeline elsewhere than the room says; only the live form may see them.
  document.getElementById('rail-left').getBoundingClientRect = () => box(12, 60, 572, 608);
  document.getElementById('sidebar').getBoundingClientRect = () => box(355, 60, 1174, 608);
  document.getElementById('history-bar').getBoundingClientRect = () => box(12, 560, 1174, 612);
  const window = {};
  runRenderer('util.js', { window, document, getComputedStyle: () => ({ display: 'block' }) });
  runRenderer('scene/common.js', { window, document });
  const canvas = { clientWidth: 1186, clientHeight: 684 };
  assert.deepEqual(window.AUR.chromeBounds(canvas, { left: 308, right: 324, bottom: 64 }),
    { x: 316, y: 56, width: 1186 - 324 - 8 - 316, height: 684 - 64 - 8 - 56 });
  assert.deepEqual(window.AUR.chromeBounds(canvas), { x: 580, y: 56, width: 1, height: 552 - 56 }, 'the live form');
});

test('meshInView: a mesh is in view inside the chrome, the inset in from its edges, and in front of the camera', () => {
  const BABYLON = require('babylonjs');
  const engine = new BABYLON.NullEngine({ renderWidth: 800, renderHeight: 400, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
  const scene = new BABYLON.Scene(engine);
  const camera = new BABYLON.FreeCamera('cam', new BABYLON.Vector3(0, 0, -10), scene);
  camera.setTarget(BABYLON.Vector3.Zero());
  const document = fakeDocument(['sidebar']);
  // The sidebar covers the right quarter of a canvas half the render size.
  document.getElementById('sidebar').getBoundingClientRect = () => ({ left: 300, right: 400, top: 0, bottom: 200, width: 100, height: 200 });
  const window = {};
  runRenderer('util.js', { window, document, getComputedStyle: () => ({ display: 'block' }) });
  runRenderer('scene/common.js', { window, document, BABYLON });
  const canvas = { clientWidth: 400, clientHeight: 200 };
  const mesh = new BABYLON.TransformNode('ship', scene);
  // At 10 units off, a screen pixel of this 400 px wide canvas (fov 0.8, 2:1) is about 0.042 units.
  const inView = (x, y = 0, z = 0, inset = undefined) => {
    mesh.position.set(x, y, z);
    return window.AUR.meshInView(camera, canvas, mesh, inset);
  };
  try {
    assert.equal(inView(0), true, 'the middle');
    assert.equal(inView(2.6), true, 'left of the sidebar, more than the inset from it');
    assert.equal(inView(3.6), false, 'clear of the sidebar, but within the inset of it');
    assert.equal(inView(4.4), false, 'under the sidebar');
    assert.equal(inView(2.6, 0, 0, 80), false, 'within a larger inset of the sidebar');
    assert.equal(inView(0, 4.6), false, 'off the top');
    assert.equal(inView(0, 0, -20), false, 'behind the camera');
  } finally {
    engine.dispose();
  }
});
// AUR.shipMark of a ship called `name` on a stand-in scene and GUI layer, on a clock the test sets,
// with reduced motion when `still`. `mesh.gone` disposes the ship's mesh. The frame and the label
// read back what was set on them.
function markOn({ still = false, name = 'Alpha' } = {}) {
  const clock = { at: 0, now: () => clock.at };
  const window = { matchMedia: () => ({ matches: still }) };
  const control = () => ({
    disposed: false, children: [],
    dispose() { this.disposed = true; }, linkWithMesh(mesh) { this.linked = mesh; }, addControl(child) { this.children.push(child); },
  });
  const labels = [];
  const Control = { HORIZONTAL_ALIGNMENT_LEFT: 'left', HORIZONTAL_ALIGNMENT_RIGHT: 'right', VERTICAL_ALIGNMENT_TOP: 'top', VERTICAL_ALIGNMENT_BOTTOM: 'bottom' };
  const BABYLON = { GUI: { Control, Rectangle: function Rectangle() { return control(); } } };
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    isNodeDisposed: (node) => Boolean(node.gone),
    label: (gui, text, opts) => labels[labels.push({ ...control(), text, offsetY: opts.offsetY, linked: opts.mesh }) - 1],
  });
  runRenderer('scene/common.js', { window, document: {}, BABYLON, performance: clock });
  const engine = { scenes: [] };
  const scene = fakeScene(engine);
  const own = { name: 'ucam' };
  scene.activeCamera = own;
  const added = [];
  const gui = { addControl: (c) => added.push(c) };
  const mesh = { name: 'ship' };
  const dispose = window.AUR.shipMark(scene, gui, mesh, name);
  const frame = added[0];
  const round = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
  // The frame and the label as they are drawn at `ms`: [size, alpha, the label's alpha], or 'gone'.
  const at = (ms) => {
    clock.at = ms;
    scene.frame();
    return frame.disposed ? 'gone' : [round(frame.widthInPixels), round(frame.alpha), round(labels[0] && labels[0].alpha)];
  };
  return { scene, own, frame, labels, mesh, at, dispose };
}

test('shipMark: corner brackets and the ship\'s name show from the view\'s own camera, close in once, hold, fade and go', () => {
  const m = markOn();
  const corners = m.frame.children.map((arm) => [arm.horizontalAlignment, arm.verticalAlignment, arm.widthInPixels, arm.heightInPixels].join(' '));
  assert.deepEqual(corners, ['left top 8 1.5', 'left top 1.5 8', 'left bottom 8 1.5', 'left bottom 1.5 8',
    'right top 8 1.5', 'right top 1.5 8', 'right bottom 8 1.5', 'right bottom 1.5 8'], 'two arms in each corner');
  assert.deepEqual([m.frame.linked === m.mesh, m.frame.isHitTestVisible, m.labels.map((l) => [l.text, l.offsetY, l.linked === m.mesh])],
    [true, false, [['Alpha', 28, true]]]);
  m.scene.activeCamera = travelCamera();
  const travel = [m.at(0), m.at(2000)];
  m.scene.activeCamera = m.own;
  assert.deepEqual(travel, [[74.8, 0, 0], [74.8, 0, 0]], 'hidden while a travel\'s camera draws the map');
  // Its clock starts at 5000, the first frame of the view's own camera.
  assert.deepEqual([m.at(5000), m.at(5450), m.at(8500), m.at(8900)],
    [[74.8, 0.9, 0.9], [34, 0.9, 0.9], [34, 0.9, 0.9], [34, 0.45, 0.45]], 'from 2.2 times its size, closed in, held, halfway faded');
  assert.deepEqual([m.at(9300), m.labels[0].disposed], ['gone', true]);
});

test('shipMark: under reduced motion it holds still at its size and goes at once', () => {
  const m = markOn({ still: true });
  assert.deepEqual([m.at(0), m.at(300), m.at(3499), m.at(3500)], [[34, 0.9, 0.9], [34, 0.9, 0.9], [34, 0.9, 0.9], 'gone']);
});

test('shipMark: it goes with its ship\'s mesh, or when disposed, and a second dispose does nothing', () => {
  const m = markOn();
  m.at(100);
  m.mesh.gone = true;
  assert.equal(m.at(200), 'gone');
  const n = markOn({ name: null });
  assert.equal(n.labels.length, 0, 'no name, no label');
  n.dispose();
  assert.doesNotThrow(n.dispose);
  assert.equal(n.at(100), 'gone');
});
