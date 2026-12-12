'use strict';

// The universe view (src/renderer/scene/universe/view.js) under a camera travel (app/travel.js):
// its labels and repository markers while a travel's camera draws the map, and the sun it gives a
// travel to fly at. Its label part is real; its other parts and Babylon are stand-ins.

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadView } = require('./support/scene-fakes');

// A universe view of the projects `ids`. `glyphs` lists each glyph record as the view builds it;
// `atRest()` lays the labels out as at rest, and `layout()` is the last label layout. A search
// (setSearchMatches) asks for a layout, as it does.
function loadUniverse(ids = []) {
  let labels = null;
  const glyphs = [];
  const camera = { name: 'ucam', radius: 175, alpha: 0, beta: 0.82, target: { x: 0, y: 0, z: 0 }, viewport: { toGlobal: () => ({}) } };
  const gui = { rootContainer: { alpha: 1 }, dispose() {} };
  const loaded = loadView('scene/universe/view.js', {
    partFiles: ['scene/universe/labels.js'],
    aur: {
      viewCamera: () => camera, guiLayer: () => gui, label: () => ({}), chromeBounds: () => ({ left: 0, top: 0, right: 1200, bottom: 720 }),
    },
    parts: (sceneParts) => {
      const real = sceneParts.universe.labels;
      sceneParts.universe.labels = (view) => (labels = real(view));
      const stand = {
        glyphs: {
          refreshRecencyRanks() {}, refreshProjectLabel() {}, applyGlyphState: (g) => glyphs.push(g),
          setSearchMatches: () => labels.markLabelLayoutDirty(),
        },
        galaxies: { rebuildGalaxyLayout() {} }, stars: {}, ships: {}, stats: {},
      };
      for (const [name, part] of Object.entries(stand)) sceneParts.universe[name] = () => part;
    },
  });
  Object.assign(loaded.engine, { getRenderWidth: () => 1200, getRenderHeight: () => 720 });
  const projects = new Map(ids.map((id, seed) => [id, { id, seed, totalBytes: 1000 }]));
  const view = loaded.AUR.buildView(loaded.AUR.views.universe, loaded.engine, {}, { store: { projects, ships: new Map() }, quality: {} });
  const scene = loaded.made[0];
  scene.activeCamera = camera;
  const atRest = () => { view.setTravelFade(0); loaded.timers.run(); };
  const markers = loaded.document.body.children.find((el) => el.className === 'universe-vcs-layer');
  return { ...loaded, view, scene, camera, gui, markers, glyphs, atRest, layout: () => labels.lastLabelMetrics() };
}

test('universe: while a travel\'s camera draws it the labels fade and the repository markers hide; both come back with its own camera', () => {
  const page = loadUniverse();
  page.atRest();
  page.scene.activeCamera = { name: 'travel-camera' };
  page.view.setTravelFade(0.6);
  assert.deepEqual([page.gui.rootContainer.alpha, page.markers.style.visibility], [0.4, 'hidden']);
  page.view.setTravelFade(0);
  assert.deepEqual([page.gui.rootContainer.alpha, page.markers.style.visibility], [1, 'hidden'], 'still the travel\'s camera');
  page.scene.activeCamera = page.camera;
  page.view.setTravelFade(0);
  assert.deepEqual([page.gui.rootContainer.alpha, page.markers.style.visibility], [1, '']);
});

test('universe: a label layout due while a travel\'s camera draws the map waits, and is done once the view\'s own camera is back', () => {
  const page = loadUniverse();
  page.atRest();
  const first = page.layout();
  assert.ok(first, 'laid out once built');
  page.scene.activeCamera = { name: 'travel-camera' };
  page.view.setTravelFade(0.5);
  page.view.setSearchMatches(new Set()); // a search typed mid-flight marks the layout dirty
  page.timers.run();
  assert.equal(page.layout(), first, 'not laid out for the travel\'s camera');
  page.scene.activeCamera = page.camera;
  page.view.setTravelFade(0);
  page.timers.run();
  assert.notEqual(page.layout(), first, 'laid out again at the end');
});

test('universe: the sun a travel flies at is at its full size, even while its glyph is still growing in', () => {
  const page = loadUniverse(['p', 'q']);
  const [p] = page.glyphs;
  p.sun = { isEnabled: () => true };
  const scaled = [];
  p.root = { scaling: { setAll: (value) => scaled.push(value) } };
  p.appear = 0.3;
  const anchor = page.view.travelAnchor({ view: 'system', projectId: 'p' });
  assert.deepEqual([anchor === p.sun, p.appear, scaled], [true, 1, [1]]);
  assert.equal(page.view.travelAnchor({ view: 'system', projectId: 'z' }), null, 'no glyph');
  assert.equal(page.view.travelAnchor({ view: 'planet', projectId: 'p' }), null, 'not a system');
});
