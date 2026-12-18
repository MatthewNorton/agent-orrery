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

test('chromeBounds: the icon rail and either drawer reserve space on the left only', () => {
  const document = fakeDocument(['panel-navigation', 'rail-left', 'sidebar']);
  document.body.classList.add('panel-navigation');
  const window = {};
  runRenderer('util.js', { window, document, getComputedStyle: (el) => ({ display: el.hidden ? 'none' : 'block' }) });
  runRenderer('scene/common.js', { window, document });
  const canvas = { clientWidth: 1280, clientHeight: 720 };
  for (const id of ['panel-navigation', 'rail-left', 'sidebar']) {
    const el = document.getElementById(id);
    el.getBoundingClientRect = () => ({ left: 12, right: id === 'panel-navigation' ? 56 : 420 });
  }
  for (const drawer of [null, 'rail-left', 'sidebar']) {
    for (const id of ['rail-left', 'sidebar']) document.getElementById(id).hidden = id !== drawer;
    const bounds = window.AUR.chromeBounds(canvas);
    assert.equal(bounds.x, drawer ? 428 : 64);
    assert.equal(bounds.x + bounds.width, canvas.clientWidth - 8);
  }
});

test('meshInView, meshUnderChrome: a mesh is in view inside the chrome, the inset in from its edges, and in front of the camera; under the chrome only inside a shown piece of it', () => {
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
  const under = (x, y = 0, z = 0) => {
    mesh.position.set(x, y, z);
    return window.AUR.meshUnderChrome(camera, canvas, mesh);
  };
  try {
    assert.equal(inView(0), true, 'the middle');
    assert.equal(inView(2.6), true, 'left of the sidebar, more than the inset from it');
    assert.equal(inView(3.6), false, 'clear of the sidebar, but within the inset of it');
    assert.equal(inView(4.4), false, 'under the sidebar');
    assert.equal(inView(2.6, 0, 0, 80), false, 'within a larger inset of the sidebar');
    assert.equal(inView(0, 4.6), false, 'off the top');
    assert.equal(inView(0, 0, -20), false, 'behind the camera');
    assert.deepEqual([under(4.4), under(0), under(3.6), under(0, -4), under(0, 0, -20)], [true, false, false, false, false],
      'under the sidebar; not the middle, the inset band beside it, the band by the bottom edge where no timeline is, or behind');
  } finally {
    engine.dispose();
  }
});
// AUR.shipMark of ship Alpha in `tint` on a stand-in scene and GUI layer, on a clock the test sets,
// with reduced motion when `still`, at device scale `scale`. `mesh.gone` disposes the ship's mesh;
// `ups` records each onUp call. The frame (the brackets) and the plate (the pill) read back what was
// set on them; `K` is the mark's AUR.SHIP_MARK.
function markOn({ still = false, scale = 1 } = {}) {
  const clock = { at: 0, now: () => clock.at };
  const window = { matchMedia: () => ({ matches: still }), devicePixelRatio: scale };
  const control = (extra = {}) => ({
    disposed: false, children: [], ...extra,
    dispose() { this.disposed = true; }, linkWithMesh(mesh) { this.linked = mesh; }, addControl(child) { this.children.push(child); },
  });
  const Control = { HORIZONTAL_ALIGNMENT_LEFT: 'left', HORIZONTAL_ALIGNMENT_RIGHT: 'right', VERTICAL_ALIGNMENT_TOP: 'top', VERTICAL_ALIGNMENT_BOTTOM: 'bottom' };
  const BABYLON = { GUI: {
    Control,
    Rectangle: function Rectangle(id) { return control({ id }); },
    TextBlock: function TextBlock(id, text) { return control({ id, text }); },
  } };
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, { isNodeDisposed: (node) => Boolean(node.gone), LABEL_FONTS: { mono: 'mono' } });
  runRenderer('scene/common.js', { window, document: {}, BABYLON, performance: clock });
  const engine = { scenes: [] };
  const scene = fakeScene(engine);
  const own = { name: 'ucam' };
  scene.activeCamera = own;
  const added = [], ups = [];
  const gui = { addControl: (c) => added.push(c) };
  const mesh = { name: 'ship' };
  const dispose = window.AUR.shipMark(scene, gui, mesh, { name: 'Alpha', tint: '#ff7a45', onUp: (up) => ups.push(up) });
  const [frame, plate] = added;
  const round = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
  // The mark as it is drawn at `ms`: [the brackets' size, their alpha, the plate's alpha], or 'gone'.
  const at = (ms) => {
    clock.at = ms;
    scene.frame();
    return frame.disposed ? 'gone' : [round(frame.widthInPixels), round(frame.alpha), round(plate.alpha)];
  };
  return { K: window.AUR.SHIP_MARK, scene, own, added, frame, plate, mesh, ups, at, dispose };
}

