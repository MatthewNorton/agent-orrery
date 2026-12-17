'use strict';

// The system view's route part (src/renderer/scene/system/route.js): a SHIP'S LOG session's route
// as a 2 px strip through its planets whose legs bend around the sun, following them each frame,
// and beside each planet a badge with the numbers of its stops over the planet's name.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

const SUN_DIA = 6;

// The part over a Babylon that records the strip it makes and the badges, on planets `names` (lowercase
// keys) at positions the test moves, seen by a camera at `eye` whose right is +X, on a canvas 1000 px
// high whose GUI layer is `guiHeight` px high (device pixels: 2000 on a display at 200 %).
function loadPart(names = ['src', 'docs', 'test'], { guiHeight = 1000 } = {}) {
  const made = { meshes: [], marks: [], excluded: [] };
  const control = (kind, text) => {
    let offset = 0;
    const c = { kind, text, children: [], disposed: false, widthInPixels: 40, isVisible: true, alpha: 1, offsetWrites: 0,
      addControl(child) { c.children.push(child); }, linkWithMesh(mesh) { c.linked = mesh; }, dispose() { c.disposed = true; } };
    // Babylon GUI parses each value written here as a string (ValueAndUnit.fromString).
    Object.defineProperty(c, 'linkOffsetX', { get: () => offset, set: (value) => { c.offsetWrites++; offset = value; } });
    return c;
  };
  const BABYLON = {
    Vector3: function Vector3(x, y, z) { return { x, y, z }; },
    VertexBuffer: { PositionKind: 'position' },
    Axis: { X: 'x' },
    Mesh: function Mesh(name) {
      // updateVerticesData ends in Geometry._notifyUpdate (the mesh's vertex arrays made again, its
      // material's defines dirty); the vertex buffer's updateDirectly writes the buffer and no more.
      const mesh = { name, updates: [], notified: 0, disposed: null, dispose(...args) { mesh.disposed = args; },
        updateVerticesData() { mesh.notified++; },
        getVertexBuffer: (kind) => (kind === 'position' ? { updateDirectly(data, offset) { mesh.updates.push([offset, data, Array.from(data)]); } } : null) };
      made.meshes.push(mesh);
      return mesh;
    },
    VertexData: function VertexData() { return { applyToMesh(mesh, updatable) { Object.assign(mesh, { data: this, updatable }); } }; },
    GUI: {
      StackPanel: function StackPanel() { const c = control('mark'); made.marks.push(c); return c; },
      Rectangle: function Rectangle() { return control('badge'); },
      TextBlock: function TextBlock(name, text) { return control(name, text); },
    },
  };
  const window = {};
  runRenderer('util.js', { window, document: {} });
  // The real label (AUR.label) and pixel span (AUR.unitsPerPixel) the badges and the line use.
  runRenderer('util-scene.js', { window, BABYLON });
  runRenderer('scene/common.js', { window, document: {} });
  const AUR = Object.assign(window.AUR, {
    color3: (hex) => ({ hex }),
    unlitMaterial: (scene, name, color, alpha) => ({ name, color, alpha }),
  });
  runRenderer('scene/system/route.js', { window, BABYLON });
  const planets = new Map(names.map((name, i) => [name, {
    name, key: name.toLowerCase(), dia: 1, label: { isVisible: false },
    mesh: { position: { x: 11 + 6 * i, y: 0, z: 0 }, scaling: { x: 1 } },
  }]));
  const camera = { globalPosition: { x: 0, y: 40, z: -60 }, fov: 0.8, getDirectionToRef: (axis, ref) => Object.assign(ref, { x: 1, y: 0, z: 0 }) };
  const gui = { added: [], addControl(c) { gui.added.push(c); }, getSize: () => ({ width: guiHeight * 1.8, height: guiHeight }) };
  const view = {
    scene: { activeCamera: camera }, gui, glow: { addExcludedMesh: (mesh) => made.excluded.push(mesh) }, planets,
    canvas: { clientHeight: 1000 }, sunDia: SUN_DIA,
  };
  const part = AUR.sceneParts.system.route(view);
  return { AUR, part, planets, made, route: AUR.sceneParts.system.route };
}

const stop = (planet) => ({ key: planet.toLowerCase(), planet });
/** The numbers on a mark's badge, and the name under it. */
const badgeOf = (mark) => [mark.children[0].children[0].text, mark.children[1].text];

