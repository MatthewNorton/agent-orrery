'use strict';

// The system view's ships part (src/renderer/scene/system/ships.js): which planet a build goes to,
// the system fetched again when a build starts a planet the view does not draw, and the mark a Fleet
// row's body puts on a ship (markShip).

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');
const { deferred } = require('./support/main-wiring');

// The part over `planets` ({ name, key } each, by name as the view keeps them); getSystem() calls
// wait in `asked` to be answered. `view.stream` is the stream the app shows the view in; null once
// another view has its place.
function loadPart(planets) {
  const asked = [], built = [], logged = [];
  const window = { AU: { getSystem: () => { asked.push(deferred()); return asked.at(-1).promise; } } };
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, { sceneParts: { system: {} }, SHIP_SIZE: { system: 1 }, log: (...args) => logged.push(args.join(' ')) });
  runRenderer('scene/system/ships.js', { window, BABYLON: { Vector3: function Vector3() {} } });
  const view = {
    scene: { isDisposed: false }, gui: {}, ships: new Map(), projectId: 'p', outer: 10, beltR: 6, beltWidth: 3, sys: null, sysBehind: false,
    stream: 'live-1', shown: () => (view.scene.isDisposed ? null : view.stream),
    planets: new Map(planets.map((planet) => [planet.name, { ...planet, pulseUntil: 0 }])),
    buildPlanet(pd) {
      built.push(pd.name);
      const rec = { name: pd.name, key: pd.key, pulseUntil: 0 };
      view.planets.set(pd.name, rec);
      return rec;
    },
  };
  const part = window.AUR.sceneParts.system.ships(view);
  const build = (bucket, key, more = {}) => part.update([{ type: 'build', project: 'p', shipId: 's', bucket, key, isNew: false, ts: 1, ...more }]);
  // The names of the planets a build has pulsed since the last call.
  const pulsed = () => [...view.planets.values()].filter((rec) => rec.pulseUntil > 0).map((rec) => { rec.pulseUntil = 0; return rec.name; });
  return { view, asked, built, logged, build, pulsed };
}

const settled = () => new Promise((done) => setImmediate(done));
const systemOf = (...names) => ({ project: { id: 'p' }, planets: names.map((name) => ({ name, key: name.toLowerCase() })) });

test('system ships: a build goes to the planet with its key; of two that share one, to the one it spelled', () => {
  const { view, build, pulsed } = loadPart([{ name: 'Docs', key: 'docs' }, { name: 'docs', key: 'docs' }, { name: 'src', key: 'src' }]);
  assert.equal(view.planets.size, 3, 'two folders that differ only in case are two planets');
  build('docs', 'docs');
  assert.deepEqual(pulsed(), ['docs']);
  build('Docs', 'docs');
  assert.deepEqual(pulsed(), ['Docs']);
  build('DOCS', 'docs');
  assert.deepEqual(pulsed(), ['Docs'], 'a third spelling: the first of them');
  build('SRC', 'src');
  assert.deepEqual(pulsed(), ['src'], 'the key decides, not the spelling');
  build('src', 'src', { project: 'other' });
  build('lib', 'lib');
  assert.deepEqual(pulsed(), []);
});

test('system ships: a build that no bucket holds goes to no planet, not even the one its folder names', () => {
  const { asked, build, pulsed } = loadPart([{ name: 'src', key: 'src' }]);
  build('src', null);
  assert.deepEqual([pulsed(), asked.length], [[], 0]);
});

test('system ships: a build that starts a planet fetches the system again, and it is behind until the answer', async () => {
  const { view, asked, built, build } = loadPart([{ name: 'src', key: 'src' }]);
  build('src', 'src', { isNew: true });
  assert.deepEqual([asked.length, view.sysBehind], [0, false], 'a planet the view already draws is no news');

  build('docs', 'docs', { isNew: true });
  assert.deepEqual([asked.length, view.sysBehind], [1, true]);
  build('lib', 'lib', { isNew: true });
  assert.equal(asked.length, 1, 'one request at a time');
  asked[0].resolve(systemOf('src', 'docs'));
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built], [2, true, ['docs']], 'an answer from before the later planet is asked for again');
  build('web', 'web', { isNew: true });
  asked[1].resolve(systemOf('src', 'docs', 'lib'));
  await settled();
  asked[2].resolve(systemOf('src', 'docs', 'lib', 'web'));
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built, view.sys.planets.length], [3, false, ['docs', 'lib', 'web'], 4]);

});

