// @ts-check
'use strict';

// The universe map's ships part (src/renderer/scene/universe/ships.js): the mark a Fleet row's body
// puts on a ship (markShip), drawn by AUR.shipMark, which records here what it is asked to mark.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

/**
 * The part over ships a and b, drawn, and c, in the store only; the meshes in `outside` are out of
 * view until the map is framed whole, those in `stuck` even then. `steps` are the marks made and the framings, in order; a
 * mark records whether it is still up.
 */
function loadPart(outside = [], stuck = []) {
  const window = {}, steps = [], camera = { name: 'ucam' }, canvas = { name: 'canvas' };
  let framed = false;
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    sceneParts: { universe: {} }, SHIP_SIZE: { universe: 1 }, disposeMeshAndMaterial() {},
    meshInView: (on, at, mesh) => on === camera && at === canvas && !stuck.includes(mesh.name) && (framed || !outside.includes(mesh.name)),
    shipMark: (scene, gui, mesh, name) => {
      const mark = { mesh: mesh.name, name, up: true };
      steps.push(mark);
      return () => { mark.up = false; };
    },
  });
  runRenderer('scene/universe/ships.js', { window });
  const ship = (id) => ({ id, project: 'p', mesh: { name: 'mesh-' + id } });
  const view = {
    scene: {}, gui: {}, glyphs: new Map(), camera, canvas,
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
  return { part: window.AUR.sceneParts.universe.ships(view), marks, steps };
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

test('universe ships: a ship no framing puts in view is not marked, and the camera goes back where it was', () => {
  const { part, steps } = loadPart(['mesh-a'], ['mesh-a']);
  assert.equal(part.markShip('a'), null);
  assert.deepEqual(steps, ['framed', 'put back']);
});