test('route plan: the planets in order, a mark per planet with all its numbers, the start read as such', () => {
  const { route } = loadPart();
  const find = (s) => (s.key === 'gone' ? null : s.key);
  const stops = ['src', 'docs', 'gone', 'src', 'test', 'docs'].map(stop);
  assert.deepEqual(route.plan(stops, find, 1, true), {
    path: ['src', 'docs', 'src', 'test', 'docs'],
    marks: [{ planet: 'src', text: 'Start · 1 · 4' }, { planet: 'docs', text: '2 · 6' }, { planet: 'test', text: '5' }],
  }, 'a stop whose planet is not drawn is skipped and keeps its number');
  // Earlier stops left out: numbering goes on from them, and no stop is the start.
  assert.deepEqual(route.plan(['src', 'docs'].map(stop), find, 13, true).marks.map((m) => m.text), ['13', '14']);
  // A route the log did not keep whole: its stop 1 is not where the session started.
  assert.deepEqual(route.plan(['src', 'docs', 'src'].map(stop), find, 1, false).marks.map((m) => m.text), ['1 · 3', '2']);
  assert.deepEqual(route.plan([], find, 1, true), { path: [], marks: [] });
  // Start needs `whole` said as true: left out, or anything else in its place (a callback, as a
  // caller of the older four arguments would pass), the badge claims no start.
  for (const whole of [undefined, null, 1, 'yes', () => {}]) {
    assert.deepEqual(route.plan(['src'].map(stop), find, 1, whole).marks.map((m) => m.text), ['1'], String(whole));
  }
  // Up to three visits read in full; past that a badge stays short whatever the route: the first,
  // the last and how many, as for a session back and forth between two folders.
  assert.deepEqual(route.plan(['src', 'docs', 'src', 'docs', 'src'].map(stop), find, 1, true).marks.map((m) => m.text), ['Start · 1 · 3 · 5', '2 · 4']);
  const alternating = Array.from({ length: 30 }, (_, i) => stop(i % 2 ? 'test' : 'src'));
  assert.deepEqual(route.plan(alternating, find, 1, true).marks.map((m) => m.text), ['Start · 1 – 29 ×15', '2 – 30 ×15']);
  assert.deepEqual(route.plan(alternating, find, 91, true).marks.map((m) => m.text), ['91 – 119 ×15', '92 – 120 ×15']);
});

test('route legs: a leg across the sun bends around it; one wide of it stays straight; each leg is sampled whole', () => {
  const { route } = loadPart();
  const clear = SUN_DIA * 0.75 + 1.5;
  const legs = (...xyz) => {
    const out = new Float32Array(((xyz.length / 3 - 1) * route.PER_LEG + 1) * 3);
    route.sampleLegs(Float32Array.from(xyz), xyz.length / 3, clear, out);
    return out;
  };
  const nearest = (out) => Math.min(...Array.from({ length: out.length / 3 }, (_, i) => Math.hypot(out[i * 3], out[i * 3 + 2])));
  const through = legs(11, 0, 0, -11, 0, 0);
  assert.equal(route.PER_LEG, 16);
  assert.deepEqual([through.length, ...through.slice(0, 3), ...through.slice(-3)], [51, 11, 0, 0, -11, 0, 0], 'from stop to stop');
  assert.ok(Math.abs(nearest(through) - clear) < 0.05, `the leg through the center passes the sun at ${nearest(through)}`);
  // Wide of the sun: the samples lie on the straight leg.
  const wide = legs(20, 0, 0, 0, 0, 20);
  const mid = route.PER_LEG / 2 * 3;
  assert.deepEqual([wide[mid], wide[mid + 2]], [10, 10]);
  // Every pair of planets on the orbits a system draws (11 + 6i): no sample within the sun's glare.
  let worst = Infinity;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) for (let a = 0; a < 360; a += 15) for (let b = 0; b < 360; b += 15) {
    const [r1, r2, t1, t2] = [11 + 6 * i, 11 + 6 * j, (a * Math.PI) / 180, (b * Math.PI) / 180];
    worst = Math.min(worst, nearest(legs(r1 * Math.cos(t1), 0, r1 * Math.sin(t1), r2 * Math.cos(t2), 0, r2 * Math.sin(t2))));
  }
  assert.ok(worst > SUN_DIA / 2 + 1, `the nearest any leg comes to the sun's center is ${worst}`);
});

test('route strip: two vertices a point, as far apart as a 2 px line at that distance, across the line and the view', () => {
  const { route } = loadPart();
  const out = new Float32Array(12);
  route.faceStrip(Float32Array.from([0, 0, 0, 10, 0, 0]), 2, { x: 0, y: 0, z: -50 }, 0.001, out);
  assert.deepEqual(Array.from(out).map((v) => Math.round(v * 1000) / 1000), [0, 0.05, 0, 0, -0.05, 0, 10, 0.051, 0, 10, -0.051, 0]);
});

