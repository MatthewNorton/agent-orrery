'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('main.js builds nothing before the claim, and a second copy brings the window forward', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  const claim = source.indexOf('if (claimSingleInstance(flags, app)) startApp();');
  assert.ok(claim > 0, 'the claim gates the start');
  assert.ok(source.indexOf('createAppContext(') > claim, 'the context is built only after it');
  assert.ok(source.indexOf('app.whenReady()') > claim);
  assert.match(source, /app\.on\('second-instance', \(\) => showWindow\(ctx\.win\)\);/);
});