test('shipMark: corner brackets close in from far out with an ease-out once the view\'s own camera draws, hold, fade and go', () => {
  const m = markOn();
  const { K } = m;
  const corners = m.frame.children.map((arm) => [arm.horizontalAlignment, arm.verticalAlignment, arm.widthInPixels, arm.heightInPixels].join(' '));
  const arms = (h, v) => [`${h} ${v} ${K.arm} ${K.line}`, `${h} ${v} ${K.line} ${K.arm}`];
  assert.deepEqual(corners, [...arms('left', 'top'), ...arms('left', 'bottom'), ...arms('right', 'top'), ...arms('right', 'bottom')],
    'two arms in each corner');
  assert.deepEqual([m.frame.linked === m.mesh, m.frame.isHitTestVisible], [true, false]);
  const far = K.size * K.from;
  m.scene.activeCamera = travelCamera();
  const travel = [m.at(0), m.at(2000)];
  m.scene.activeCamera = m.own;
  assert.deepEqual(travel, [[far, 0, 0], [far, 0, 0]], 'hidden while a travel\'s camera draws the map');
  // Its clock starts at 5000, the first frame of the view's own camera.
  const sizes = [0, 0.25, 0.5, 0.75, 1].map((share) => m.at(5000 + share * K.closeMs)[0]);
  assert.deepEqual([sizes[0], sizes[4]], [far, K.size], 'from far out onto the ship');
  assert.ok(sizes.every((s, i) => i === 0 || s < sizes[i - 1]), 'closing in all the way');
  assert.ok(sizes[1] < (far + K.size) / 2, 'more than half the way in a quarter of the time: an ease-out');
  assert.deepEqual([m.at(5000 + K.closeMs), m.at(5000 + K.holdMs - 1), m.at(5000 + K.holdMs + K.fadeMs / 2)],
    [[K.size, 1, 1], [K.size, 1, 1], [K.size, 0.5, 0.5]], 'held, then halfway faded');
  assert.deepEqual([m.at(5000 + K.holdMs + K.fadeMs), m.plate.disposed], ['gone', true]);
});

test('shipMark: the brackets and the name\'s pill take the ship\'s provider tint, the name dark on it, both above the layer\'s other controls', () => {
  const m = markOn();
  const { K, plate } = m;
  assert.equal(m.added.length, 2, 'the brackets and the pill');
  assert.deepEqual([...new Set(m.frame.children.map((arm) => arm.background))], ['#ff7a45']);
  const [name] = plate.children;
  assert.deepEqual([plate.background, plate.thickness, name.text, name.color], ['#ff7a45', 0, 'Alpha', '#04060b']);
  assert.deepEqual([plate.linked === m.mesh, plate.linkOffsetY > K.size / 2, plate.isHitTestVisible], [true, true, false]);
  // Every other control on a view's layer keeps the default zIndex, 0.
  assert.deepEqual([m.frame.zIndex > 0, plate.zIndex > 0], [true, true]);
});

test('shipMark: sized in CSS pixels, so at device scale 2 every length is twice the layer\'s pixels it is at 1', () => {
  const lengths = (m) => {
    const [name] = m.plate.children;
    return [m.at(0)[0], m.frame.children[0].widthInPixels, m.frame.children[0].heightInPixels, m.plate.linkOffsetY,
      m.plate.cornerRadius, name.fontSize, name.paddingLeft, name.paddingTop];
  };
  const one = lengths(markOn({ still: true }));
  const two = lengths(markOn({ still: true, scale: 2 }));
  const { K } = markOn();
  assert.deepEqual(one.slice(0, 4).concat(one[5]), [K.size, K.arm, K.line, K.plateY, K.fontSize], 'at scale 1, the numbers as set');
  const twice = (v) => (typeof v === 'string' ? `${parseFloat(v) * 2}px` : v * 2);
  assert.deepEqual(two, one.map(twice));
});

test('shipMark: onUp says up as it is made and down however it goes: its time, its mesh, or a dispose', () => {
  const timed = markOn({ still: true });
  assert.deepEqual(timed.ups, [true]);
  timed.at(0);
  timed.at(timed.K.holdMs);
  assert.deepEqual(timed.ups, [true, false]);
  const meshGone = markOn();
  meshGone.at(100);
  meshGone.mesh.gone = true;
  meshGone.at(200);
  assert.deepEqual(meshGone.ups, [true, false]);
  const disposed = markOn();
  disposed.dispose();
  disposed.dispose();
  assert.deepEqual(disposed.ups, [true, false], 'once');
});

test('shipMark: under reduced motion the brackets and the pill show at once at full size, hold still and go without the fade', () => {
  const m = markOn({ still: true });
  const { K } = m;
  const held = [K.size, 1, 1];
  assert.deepEqual([m.at(0), m.at(300), m.at(K.holdMs - 1), m.at(K.holdMs)], [held, held, held, 'gone']);
  assert.deepEqual([m.plate.children[0].text, m.plate.disposed], ['Alpha', true]);
});

