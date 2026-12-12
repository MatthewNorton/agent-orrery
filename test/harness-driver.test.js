'use strict';

// src/main/harness/driver.js: the step main.js waits for before it starts a test mode.

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDriver } = require('../src/main/harness/driver');

test('driver: prepare holds camera travel in the page, and a hold that fails is logged and lets the mode run', async (t) => {
  const asked = [];
  let fail = false;
  const executeJavaScript = async (source) => {
    asked.push(source);
    if (fail) throw new Error('no page');
  };
  const driver = createDriver({ win: { webContents: { executeJavaScript } } });
  await driver.prepare();
  assert.deepEqual(asked, ['AUR.app.holdTravel()']);
  const logged = t.mock.method(console, 'error', () => {});
  fail = true;
  await driver.prepare();
  assert.deepEqual(logged.mock.calls.map((call) => call.arguments.join(' ')), ['[test-mode] camera travel hold failed: no page']);
});

test('main.js starts a test mode only once the driver has prepared the page', () => {
  const main = require('node:fs').readFileSync(require.resolve('../src/main/main.js'), 'utf8').replace(/\r\n/g, '\n');
  const body = main.slice(main.indexOf('ctx.harness.runTestMode = async () => {'));
  assert.ok(body.length < main.length, 'runTestMode is async');
  const [prepared, dispatched] = [body.indexOf('await driver.prepare();'), body.indexOf('.run(ctx')];
  assert.ok(prepared > 0 && prepared < dispatched, 'the hold is awaited before any mode runs');
});
