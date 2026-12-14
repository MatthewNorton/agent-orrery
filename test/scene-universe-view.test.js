'use strict';

// The universe view (src/renderer/scene/universe/view.js) under a camera travel (app/travel.js):
// its labels and repository markers while a travel's camera draws the map, and the sun it gives a
// travel to fly at. Its label part and its glyphs' animation are real; its other parts and Babylon
// are stand-ins.

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadView, travelCamera } = require('./support/scene-fakes');

// A universe view of the projects `ids`. `glyphs` lists each glyph record as the view builds it;
// `atRest()` lays the labels out as at rest, and `layout()` is the last label layout. A search
// (setSearchMatches) asks for a layout, as it does. `scene.frame()` runs a frame of 1/60 s.
function loadUniverse(ids = []) {
  let labels = null;
  const glyphs = [];
  // `asked` counts the layouts that read its view matrix.
  const camera = {
    name: 'ucam', radius: 175, alpha: 0, beta: 0.82, target: { x: 0, y: 0, z: 0 }, viewport: { toGlobal: () => ({}) }, asked: 0,
    getViewMatrix: () => ({ multiplyToRef() { camera.asked++; } }), getProjectionMatrix: () => ({}),
  };
  const gui = { rootContainer: { alpha: 1 }, dispose() {} };
  const loaded = loadView('scene/universe/view.js', {
    partFiles: ['scene/universe/labels.js', 'scene/universe/glyphs.js'],
    aur: {
      viewCamera: () => camera, guiLayer: () => gui, label: () => ({}), chromeBounds: () => ({ left: 0, top: 0, right: 1200, bottom: 720 }),
    },
    parts: (sceneParts) => {
      const { labels: realLabels, glyphs: realGlyphs } = sceneParts.universe;
      const stand = {
        glyphs: {
          refreshRecencyRanks() {}, refreshProjectLabel() {}, applyGlyphState: (g) => glyphs.push(g),
          setSearchMatches: () => labels.markLabelLayoutDirty(),
        },
        galaxies: { rebuildGalaxyLayout() {}, updatePanSpeed() {} }, stars: { animateStars() {} }, ships: { animateShips() {} }, stats: {},
      };
      for (const [name, part] of Object.entries(stand)) sceneParts.universe[name] = () => part;
      sceneParts.universe.labels = (view) => (labels = realLabels(view));
      sceneParts.universe.glyphs = (view) => ({ ...stand.glyphs, animateGlyphs: realGlyphs(view).animateGlyphs });
    },
  });
  Object.assign(loaded.engine, { getRenderWidth: () => 1200, getRenderHeight: () => 720, getDeltaTime: () => 1000 / 60 });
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
  const markers = () => [page.markers.style.visibility, page.markers.style.opacity];
  page.scene.activeCamera = travelCamera();
  assert.deepEqual(markers(), ['hidden', '0'], 'hidden as the travel\'s camera takes the map');
  page.view.setTravelFade(0.6);
  assert.deepEqual([page.gui.rootContainer.alpha, ...markers()], [0.4, 'hidden', '0']);
  page.view.setTravelFade(0);
  assert.deepEqual([page.gui.rootContainer.alpha, ...markers()], [1, 'hidden', '0'], 'still the travel\'s camera');
  page.scene.activeCamera = page.camera;
  assert.deepEqual(markers(), ['', ''], 'back, to fade in');
});

test('universe: the labels are laid out at the view\'s own framing, also while a travel\'s camera draws the map', () => {
  const page = loadUniverse();
  page.atRest();
  const first = page.layout();
  assert.ok(first, 'laid out once built');
  page.scene.activeCamera = travelCamera();
  page.view.setTravelFade(0.5);
  const asked = page.camera.asked;
  page.view.setSearchMatches(new Set()); // a search typed mid-flight marks the layout dirty
  page.timers.run();
  assert.deepEqual([page.layout() !== first, page.camera.asked - asked], [true, 1], 'laid out with the view\'s own camera');
  page.scene.activeCamera = page.camera;
  page.timers.run();
  assert.notEqual(page.layout(), first, 'laid out again once it is back');
});

// Glyphs p and q of a universe view, both a third grown in; `scaled(g)` lists the scales its root is set to.
function growingIn() {
  const page = loadUniverse(['p', 'q']);
  const scales = new Map();
  for (const g of page.glyphs) {
    const values = [];
    Object.assign(g, { appear: 0.3, root: { scaling: { setAll: (value) => values.push(value) } } });
    g.sun = { isEnabled: () => true };
    scales.set(g, values);
  }
  return { page, glyphs: page.glyphs, scaled: (g) => scales.get(g) };
}

test('universe: the sun a travel flies at is its glyph\'s, at the scale its radius is read at when asked, and is no close-up', () => {
  const { page, glyphs: [p], scaled } = growingIn();
  const anchor = page.view.travelAnchor({ view: 'system', projectId: 'p' });
  assert.deepEqual([anchor.mesh === p.sun, Object.keys(anchor), scaled(p)], [true, ['mesh'], [1]]);
  assert.equal(page.view.travelAnchor({ view: 'system', projectId: 'z' }), null, 'no glyph');
  assert.equal(page.view.travelAnchor({ view: 'planet', projectId: 'p' }), null, 'not a system');
});

test('universe: a glyph asked about for a travel that then cuts goes on growing in', () => {
  const { page, glyphs: [p, q], scaled } = growingIn();
  page.view.travelAnchor({ view: 'system', projectId: 'p' });
  assert.equal(p.appear, 0.3, 'asking leaves its grow-in as it was');
  page.scene.frame();
  page.scene.frame();
  assert.ok(p.appear > 0.3 && p.appear < 1, 'still growing in');
  assert.deepEqual([p.appear, scaled(p).at(-1)], [q.appear, q.appear], 'as a glyph not asked about does, at its own scale again');
});

test('universe: the sun asked about grows in at once while a travel\'s camera draws the map; the others go on as they were', () => {
  const { page, glyphs: [p, q], scaled } = growingIn();
  page.view.travelAnchor({ view: 'system', projectId: 'p' });
  page.scene.activeCamera = travelCamera();
  page.scene.frame();
  assert.deepEqual([p.appear, scaled(p).at(-1)], [1, 1], 'at its full size from the travel\'s first frame');
  assert.ok(q.appear < 1 && scaled(q).at(-1) === q.appear, 'another glyph goes on growing in');
  page.scene.activeCamera = page.camera;
  const set = scaled(p).length;
  page.scene.frame();
  assert.deepEqual([p.appear, scaled(p).length], [1, set], 'and stays so once the view\'s own camera is back');
});