test('shipMark: it goes with its ship\'s mesh, or when disposed, and a second dispose does nothing', () => {
  const m = markOn();
  m.at(100);
  m.mesh.gone = true;
  assert.equal(m.at(200), 'gone');
  const n = markOn();
  n.dispose();
  assert.doesNotThrow(n.dispose);
  assert.equal(n.at(100), 'gone');
});

// AUR.shipMarker over ships a and b, drawn, for a view whose meshes in `outside` are out of view
// until `frameIf` frames them, those in `stuck` even then, and those in `covered` are under the
// chrome once framed. AUR.shipMark records each mark in `steps` with whether it is still
// up, and the framings ('framed', 'put back'); `ups` records each onUp; `ends` ends a mark as its
// own time would.
function markerOn({ outside = [], stuck = [], covered = [] } = {}) {
  const window = {}, steps = [], ups = [], ends = [], camera = { name: 'cam' }, canvas = { name: 'canvas' };
  let framed = null;
  runRenderer('util.js', { window, document: {} });
  runRenderer('scene/common.js', { window, document: {}, BABYLON: {} });
  const ours = (on, at) => on === camera && at === canvas;
  Object.assign(window.AUR, {
    meshInView: (on, at, mesh) => ours(on, at) && !stuck.includes(mesh.name) && (framed === mesh.name || !outside.includes(mesh.name)),
    meshUnderChrome: (on, at, mesh) => ours(on, at) && framed === mesh.name && covered.includes(mesh.name),
    shipMark: (scene, gui, mesh, { name, tint, onUp }) => {
      const mark = { mesh: mesh.name, name, tint, up: true };
      steps.push(mark);
      onUp(true);
      const end = () => { if (mark.up) { mark.up = false; onUp(false); } };
      ends.push(end);
      return end;
    },
  });
  const ship = (id) => ({ id, mesh: { name: 'mesh-' + id }, tint: 'tint-' + id });
  const view = { scene: {}, gui: {}, camera, canvas, ships: new Map(['a', 'b'].map((id) => [id, ship(id)])) };
  const frameIf = (mesh, fits) => {
    framed = mesh.name;
    steps.push('framed');
    if (fits()) return true;
    framed = null;
    steps.push('put back');
    return false;
  };
  const marker = window.AUR.shipMarker(view, frameIf, (r, up) => ups.push([r.id, up]));
  return { ...marker, steps, ups, ends };
}

test('shipMarker: a ship in view is marked where the camera is, in its tint and with the name asked; one out of view is framed first', () => {
  const m = markerOn({ outside: ['mesh-a'] });
  assert.equal(m.markShip('b', 'Beta'), true);
  assert.equal(m.markShip('a', 'Alpha'), true);
  assert.deepEqual(m.steps, [
    { mesh: 'mesh-b', name: 'Beta', tint: 'tint-b', up: false },
    'framed', { mesh: 'mesh-a', name: 'Alpha', tint: 'tint-a', up: true },
  ]);
});

test('shipMarker: a ship no framing puts in view is not marked and says why: covered by a panel, or away', () => {
  const away = markerOn({ outside: ['mesh-a'], stuck: ['mesh-a'] });
  assert.equal(away.markShip('a', 'Alpha'), 'away');
  assert.deepEqual(away.steps, ['framed', 'put back']);
  const covered = markerOn({ outside: ['mesh-a'], stuck: ['mesh-a'], covered: ['mesh-a'] });
  assert.equal(covered.markShip('a', 'Alpha'), 'covered');
});

test('shipMarker: a ship the view does not draw is not marked, and the mark before it goes; null only takes it off', () => {
  const m = markerOn();
  m.markShip('a', 'Alpha');
  assert.deepEqual([m.markShip('gone', 'Gone'), m.steps.map((s) => s.up)], [false, [false]]);
  m.markShip('b', 'Beta');
  assert.equal(m.markShip(null), false);
  assert.deepEqual(m.steps.map((s) => s.up), [false, false]);
});

test('shipMarker: dropShip takes the mark off the ship that leaves, not off another', () => {
  const m = markerOn();
  m.markShip('a', 'Alpha');
  m.dropShip('b');
  assert.equal(m.steps[0].up, true);
  m.dropShip('a');
  assert.equal(m.steps[0].up, false);
});

test('shipMarker: onUp hears the marked ship come up and go down however its mark ends', () => {
  const m = markerOn();
  m.markShip('a', 'Alpha');
  m.markShip('b', 'Beta'); // another ship marked
  m.ends[1](); // its time up
  m.markShip('a', 'Alpha');
  m.markShip(null); // taken off
  m.markShip('b', 'Beta');
  m.dropShip('b'); // its ship gone
  assert.deepEqual(m.ups, [['a', true], ['a', false], ['b', true], ['b', false], ['a', true], ['a', false], ['b', true], ['b', false]]);
});