test('route: one strip through the planets in the tint, out of the glow; a badge beside each planet with its numbers and name', () => {
  const { AUR, part, made } = loadPart();
  assert.equal(part.showRoute(['src', 'docs', 'src', 'missing'].map(stop), '#d97757', 1, true), 3, 'stops with a planet drawn');
  const [line] = made.meshes;
  const points = 2 * 16 + 1;
  assert.deepEqual([made.meshes.length, line.updatable, line.data.positions.length, line.data.indices.length],
    [1, true, points * 6, (points - 1) * 6]);
  assert.deepEqual([line.material.color, line.material.alpha, line.material.backFaceCulling, line.isPickable], [{ hex: '#d97757' }, 0.9, false, false]);
  assert.deepEqual(made.excluded, [line]);
  assert.deepEqual(made.marks.map(badgeOf), [['Start · 1 · 3', 'src'], ['2', 'docs']]);
  const [mark] = made.marks;
  const [pill, name] = mark.children;
  assert.deepEqual([pill.background, pill.children[0].color, pill.children[0].fontSize >= 13, name.fontSize >= 13, mark.linked],
    ['#d97757', '#0b0e14', true, true, made.marks[0].linked], 'a filled badge with dark numerals, at least 13 px');
  // Made as the scene's labels are (AUR.label): their faces, and the name their outline.
  // The numerals at a weight the mono face ships (400 and 500, styles/tokens.css): medium.
  assert.deepEqual([pill.children[0].fontFamily, pill.children[0].fontStyle, pill.children[0].outlineWidth, name.fontFamily, name.outlineWidth, name.resizeToFit],
    [AUR.LABEL_FONTS.mono, '500', 0, AUR.LABEL_FONTS.sans, 3, true]);
  // Inert to the pointer in every part: Babylon GUI's Container._processPicking asks the children
  // before the container's own isHitTestVisible.
  assert.deepEqual([mark, pill, pill.children[0], name].map((c) => c.isHitTestVisible), [false, false, false, false]);
});

test('route: a route the log did not keep whole has no Start badge', () => {
  const { part, made } = loadPart();
  part.showRoute(['src', 'docs', 'src'].map(stop), '#d97757', 1, false);
  assert.deepEqual(made.marks.map(badgeOf), [['1 · 3', 'src'], ['2', 'docs']]);
});

test('route: each frame the strip follows the planets in one array, written straight into its vertex buffer; a badge sits beside its planet and names it only when its own label is down', () => {
  const { part, planets, made } = loadPart();
  part.animateRoute(); // no route: nothing to do
  part.showRoute(['src', 'test'].map(stop), '#fff');
  part.animateRoute();
  planets.get('test').mesh.position.x = 40;
  planets.get('src').label.isVisible = true;
  planets.get('src').mesh.position.x = -11; // left of the sun on screen
  part.animateRoute();
  const { updates, notified } = made.meshes[0];
  assert.deepEqual([updates.length, updates.map(([offset]) => offset), notified], [2, [0, 0], 0], 'no geometry update, so no new vertex arrays or material work');
  assert.equal(updates[0][1], updates[1][1], 'the same array each frame');
  assert.notDeepEqual(updates[0][2], updates[1][2]);
  const last = updates[1][2];
  assert.ok(Math.abs((last.at(-6) + last.at(-3)) / 2 - 40) < 1e-3, 'the line ends where the planet is now');
  const [src, test] = made.marks;
  assert.deepEqual([src.children[1].isVisible, test.children[1].isVisible], [false, true], 'src\'s own label is up');
  assert.ok(src.linkOffsetX < -20 && test.linkOffsetX > 20, 'beside the disc, on the side away from the sun');
});

test('route: a route of one stop, or none drawn, draws no line; a new route or clearRoute takes the old one away; it fades with travel', () => {
  const { part, made } = loadPart();
  assert.equal(part.showRoute(['src'].map(stop), '#fff', 1, true), 1);
  assert.deepEqual([made.meshes.length, made.marks.map(badgeOf)], [0, [['Start · 1', 'src']]]);
  part.animateRoute();
  part.showRoute(['docs', 'test'].map(stop), '#fff');
  assert.deepEqual(made.marks.map((m) => m.disposed), [true, false, false]);
  part.fadeRoute(0.5);
  assert.equal(made.meshes[0].material.alpha, 0.45);
  part.clearRoute();
  assert.deepEqual([made.meshes[0].disposed, made.marks.every((m) => m.disposed)], [[false, true], true], 'the mesh with its material');
  part.clearRoute(); // twice is nothing
  assert.equal(part.showRoute(['nowhere'].map(stop), '#fff'), 0);
  assert.equal(made.meshes.length, 1);
  part.showRoute(['src', 'docs'].map(stop), '#fff');
  assert.equal(made.meshes[1].material.alpha, 0.45, 'drawn while faded');
});

