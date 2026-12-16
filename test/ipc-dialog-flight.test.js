'use strict';

// src/main/ipc/dialog-flight.js: one file dialog at a time for a handler factory.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDialogFlight } = require('../src/main/ipc/dialog-flight');

test('dialog flight: a task while one is out gets the busy answer, and the next one after it runs', async () => {
  const oneAtATime = createDialogFlight();
  let finish;
  const first = oneAtATime(() => new Promise((resolve) => { finish = resolve; }), () => 'busy');
  assert.equal(await oneAtATime(async () => 'second', () => 'busy'), 'busy');
  finish('first');
  assert.equal(await first, 'first');
  assert.equal(await oneAtATime(async () => 'third', () => 'busy'), 'third');
});

test('dialog flight: a task that throws lets the next one run, and each factory has its own', async () => {
  const oneAtATime = createDialogFlight();
  await assert.rejects(oneAtATime(async () => { throw new Error('dialog failed'); }, () => 'busy'), /dialog failed/);
  assert.equal(await oneAtATime(async () => 'next', () => 'busy'), 'next');

  const other = createDialogFlight();
  let finish;
  const held = oneAtATime(() => new Promise((resolve) => { finish = resolve; }), () => 'busy');
  assert.equal(await other(async () => 'apart', () => 'busy'), 'apart');
  finish();
  await held;
});
