'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { layout, deckCount, types } = require('../src/renderer/settlement/layout.js');

const { assemblyPlan, phaseAt, liftPose, rack, height, sling, bayZ } = require('../src/renderer/settlement/sequence.js');

test('each doubling adds a deck', () => {
  assert.deepEqual([0,1,2,3,4,7,8,14,16].map(deckCount), [0,1,2,2,3,3,4,4,5]);
});

test('the full surface keeps each file clear of the other buildings, berth and dish', () => {
  const sites = layout(84);
  assert.equal(sites.length, 84);
  assert.deepEqual(new Set(sites.map(site => types[site.kind])), new Set(types));
  for (const [i, site] of sites.entries()) {
    assert.ok(site.z >= -15 || site.z <= -43 || Math.abs(site.x) >= 38);
    assert.ok(Math.hypot(site.x + 12, site.z - 9.35) >= 11);
    for (const other of sites.slice(0, i)) {
      assert.ok(Math.hypot(site.x - other.x, site.z - other.z) >= 9.4);
    }
  }
});

test('each deck is framed, lifted and closed in sequence before power is switched on', () => {
  assert.equal(phaseAt(assemblyPlan(0, 0), 0), null);
  const plan = assemblyPlan(2, 1);
  assert.deepEqual(plan.steps.map(s => s.op), [
    'foot','base','frame','lift','seal','hatch','utility','frame','lift','seal','lid','plant','power',
  ]);
  assert.deepEqual(plan.steps.filter(s => s.op === 'lift').map(s => s.deck), [1,2]);
  for (const kind of types.keys()) {
    const refit = assemblyPlan(2, kind, 2);
    assert.deepEqual(refit.steps.map(s => s.op), ['lid','plant','power']);
    const extension = assemblyPlan(3, kind, 2);
    assert.deepEqual(extension.steps.map(s => s.op), ['utility','frame','lift','seal','lid','plant','power']);
    assert.equal(extension.steps[1].deck, 3);
    assert.ok(extension.steps.find(s => s.op === 'plant').label);
  }
});

test('scrubbing to the same time restores the same work, including reverse and out-of-range seeks', () => {
  const plan = assemblyPlan(4, 2);
  const times = plan.steps.map(s => (s.start + s.seconds * .5) / plan.duration);
  const forward = times.map(t => phaseAt(plan, t));
  assert.deepEqual(times.reverse().map(t => phaseAt(plan, t)), forward.slice().reverse());
  for (const [i, phase] of forward.entries()) {
    assert.equal(phase.index, i);
    assert.ok(Math.abs(phase.t - .5) < 1e-10);
  }
  assert.equal(phaseAt(plan, -1).t, 0);
  assert.equal(phaseAt(plan, 2).op, 'power');
  assert.ok(Math.abs(phaseAt(plan, 2).t - 1) < 1e-10);
});

test('the sling stays taut, clears the frame before crossing and lands on the same seat', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);
  for (let d = 1; d <= 7; d++) {
    const y = .79 + (d - 1) * 1.4, top = y + height + 2.73;
    const pose = (op, t) => liftPose(op, t, y, d === 1, top);
    const pickup = pose('frame', 1), delivery = pose('seal', 0);
    for (const axis of ['x','y','z']) {
      near(pickup.hook[axis], pose('lift', 0).hook[axis]);
      near(pickup.load[axis], rack[axis]);
      near(delivery.hook[axis], pose('lift', 1).hook[axis]);
      near(delivery.load[axis], pose('lift', 1).load[axis]);
    }
    near(delivery.load.x, d === 1 ? 1.79 : 1.622);
    for (const axis of ['x','y','z']) near(pose('seal', 1).hook[axis], pose('lid', 0).hook[axis]);
    near(delivery.load.y, y);
    near(delivery.load.z, bayZ);
    for (let i = 0; i <= 100; i++) {
      const { load, hook, targetX } = pose('lift', i / 100);
      near(load.x, hook.x);
      near(load.z, hook.z);
      near(hook.y - load.y, height + sling);
      assert.ok(hook.y + .15 < top);
      if (load.x < rack.x - 1e-6 && load.x > targetX + 1e-6) assert.ok(load.y > y + height);
    }
  }
});
