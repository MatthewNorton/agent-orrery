'use strict';

// The system view's route part (src/renderer/scene/system/route.js): a SHIP'S LOG session's route
// as a 2 px strip through its planets whose legs bend around the sun, following them each frame,
// and beside each planet a badge with the numbers of its stops over the planet's name.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

const SUN_DIA = 6;

// The part over a Babylon that records the strip it makes and the badges, on planets `names` (lowercase
// keys) at positions the test moves, seen by a camera at `eye` whose right is +X.
function loadPart(names = ['src', 'docs', 'test']) {
  const made = { meshes: [], marks: [], excluded: [] };
  const control = (kind, text) => {
    const c = { kind, text, children: [], disposed: false, widthInPixels: 40, isVisible: true,
      addControl(child) { c.children.push(child); }, linkWithMesh(mesh) { c.linked = mesh; }, dispose() { c.disposed = true; } };
    return c;
  };
  const BABYLON = {
    Vector3: function Vector3(x, y, z) { return { x, y, z }; },
    VertexBuffer: { PositionKind: 'position' },
    Axis: { X: 'x' },
    Mesh: function Mesh(name) {
      const mesh = { name, updates: [], disposed: null, dispose(...args) { mesh.disposed = args; },
        updateVerticesData(kind, data) { mesh.updates.push([kind, data, Array.from(data)]); } };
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
  const AUR = Object.assign(window.AUR, {
    sceneParts: { system: {} },
    LABEL_FONTS: { sans: 'sans', mono: 'mono' },
    color3: (hex) => ({ hex }),
    unlitMaterial: (scene, name, color, alpha) => ({ name, color, alpha }),
  });
  runRenderer('scene/system/route.js', { window, BABYLON });
  const planets = new Map(names.map((name, i) => [name, {
    name, key: name.toLowerCase(), dia: 1, label: { isVisible: false },
    mesh: { position: { x: 11 + 6 * i, y: 0, z: 0 }, scaling: { x: 1 } },
  }]));
  const camera = { globalPosition: { x: 0, y: 40, z: -60 }, fov: 0.8, getDirectionToRef: (axis, ref) => Object.assign(ref, { x: 1, y: 0, z: 0 }) };
  const gui = { added: [], addControl(c) { gui.added.push(c); } };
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
  assert.deepEqual(route.plan(stops, find, 1), {
    path: ['src', 'docs', 'src', 'test', 'docs'],
    marks: [{ planet: 'src', text: 'Start · 1 · 4' }, { planet: 'docs', text: '2 · 6' }, { planet: 'test', text: '5' }],
  }, 'a stop whose planet is not drawn is skipped and keeps its number');
  // Earlier stops left out: numbering goes on from them, and no stop is the start.
  assert.deepEqual(route.plan(['src', 'docs'].map(stop), find, 13).marks.map((m) => m.text), ['13', '14']);
  assert.deepEqual(route.plan([], find, 1), { path: [], marks: [] });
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
  const { part, made } = loadPart();
  assert.equal(part.showRoute(['src', 'docs', 'src', 'missing'].map(stop), '#d97757'), 3, 'stops with a planet drawn');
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
});

test('route: each frame the strip follows the planets in one array; a badge sits beside its planet and names it only when its own label is down', () => {
  const { part, planets, made } = loadPart();
  part.animateRoute(); // no route: nothing to do
  part.showRoute(['src', 'test'].map(stop), '#fff');
  part.animateRoute();
  planets.get('test').mesh.position.x = 40;
  planets.get('src').label.isVisible = true;
  planets.get('src').mesh.position.x = -11; // left of the sun on screen
  part.animateRoute();
  const { updates } = made.meshes[0];
  assert.equal(updates.length, 2);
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
  assert.equal(part.showRoute(['src'].map(stop), '#fff'), 1);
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
