'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { history, atlas, snapshot, nextStep, deckCount, firstChange } = require('../experiments/living-planets/history.js');

const a = 'src/renderer/app/boot.js';
const b = 'src/renderer/app/panels/tasks.js';
const c = 'src/main/trail/words.js';
const d = 'src/renderer/styles/map.css';

test('a deck appears at each doubling and preview adds one only to an existing habitat', () => {
  assert.deepEqual([0,1,2,3,4,7,8,14,16].map(n => deckCount(n)), [0,1,2,2,3,3,4,4,5]);
  assert.equal(deckCount(0, true), 0);
  assert.equal(deckCount(14, true), 5);
  assert.equal(deckCount(14), 4);
});

function fixture() {
  return atlas(history([
    '\x1e999999991 2026-11-04', c, a, d,
    '\x1e888888882 2026-11-03', 'src/renderer/ships/readme.md', 'other/example.js',
    '\x1e777777773 2026-11-02', d,
    '\x1e666666664 2026-11-01', a, b, b, c,
  ].join('\n')));
}

test('planet replay uses chronological, scoped file paths and counts a file once per commit', () => {
  const model = fixture();
  assert.deepEqual(model.steps.map(step => step.hash), ['66666666','77777777','99999999']);
  assert.deepEqual(model.steps[0], { hash: '66666666', date: '2026-11-01', files: [a,b,c] });
  assert.deepEqual(model.files.get(a).visits, [1,3]);
  assert.equal(model.files.get(b).slot, 1);
  assert.equal(model.files.size, 4);
});

test('planet replay has a bare start, reversible growth and no future connections', () => {
  const model = fixture();
  assert.equal(snapshot(model, -1).visits.size, 0);
  const last = snapshot(model, 3);
  assert.equal(last.visits.get(c), 2);
  assert.equal(last.connections[0].weight, 2);
  const early = snapshot(model, 1);
  assert.equal(early.visits.has(d), false);
  assert.equal(early.districts[model.files.get(a).district].buildings, 2);
  assert.equal(early.connections.length, 1);
  assert.equal(early.connections[0].weight, 1);
  assert.deepEqual(snapshot(model, 800), last);
});

test('district playback advances past unrelated commits without losing the global timeline', () => {
  const model = fixture();
  const app = model.files.get(a).district;
  assert.equal(firstChange(null, model.districts[app]), undefined);
  assert.equal(firstChange(model.steps[0], model.districts[app]), a);
  assert.equal(nextStep(model, 1, app), 3);
  assert.equal(nextStep(model, 1, null), 2);
  assert.equal(nextStep(model, 0, model.files.get(d).district), 2);
  assert.equal(nextStep(model, 3, app), 3);
  assert.equal(snapshot(atlas([]), 0).visits.size, 0);
});
