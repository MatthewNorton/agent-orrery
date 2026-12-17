// @ts-check
'use strict';

// The universe map's ships part (src/renderer/scene/universe/ships.js): the mark a Fleet row's body
// puts on a ship (markShip) is AUR.shipMarker's (test/scene-common.test.js); here, how the part wires it.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

// The part over ship a, with AUR.shipMarker recording what it is given and what it is asked to drop;
// `layer` is the repository marker layer, with whether it steps aside for the mark.
function loadPart() {
  const window = {}, dropped = [], framings = [];
  const layer = { aside: false, classList: { toggle: (name, on) => { if (name === 'under-ship-mark') layer.aside = on; } } };
  let marker = null;
  runRenderer('util.js', { window, document: {} });
  Object.assign(window.AUR, {
    sceneParts: { universe: {} }, SHIP_SIZE: { universe: 1 }, disposeMeshAndMaterial() {},
    shipMarker: (view, frameIf, onUp) => {
      marker = { view, frameIf, onUp, markShip() {}, dropShip: (id) => dropped.push(id) };
      return marker;
    },
  });
  runRenderer('scene/universe/ships.js', { window });
  const view = {
    scene: {}, glyphs: new Map(), vcsLayer: layer,
    ships: new Map([['a', { id: 'a', mesh: { name: 'mesh-a' } }]]),
    frameCameraIf: (mesh, fits) => { framings.push(mesh.name); return fits(); },
  };
  const part = window.AUR.sceneParts.universe.ships(view);
  return { part, view, marker, layer, dropped, framings };
}

test('universe ships: the mark is AUR.shipMarker\'s over the map\'s ships, framing the whole map, and goes with the ship it is on', () => {
  const { part, view, marker, dropped, framings } = loadPart();
  assert.equal(marker.view, view);
  assert.equal(part.markShip, marker.markShip);
  assert.deepEqual([marker.frameIf({ name: 'mesh-a' }, () => true), marker.frameIf({ name: 'mesh-a' }, () => false), framings],
    [true, false, ['mesh-a', 'mesh-a']]);
  part.removeShip('a');
  part.removeShip('gone');
  assert.deepEqual(dropped, ['a']);
});

test('universe ships: the repository markers step aside while a mark is up, and come back as it goes', () => {
  const { marker, view, layer } = loadPart();
  marker.onUp(view.ships.get('a'), true);
  assert.equal(layer.aside, true);
  marker.onUp(view.ships.get('a'), false);
  assert.equal(layer.aside, false);
});

test('universe ships: the repository markers, page elements over the canvas, are hidden while their layer steps aside', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles', 'topbar.css'), 'utf8');
  assert.match(css, /\.universe-vcs-layer\.under-ship-mark\s*\{\s*visibility: hidden;\s*\}/);
});