test('route: a badge is sized in CSS pixels and keeps clear of its disc in the GUI layer\'s pixels, the display\'s; the line stays 2 CSS px wide', () => {
  const offsets = {}, strips = {}, numerals = {};
  for (const guiHeight of [1000, 1250, 2000]) { // a display at 100 %, 125 % and 200 %
    const { part, made } = loadPart(['src', 'docs', 'test'], { guiHeight });
    part.showRoute(['src', 'test'].map(stop), '#fff');
    part.animateRoute();
    offsets[guiHeight] = made.marks.map((m) => m.linkOffsetX);
    strips[guiHeight] = made.meshes[0].updates[0][2];
    // Its numerals in the GUI layer's pixels, as the badge's scale draws them.
    numerals[guiHeight] = made.marks.map((m) => [m.scaleX, m.scaleY, m.children[0].children[0].fontSize * m.scaleX]);
  }
  assert.deepEqual(numerals, { 1000: [[1, 1, 13], [1, 1, 13]], 1250: [[1.25, 1.25, 16.25], [1.25, 1.25, 16.25]], 2000: [[2, 2, 26], [2, 2, 26]] },
    '13 CSS px numerals on any display');
  // An offset is the disc's radius on screen, then the gap (8 CSS px) and half the badge (40 wide), scaled.
  const radius = (offset, scale) => offset - (8 + 20) * scale;
  assert.ok(offsets[1000].every((o) => radius(o, 1) > 4), `radii ${offsets[1000].map((o) => radius(o, 1))}`);
  offsets[2000].forEach((o, i) => assert.ok(Math.abs(radius(o, 2) - 2 * radius(offsets[1000][i], 1)) <= 1,
    `twice the pixels for the same disc: ${radius(o, 2)} against ${radius(offsets[1000][i], 1)}`));
  assert.deepEqual(strips[2000], strips[1000]);
});

test('route: a new badge shows only once the GUI has measured it; its offset is written only when it moves a whole pixel', () => {
  const { part, made, planets } = loadPart();
  part.showRoute(['src'].map(stop), '#fff');
  const [mark] = made.marks;
  assert.deepEqual(made.marks.map(badgeOf), [['1', 'src']], 'a route that does not say it is whole claims no start');
  assert.equal(mark.alpha, 0, 'not shown before it is measured');
  mark.widthInPixels = 0; // as Babylon GUI has it until its first layout
  part.animateRoute();
  assert.equal(mark.alpha, 0, 'unmeasured, its offset would put it over its planet');
  mark.widthInPixels = 40;
  part.animateRoute();
  const writes = mark.offsetWrites;
  part.animateRoute();
  planets.get('src').mesh.position.z += 0.001; // well under a pixel
  part.animateRoute();
  assert.deepEqual([mark.alpha, mark.offsetWrites, Number.isInteger(mark.linkOffsetX)], [1, writes, true]);
});

test('route: a planet drawn after the route is shown joins it, and the count drawn is reported; a new planet off the route changes nothing', () => {
  const { part, made, planets } = loadPart(['src', 'docs']);
  const planet = (name) => ({ name, key: name, dia: 1, label: { isVisible: false }, mesh: { position: { x: 30, y: 0, z: 5 }, scaling: { x: 1 } } });
  const reported = [];
  assert.equal(part.showRoute(['src', 'lib', 'docs'].map(stop), '#fff', 1, true, (drawn) => reported.push(drawn)), 2);
  part.animateRoute();
  assert.deepEqual([reported, made.marks.map(badgeOf)], [[], [['Start · 1', 'src'], ['3', 'docs']]], 'nothing reported as it is shown');
  planets.set('web', planet('web'));
  part.animateRoute();
  assert.deepEqual([made.meshes.length, made.marks.length, reported], [1, 2, []], 'not on the route: nothing drawn again');
  planets.set('lib', planet('lib')); // the refetch after its first build drew it (scene/system/ships.js)
  part.animateRoute();
  assert.deepEqual([reported, made.meshes.length, made.meshes[0].disposed, made.meshes[1].updates.length], [[3], 2, [false, true], 1]);
  assert.deepEqual(made.marks.filter((m) => !m.disposed).map(badgeOf), [['Start · 1', 'src'], ['2', 'lib'], ['3', 'docs']]);
  part.animateRoute();
  assert.deepEqual([reported, made.meshes.length], [[3], 2]);
});

test('route: planned again for a new planet, a route that is not whole still has no Start', () => {
  const { part, made, planets } = loadPart(['src', 'docs']);
  part.showRoute(['src', 'lib', 'docs'].map(stop), '#fff', 1, false);
  planets.set('lib', { name: 'lib', key: 'lib', dia: 1, label: { isVisible: false }, mesh: { position: { x: 30, y: 0, z: 5 }, scaling: { x: 1 } } });
  part.animateRoute();
  assert.deepEqual(made.marks.filter((m) => !m.disposed).map(badgeOf), [['1', 'src'], ['2', 'lib'], ['3', 'docs']]);
});
