'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { claimSingleInstance } = require('../src/main/single-instance');

function fakeApp(granted) {
  const app = { asked: 0 };
  app.requestSingleInstanceLock = () => { app.asked++; return granted; };
  return app;
}

test('a normal run takes the lock, and says nothing', () => {
  const said = [];
  const first = fakeApp(true);
  assert.equal(claimSingleInstance({ testMode: false }, first, (line) => said.push(line)), true);
  assert.deepEqual([first.asked, said], [1, []]);
});

test('a second copy is told to leave, and says why and how to run another', () => {
  const said = [];
  assert.equal(claimSingleInstance({ testMode: false }, fakeApp(false), (line) => said.push(line)), false);
  assert.deepEqual(said, ['Agent Orrery is already running; its window was brought forward. '
    + 'To run another copy, start it with --user-data-dir=<folder>.']);
});

test('a test mode never asks for the lock, so a gate starts beside an open copy', () => {
  const said = [];
  const app = fakeApp(false);
  assert.equal(claimSingleInstance({ testMode: true }, app, (line) => said.push(line)), true);
  assert.deepEqual([app.asked, said], [0, []]);
});
