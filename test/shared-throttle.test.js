'use strict';

// src/main/shared/throttle.js: at most one run per interval, trailing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createThrottle } = require('../src/main/shared/throttle');

test('the throttle answers a burst with one trailing run, at most once per interval', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let runs = 0;
  const throttle = createThrottle(() => runs++, 1000);
  throttle.schedule();
  throttle.schedule();
  assert.equal(runs, 0, 'never inside the call');
  t.mock.timers.tick(0);
  assert.equal(runs, 1, 'the first call runs on the next turn');
  throttle.schedule();
  throttle.schedule();
  t.mock.timers.tick(999);
  assert.equal(runs, 1, 'nothing inside the second');
  t.mock.timers.tick(1);
  assert.equal(runs, 2, 'one run for the burst');
  throttle.schedule();
  throttle.cancel();
  t.mock.timers.tick(5000);
  assert.equal(runs, 2, 'a cancelled run never happens');
});

test('a clock set back an hour delays the next run by one interval at most', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000_000 });
  let runs = 0;
  const throttle = createThrottle(() => runs++, 1000);
  throttle.schedule();
  t.mock.timers.tick(0);
  assert.equal(runs, 1);
  t.mock.timers.setTime(10_000_000 - 3_600_000);
  throttle.schedule();
  t.mock.timers.tick(1000);
  assert.equal(runs, 2);
});
