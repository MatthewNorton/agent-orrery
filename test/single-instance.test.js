'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { claimSingleInstance } = require('../src/main/single-instance');

function fakeApp(granted) {
  const app = { asked: 0 };
  app.requestSingleInstanceLock = () => { app.asked++; return granted; };
  return app;
}

test('a normal run takes the lock, and a second copy is told to leave', () => {
  const first = fakeApp(true);
  assert.equal(claimSingleInstance({ testMode: false }, first), true);
  assert.equal(first.asked, 1);
  const second = fakeApp(false);
  assert.equal(claimSingleInstance({ testMode: false }, second), false);
});

test('a test mode never asks for the lock, so a gate starts beside an open copy', () => {
  const app = fakeApp(false);
  assert.equal(claimSingleInstance({ testMode: true }, app), true);
  assert.equal(app.asked, 0);
});