test('system ships: an answer is drawn only while the app still shows the view, in the stream it was asked in', async () => {
  const systems = systemOf('src', 'docs', 'lib');
  // The view closed; another view took its place; history took the place of the live stream.
  const changes = {
    closed: (view) => { view.scene.isDisposed = true; },
    'not shown': (view) => { view.stream = null; },
    'another stream': (view) => { view.stream = 'replay-2'; },
  };
  for (const [what, change] of Object.entries(changes)) {
    const { view, asked, built, build } = loadPart([{ name: 'src', key: 'src' }]);
    build('docs', 'docs', { isNew: true });
    build('lib', 'lib', { isNew: true });
    change(view);
    asked[0].resolve(systems);
    await settled();
    assert.deepEqual([built, view.sys, view.sysBehind, asked.length], [[], null, true, 1], `${what}: nothing drawn, and the queued fetch is not sent`);
  }
  // A view that is not shown when its planet starts asks for nothing.
  const { view, asked, build } = loadPart([{ name: 'src', key: 'src' }]);
  view.stream = null;
  build('docs', 'docs', { isNew: true });
  assert.deepEqual([asked.length, view.sysBehind], [0, true]);
});

test('system ships: a planet that cannot be built stops neither the others nor the next refetch', async () => {
  const { view, asked, built, build } = loadPart([{ name: 'src', key: 'src' }]);
  const buildPlanet = view.buildPlanet;
  view.buildPlanet = (pd, i) => (pd.name === 'bad' ? null : buildPlanet(pd, i)); // null: it took itself back and logged why
  build('bad', 'bad', { isNew: true });
  asked[0].resolve(systemOf('src', 'bad', 'docs'));
  await settled();
  assert.deepEqual([built, view.sysBehind, [...view.planets.keys()]], [['docs'], false, ['src', 'docs']]);

  build('lib', 'lib', { isNew: true });
  assert.equal(asked.length, 2, 'the refetch is not left fetching');
  asked[1].resolve(systemOf('src', 'bad', 'docs', 'lib'));
  await settled();
  assert.deepEqual([built, view.sysBehind], [['docs', 'lib'], false]);
});

test('system ships: a folder renamed in case only stays its one globe; two folders that share a key are two', async () => {
  const { view, asked, built, build } = loadPart([{ name: 'docs', key: 'docs' }, { name: 'src', key: 'src' }]);
  const answer = async (...names) => {
    build('new-' + asked.length, 'new-' + asked.length, { isNew: true });
    asked.at(-1).resolve(systemOf(...names));
    await settled();
    return [...view.planets.keys()];
  };
  // docs was renamed Docs under a Windows path: one folder, the globe that is drawn.
  assert.deepEqual(await answer('Docs', 'src', 'lib'), ['docs', 'src', 'lib']);
  assert.deepEqual(view.sys.planets.map((planet) => planet.name), ['Docs', 'src', 'lib'], 'the system is as main has it');
  // A case-sensitive directory holds Docs and docs: two planets, and one of them is drawn.
  assert.deepEqual(await answer('Docs', 'docs', 'src', 'lib'), ['docs', 'src', 'lib', 'Docs']);
  // One of those renamed in case: still two folders, and two globes.
  assert.deepEqual(await answer('DOCS', 'docs', 'src', 'lib', 'web'), ['docs', 'src', 'lib', 'Docs', 'web']);
  assert.deepEqual(built, ['lib', 'Docs', 'web']);
});

test('system ships: a failed fetch leaves the view behind until the next planet starts', async () => {
  const { view, asked, built, build, logged } = loadPart([{ name: 'src', key: 'src' }]);
  // One build, one fetch that fails: the loop stops there.
  build('docs', 'docs', { isNew: true });
  asked[0].reject(new Error('main is away'));
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, view.sys, built], [1, true, null, []], 'no retry, and the system is not handed to a planet');
  assert.deepEqual(logged, ['getSystem err main is away'], 'what the fetch threw is logged');
  // The next planet to start fetches again, and the answer has both.
  build('lib', 'lib', { isNew: true });
  assert.equal(asked.length, 2, 'the refetch is not left fetching');
  asked[1].resolve(systemOf('src', 'docs', 'lib'));
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built], [2, false, ['docs', 'lib']]);

  // A planet that started while the failed fetch was out is a new reason to ask: once more, and
  // that request failing too ends the loop.
  build('web', 'web', { isNew: true });
  build('api', 'api', { isNew: true });
  asked[2].resolve(null); // main has no such system
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built.length], [4, true, 2], 'asked again for the planet that started meanwhile');
  asked[3].resolve(null);
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built.length], [4, true, 2], 'never a retry of its own');
  build('cli', 'cli', { isNew: true });
  asked[4].resolve(systemOf('src', 'docs', 'lib', 'web', 'api', 'cli'));
  await settled();
  assert.deepEqual([asked.length, view.sysBehind, built], [5, false, ['docs', 'lib', 'web', 'api', 'cli']]);
});

