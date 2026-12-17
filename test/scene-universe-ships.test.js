// @ts-check
'use strict';

// The universe map's ships part (src/renderer/scene/universe/ships.js): the mark a Fleet row's body
// puts on a ship (markShip), drawn by AUR.shipMark, which records here what it is asked to mark.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

/** The part over ships a and b, drawn, and c, in the store only; `marks` are the marks made, each with whether it is still up. */
function loadPart() {
  const window = {}, marks = [];
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    sceneParts: { universe: {} }, SHIP_SIZE: { universe: 1 }, disposeMeshAndMaterial() {},
    shipMark: (scene, gui, mesh, name) => {
      const mark = { mesh: mesh.name, name, up: true };
      marks.push(mark);
      return () => { mark.up = false; };
    },
  });
  runRenderer('scene/universe/ships.js', { window });
  const ship = (id) => ({ id, project: 'p', mesh: { name: 'mesh-' + id } });
  const view = {
    scene: {}, gui: {}, glyphs: new Map(),
    ships: new Map(['a', 'b'].map((id) => [id, ship(id)])),
    store: { ships: new Map([['a', { name: 'Alpha' }], ['b', { name: 'Beta' }], ['c', { name: 'Gamma' }]]) },
  };
  return { part: window.AUR.sceneParts.universe.ships(view), marks };
}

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
