'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runRenderer } = require('./support/renderer-source');
const layout = require('../src/renderer/settlement/layout');
const sequence = require('../src/renderer/settlement/sequence');

// Real live queue and assembly clock, with a recording stand-in for the meshes.
function setup() {
  const living = { ...layout, sequence };
  runRenderer('settlement/live.js', { window: { AUR: { living } } });
  const model = layout.surfaceModel({ project: { id: 'p' },
    settlement: { limit: 84, plots: [['one', 1], ['two', 1], ['old', 4]] } });
  const visible = new Map(), sites = [], followed = [], highDetail = new Set();
  const city = {
    plots: [],
    sync({ visits }, { detailed }) {
      highDetail.clear();
      for (const path of detailed) highDetail.add(path);
      for (const [path, count] of visits) {
        visible.set(path, count);
        const index = model.files.get(path).plot;
        this.plots[index] = { path, decks: layout.deckCount(count), kind: 0 };
      }
    },
    site(index) {
      return sites[index] ||= {
        history: [], closed: [],
        start(plot) { this.path = plot.path; this.history.push([this.path, []]); },
        paint({ op }) {
          const ops = this.history.at(-1)[1];
          if (ops.at(-1) !== op) ops.push(op);
        },
        stop() { this.closed.push(this.path); },
      };
    },
  };
  const construction = living.liveConstruction(model, city, (plot, arriving) => {
    followed.push(plot.path);
    return arriving ? 0 : 1;
  }, () => {});
  const update = (selected, animate = true) => construction.sync(new Set(['one', 'two']), selected, animate);
  function run(seconds) {
    for (let i = 0; i < seconds * 60; i++) construction.advance(1 / 60);
  }
  return { model, construction, visible, sites, followed, update, run, highDetail };
}

test('two builders arrive with their foundations open and the camera follows only the chosen one', () => {
  const { construction, sites, visible, followed, update, run } = setup();
  update('two');
  assert.deepEqual(followed, ['two']);
  assert.equal(sites.length, 2);
  assert.equal(visible.get('old'), 4);
  assert.equal(construction.current().phase.op, 'foot');
  run(12);
  assert.equal(construction.current(), undefined);
  for (const site of sites) {
    assert.deepEqual(site.history[0][1], ['foot', 'base', 'frame', 'lift', 'seal', 'hatch', 'lid', 'plant', 'power']);
  }
});

test('a burst never exposes queued plots or skips the current lift, even for a repeated file', () => {
  const { construction, model, sites, visible, followed, update, run } = setup();
  update('one');
  run(4);
  assert.equal(construction.current().phase.op, 'lift');
  const current = construction.current();
  model.files.set('new', { plot: 3 });
  model.visits.set('new', 1);
  update('new');
  model.visits.set('one', 2);
  update('one');
  model.visits.set('one', 4);
  update('one');
  assert.equal(construction.current(), current);
  assert.equal(visible.has('new'), false);
  assert.equal(visible.get('one'), 1);
  assert.equal(sites[0].closed.length, 0);
  run(40);
  assert.equal(sites.length, 2);
  assert.deepEqual(followed, ['one', 'new', 'one']);
  assert.equal(visible.get('one'), 4);
  assert.equal(visible.get('new'), 1);
  const builds = sites.flatMap(s => s.history).filter(([path]) => path === 'one');
  assert.equal(builds.length, 2);
  assert.equal(builds[0][1].at(-1), 'power');
  assert.equal(builds[1][1][0], 'utility');
  assert.equal(builds[1][1].filter(op => op === 'lift').length, 2);
});

test('reduced motion cancels pending animation and restores actual counts', () => {
  const { construction, model, visible, update, run } = setup();
  update('one');
  model.visits.set('one', 4);
  update('one');
  update('one', false);
  run(2);
  assert.equal(construction.current(), undefined);
  assert.equal(visible.get('one'), 4);
  assert.equal(construction.advance(.1), false);
});

test('inspection resumes a lift with new edits queued behind it', () => {
  const { construction, model, sites, visible, update, run } = setup();
  update('one');
  run(4);
  const phase = construction.current().phase;
  assert.equal(phase.op, 'lift');
  construction.suspend();
  model.files.set('new', { plot: 3 });
  model.visits.set('new', 1);
  construction.sync(new Set(['new']), 'new', true, true);
  assert.equal(construction.current().phase, phase);
  assert.equal(visible.has('new'), false);
  assert.deepEqual(sites[0].history.at(-1)[1], ['lift']);
  run(30);
  assert.equal(visible.get('new'), 1);
  assert.equal(sites[0].history.at(-1)[1].at(-1), 'power');
});

test('the outgoing building keeps its fittings and the next job waits for the camera', () => {
  const { construction, model, update, run, highDetail } = setup();
  update('two');
  run(11);
  model.files.set('next', { plot: 3 });
  model.visits.set('next', 1);
  update('next');
  assert.ok(highDetail.has('two') && highDetail.has('next'));
  run(.8);
  assert.equal(construction.current().phase.t, 0);
  run(.6);
  assert.ok(construction.current().phase.t > 0);
});