// On the real Babylon build: a ship that arrives at its planet with the camera `distance` away,
// `flashing` when an activity event has just shrunk it for a moment. Returns how wide its beam is
// and the scale the ship is drawn at that frame.
function beamOf(distance, flashing) {
  const BABYLON = require('babylonjs');
  const { onNullScene } = require('../scripts/lib/ship-fingerprint.js');
  const { loadUtilLayer } = require('./support/renderer-source');
  return onNullScene(BABYLON, (scene) => {
    const window = {};
    const AUR = loadUtilLayer(window, BABYLON);
    runRenderer('scene/common.js', { window, BABYLON });
    runRenderer('scene/system/ships.js', { window, BABYLON });
    const planet = { mesh: new BABYLON.Mesh('planet', scene), dia: 1, pulseUntil: 0 };
    planet.mesh.position.x = 5;
    const arrival = new BABYLON.Vector3(5 - (planet.dia / 2 + 0.9), 0, 0); // STANDOFF in the part
    scene.activeCamera = new BABYLON.ArcRotateCamera('scam', 0, 1, distance, arrival, scene);
    scene.activeCamera.getViewMatrix(true);
    const mesh = new BABYLON.Mesh('ship', scene);
    const fly = { planet, t: 1, from: BABYLON.Vector3.Zero(), beam: null, arc: 0, dir: new BABYLON.Vector3(-1, 0, 0) };
    const now = 5000;
    const ship = { id: 's', mesh, scale: AUR.SHIP_SIZE.system.hull, tint: '#ffffff', mode: 'flyto', fly, plumes: [], born: flashing ? now - 120 : null };
    const view = {
      scene, gui: {}, projectId: 'p', outer: 10, beltR: 6, beltWidth: 3, planets: new Map([['planet', planet]]),
      ships: new Map([['s', ship]]), refreshExhaust: () => false,
    };
    AUR.sceneParts.system.ships(view).animateShips(1 / 60, now, 0);
    assert.ok(fly.beam, 'the ship arrived and its beam is made');
    // The beam runs along X, from the ship to the planet: a six-sided tube, widest across its corners.
    return { width: fly.beam.getBoundingInfo().boundingBox.extendSize.y * 2, drawn: mesh.scaling.x, own: ship.scale, scout: AUR.SCOUT_LENGTH };
  });
}

test('system ships: a build beam is a fifth of a Scout across at its ship\'s full scale, flashing or not', () => {
  const far = beamOf(100, false), near = beamOf(0.1, false);
  assert.ok(far.drawn > far.own * 4 && near.drawn === near.own, `the pixel floor sizes the far ship (${far.drawn}), not the near one (${near.drawn})`);
  for (const [where, { width, drawn, scout }] of Object.entries({ 'from the system camera': far, 'in the chase camera': near })) {
    const scouts = width / (drawn * scout);
    assert.ok(scouts > 0.17 && scouts <= 0.2 + 1e-9, `${where}: ${scouts} Scouts across`);
  }
  // An activity flash draws the ship at about 0.4 of its size for a moment: its beam is no thinner.
  const flashed = beamOf(100, true);
  assert.ok(flashed.drawn < far.drawn * 0.5, `the flashing ship is drawn smaller (${flashed.drawn})`);
  assert.ok(Math.abs(flashed.width - far.width) < 1e-9, `its beam is ${flashed.width} across, as ${far.width}`);
});

test('system ships: a view the app cannot place is not left fetching', async () => {
  const { view, asked, logged, build } = loadPart([{ name: 'src', key: 'src' }]);
  const shown = view.shown;
  view.shown = () => { throw new Error('no app'); };
  build('docs', 'docs', { isNew: true });
  await settled();
  assert.deepEqual([asked.length, logged], [0, ['planets not fetched again no app']]);
  view.shown = shown;
  build('lib', 'lib', { isNew: true });
  assert.equal(asked.length, 1, 'the next planet fetches');
});

