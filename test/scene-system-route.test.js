'use strict';

// The system view's route part (src/renderer/scene/system/route.js): a SHIP'S LOG session's route
// as one line through its planets, following them each frame, and a numbered label per planet.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

// The part over a Babylon that records the line it makes and the labels, on planets `names`
// (lowercase keys), each at a position the test moves.
function loadPart(names = ['src', 'docs', 'test']) {
  const made = { lines: [], labels: [], excluded: [] };
  const vec = (x, y, z) => ({ x, y, z, clone: () => vec(x, y, z) });
  const BABYLON = {
    VertexBuffer: { PositionKind: 'position' },
    MeshBuilder: {
      CreateLines(name, options) {
        const line = { name, options, disposed: false, updates: [], dispose() { line.disposed = true; },
          updateVerticesData(kind, data) { line.updates.push([kind, data, Array.from(data)]); } };
        made.lines.push(line);
        return line;
      },
    },
  };
  const window = {};
  runRenderer('util.js', { window, document: {} });
  const AUR = Object.assign(window.AUR, {
    sceneParts: { system: {} },
    color3: (hex) => ({ hex }),
    label: (gui, text, opts) => {
      const label = { text, opts, disposed: false, dispose() { label.disposed = true; } };
      made.labels.push(label);
      return label;
    },
  });
  runRenderer('scene/system/route.js', { window, BABYLON });
  const planets = new Map(names.map((name, i) => [name, { name, key: name.toLowerCase(), dia: 1, mesh: { position: vec(i, 0, 0) } }]));
  const view = { scene: {}, gui: {}, glow: { addExcludedMesh: (mesh) => made.excluded.push(mesh) }, planets };
  const part = AUR.sceneParts.system.route(view);
  return { AUR, part, planets, made };
}

const stop = (planet) => ({ key: planet.toLowerCase(), planet });

test('route plan: the planets in order, a mark per planet with all its numbers, the start read as such', () => {
  const { AUR } = loadPart();
  const plan = AUR.sceneParts.system.route.plan;
  const find = (s) => (s.key === 'gone' ? null : s.key);
  const stops = ['src', 'docs', 'gone', 'src', 'test', 'docs'].map(stop);
  assert.deepEqual(plan(stops, find, 1), {
    path: ['src', 'docs', 'src', 'test', 'docs'],
    marks: [{ planet: 'src', text: 'Start · 1 · 4' }, { planet: 'docs', text: '2 · 6' }, { planet: 'test', text: '5' }],
  }, 'a stop whose planet is not drawn is skipped and keeps its number');
  // Earlier stops left out: numbering goes on from them, and no stop is the start.
  assert.deepEqual(plan(['src', 'docs'].map(stop), find, 13).marks.map((m) => m.text), ['13', '14']);
  assert.deepEqual(plan([], find, 1), { path: [], marks: [] });
});

test('route: one line through the planets, in the tint, out of the glow; a label under each planet', () => {
  const { part, made } = loadPart();
  assert.equal(part.showRoute(['src', 'docs', 'src', 'missing'].map(stop), '#d97757'), 3, 'stops with a planet drawn');
  const [line] = made.lines;
  assert.deepEqual([made.lines.length, line.options.updatable, line.options.points.length, line.color, line.alpha, line.isPickable],
    [1, true, 3, { hex: '#d97757' }, 0.55, false]);
  assert.deepEqual(made.excluded, [line]);
  assert.deepEqual(made.labels.map((l) => [l.text, l.opts.color, l.opts.offsetY > 0, l.opts.mono]),
    [['Start · 1 · 3', '#d97757', true, true], ['2', '#d97757', true, true]], 'under the planet, its name label is above');
});

test('route: each frame the line follows the planets, written into one array', () => {
  const { part, planets, made } = loadPart();
  part.animateRoute(); // no route: nothing to do
  part.showRoute(['src', 'test'].map(stop), '#fff');
  part.animateRoute();
  planets.get('test').mesh.position = Object.assign(planets.get('test').mesh.position, { x: 9, z: -4 });
  part.animateRoute();
  const { updates } = made.lines[0];
  assert.deepEqual(updates.map(([kind, , values]) => [kind, values]), [['position', [0, 0, 0, 2, 0, 0]], ['position', [0, 0, 0, 9, 0, -4]]]);
  assert.equal(updates[0][1], updates[1][1], 'the same array each frame');
});

test('route: a route of one stop, or none drawn, draws no line; a new route or clearRoute takes the old one away', () => {
  const { part, made } = loadPart();
  assert.equal(part.showRoute(['src'].map(stop), '#fff'), 1);
  assert.deepEqual([made.lines.length, made.labels.map((l) => l.text)], [0, ['Start · 1']]);
  part.animateRoute();
  part.showRoute(['docs', 'test'].map(stop), '#fff');
  assert.deepEqual(made.labels.map((l) => l.disposed), [true, false, false]);
  part.clearRoute();
  assert.deepEqual([made.lines[0].disposed, made.labels.every((l) => l.disposed)], [true, true]);
  part.clearRoute(); // twice is nothing
  assert.equal(part.showRoute(['nowhere'].map(stop), '#fff'), 0);
  assert.equal(made.lines.length, 1);
});
