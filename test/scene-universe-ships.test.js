// @ts-check
'use strict';

// The universe map's ships part (src/renderer/scene/universe/ships.js): the mark a Fleet row's body
// puts on a ship (markShip), drawn by AUR.shipMark, which records here what it is asked to mark.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

/**
 * The part over ships a and b, drawn, and c, in the store only; the meshes in `outside` are out of
 * view until the map is framed whole, those in `stuck` even then, and those in `covered` are on the
 * canvas (under a panel) once it is framed. `steps` are the marks made and the framings, in order; a
 * mark records whether it is still up. `tints` are the tints marks were made in; `layer` is the
 * repository marker layer, with whether it steps aside for the mark.
 */
function loadPart(outside = [], stuck = [], covered = []) {
  const window = {}, steps = [], tints = [], camera = { name: 'ucam' }, canvas = { name: 'canvas' };
  const layer = { aside: false, classList: { toggle: (name, on) => { if (name === 'under-ship-mark') layer.aside = on; } } };
  let framed = false;
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    sceneParts: { universe: {} }, SHIP_SIZE: { universe: 1 }, disposeMeshAndMaterial() {},
    meshInView: (on, at, mesh) => on === camera && at === canvas && !stuck.includes(mesh.name) && (framed || !outside.includes(mesh.name)),
    meshOnCanvas: (on, at, mesh) => on === camera && at === canvas && framed && covered.includes(mesh.name),
    shipMark: (scene, gui, mesh, { name, tint, onUp }) => {
      const mark = { mesh: mesh.name, name, up: true };
      steps.push(mark);
      tints.push(tint);
      onUp(true);
      return () => { mark.up = false; onUp(false); };
    },
  });
  runRenderer('scene/universe/ships.js', { window });
  const ship = (id) => ({ id, project: 'p', mesh: { name: 'mesh-' + id }, tint: 'tint-' + id });
  const view = {
    scene: {}, gui: {}, glyphs: new Map(), camera, canvas, vcsLayer: layer,
    frameCameraIf(fits) {
      framed = true;
      steps.push('framed');
      if (fits()) return true;
      framed = false;
      steps.push('put back');
      return false;
    },
    ships: new Map(['a', 'b'].map((id) => [id, ship(id)])),
    store: { ships: new Map([['a', { name: 'Alpha' }], ['b', { name: 'Beta' }], ['c', { name: 'Gamma' }]]) },
  };
  const marks = steps; // when nothing is framed, every step is a mark
  return { part: window.AUR.sceneParts.universe.ships(view), marks, steps, tints, layer };
}

test('universe ships: a ship out of view brings back the framing of the whole map, then is marked', () => {
  const { part, steps } = loadPart(['mesh-a']);
  assert.equal(part.markShip('a'), true);
  assert.deepEqual(steps, ['framed', { mesh: 'mesh-a', name: 'Alpha', up: true }]);
});

test('universe ships: a ship in view is marked where the camera is, which is not framed again', () => {
  const { part, steps } = loadPart(['mesh-a']);
  part.markShip('b');
  assert.deepEqual(steps, [{ mesh: 'mesh-b', name: 'Beta', up: true }]);
});

test('universe ships: a ship the map draws is marked with its name; marking another moves the mark', () => {
  const { part, marks } = loadPart();
  assert.deepEqual([part.markShip('a'), part.markShip('b')], [true, true]);
  assert.deepEqual(marks, [{ mesh: 'mesh-a', name: 'Alpha', up: false }, { mesh: 'mesh-b', name: 'Beta', up: true }]);
});

test('universe ships: a ship the map does not draw is not marked, and the mark before it goes', () => {
  const { part, marks } = loadPart();
  part.markShip('a');
  assert.deepEqual([part.markShip('c'), part.markShip('gone'), marks.map((m) => m.up)], [false, false, [false]]);
});

test('universe ships: the mark goes with the ship it is on, not with another', () => {
  const { part, marks } = loadPart();
  part.markShip('a');
  part.removeShip('b');
  assert.equal(marks[0].up, true);
  part.removeShip('a');
  assert.equal(marks[0].up, false);
});

test('universe ships: a ship no framing puts in view is not marked, the camera goes back where it was, and it says why', () => {
  const away = loadPart(['mesh-a'], ['mesh-a']);
  assert.equal(away.part.markShip('a'), 'away', 'off the canvas in the framing tried');
  assert.deepEqual(away.steps, ['framed', 'put back']);
  const covered = loadPart(['mesh-a'], ['mesh-a'], ['mesh-a']);
  assert.equal(covered.part.markShip('a'), 'covered', 'on the canvas in the framing tried, under a panel');
  assert.deepEqual(covered.steps, ['framed', 'put back']);
});

test('universe ships: the mark is in the ship\'s own tint, and the repository markers step aside while it is up', () => {
  const { part, tints, layer } = loadPart();
  part.markShip('a');
  assert.deepEqual([tints, layer.aside], [['tint-a'], true]);
  part.markShip('b');
  assert.equal(layer.aside, true, 'still aside for the next mark');
  part.removeShip('b');
  assert.equal(layer.aside, false, 'back once the mark goes with its ship');
  part.markShip('a');
  part.markShip(null);
  assert.equal(layer.aside, false, 'back once the mark is taken off');
});

test('universe ships: the repository markers, page elements over the canvas, are hidden while their layer steps aside', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles', 'topbar.css'), 'utf8');
  assert.match(css, /\.universe-vcs-layer\.under-ship-mark\s*\{\s*visibility: hidden;\s*\}/);
});
