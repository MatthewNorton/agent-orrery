'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { launch } = require('../src/main/single-instance');

function fakeApp(granted) {
  const app = { asked: 0, quits: 0, starts: 0, said: [] };
  app.requestSingleInstanceLock = () => { app.asked++; return granted; };
  app.quit = () => { app.quits++; };
  return app;
}

function launchWith(testMode, app) {
  launch({ testMode }, app, () => { app.starts++; }, (line) => app.said.push(line));
  return [app.asked, app.starts, app.quits, app.said];
}

test('a normal run takes the lock and starts, and says nothing', () => {
  assert.deepEqual(launchWith(false, fakeApp(true)), [1, 1, 0, []]);
});

test('a second copy never starts: it says why and how to run another, and quits', () => {
  assert.deepEqual(launchWith(false, fakeApp(false)), [1, 0, 1, ['Agent Orrery is already running; '
    + 'its window was brought forward. To run another copy, start it with --user-data-dir=<folder>.']]);
});

test('a test mode starts without asking for the lock, so a gate starts beside an open copy', () => {
  assert.deepEqual(launchWith(true, fakeApp(false)), [0, 1, 0, []]);
});