// The part over ships a and b of project p, with AUR.shipMark recording each mark and whether it is
// still up, in `marks`, with each turn of the camera to face a ship ('home', and 'put back' when not
// kept); the meshes in `outside` are out of view until the camera faces them, those in `stuck` even then.
// `ends` ends each mark as its own time would; `tints` are the tints marks were made in.
function markablePart(outside = [], stuck = []) {
  const window = {}, marks = [], ends = [], tints = [], camera = { name: 'scam' }, canvas = { name: 'canvas' };
  let facing = null;
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    sceneParts: { system: {} }, SHIP_SIZE: { system: 1 }, disposeMeshAndMaterial() {},
    meshInView: (on, at, mesh) => on === camera && at === canvas && !stuck.includes(mesh.name) &&
      (facing === mesh.name || !outside.includes(mesh.name)),
    shipMark: (scene, gui, mesh, { name, tint, onUp }) => {
      const mark = { mesh: mesh.name, name, up: true };
      marks.push(mark);
      tints.push(tint);
      onUp(true);
      const end = () => { if (mark.up) { mark.up = false; onUp(false); } };
      ends.push(end);
      return end;
    },
  });
  runRenderer('scene/system/ships.js', { window, BABYLON: { Vector3: function Vector3() {} } });
  const ship = (id) => {
    const mesh = { name: 'mesh-' + id, getAbsolutePosition: () => ({ name: mesh.name }) };
    return { id, mesh, tint: 'tint-' + id, label: { text: 'Ship-' + id, alpha: 1, dispose() {} }, suffix: { alpha: 1, dispose() {} } };
  };
  const view = {
    scene: {}, gui: {}, projectId: 'p', outer: 10, beltR: 6, beltWidth: 3, planets: new Map(), shipFocus: null,
    ships: new Map(['a', 'b'].map((id) => [id, ship(id)])), detachExhaust() {},
    camera, canvas,
    frameHomeIf(point, fits) {
      facing = point.name;
      marks.push('home');
      if (fits()) return true;
      facing = null;
      marks.push('put back');
      return false;
    },
  };
  return { part: window.AUR.sceneParts.system.ships(view), marks, ends, tints, view };
}

test('system ships: a ship out of view turns the opening framing to face it, then is marked; one in view leaves the camera be', () => {
  const { part, marks } = markablePart(['mesh-a']);
  part.markShip('b');
  part.markShip('a');
  assert.deepEqual(marks, [{ mesh: 'mesh-b', name: 'Ship-b', up: false }, 'home', { mesh: 'mesh-a', name: 'Ship-a', up: true }]);
});

test('system ships: a ship that framing does not put in view is not marked, and the camera goes back where it was', () => {
  const { part, marks } = markablePart(['mesh-a'], ['mesh-a']);
  assert.equal(part.markShip('a'), null);
  assert.deepEqual(marks, ['home', 'put back']);
});

test('system ships: a Fleet row marks a ship of this system with its name; another ship takes the mark', () => {
  const { part, marks } = markablePart();
  assert.deepEqual([part.markShip('a'), part.markShip('b'), part.markShip('other')], [true, true, false]);
  assert.deepEqual(marks, [{ mesh: 'mesh-a', name: 'Ship-a', up: false }, { mesh: 'mesh-b', name: 'Ship-b', up: false }]);
});

test('system ships: the mark goes with its ship as it departs, and stays as another departs', () => {
  const { part, marks } = markablePart();
  part.markShip('a');
  part.update([{ type: 'ship-departed', shipId: 'b' }]);
  assert.equal(marks[0].up, true);
  part.update([{ type: 'ship-departed', shipId: 'a' }]);
  assert.equal(marks[0].up, false);
});

test('system ships: the marked ship\'s own label and suffix step aside while the mark is up, and come back however it ends', () => {
  const { part, ends, tints, view } = markablePart();
  const shown = (id) => [view.ships.get(id).label.alpha, view.ships.get(id).suffix.alpha];
  part.markShip('a');
  assert.deepEqual([shown('a'), shown('b'), tints], [[0, 0], [1, 1], ['tint-a']]);
  part.markShip('b');
  assert.deepEqual([shown('a'), shown('b')], [[1, 1], [0, 0]], 'another ship marked');
  ends[1]();
  assert.deepEqual(shown('b'), [1, 1], 'its time up');
  part.markShip('a');
  part.markShip(null);
  assert.deepEqual(shown('a'), [1, 1], 'taken off');
  part.markShip('b');
  const label = view.ships.get('b').label;
  part.update([{ type: 'ship-departed', shipId: 'b' }]);
  assert.equal(label.alpha, 1, 'its ship gone');
});
