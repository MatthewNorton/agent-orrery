'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { NEEDS_YOU_LABELS, needsYou } = require('../src/main/shared/needs-you');

// util.js is a classic renderer script that cannot require shared/needs-you.js, so it keeps its own copy.
function loadRendererUtil() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'util.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: 'util.js' });
  return sandbox.window.AUR;
}

test('main and the renderer agree on which attention needs you', () => {
  const AUR = loadRendererUtil();
  for (const attention of [...Object.keys(AUR.ATTENTION), null, undefined, 'other']) {
    assert.equal(needsYou(attention), AUR.needsYou(attention), String(attention));
  }
});

test('a notification labels what an agent waits on in the renderer\'s words', () => {
  const AUR = loadRendererUtil();
  const waiting = Object.keys(AUR.ATTENTION).filter((attention) => AUR.needsYou(attention));
  assert.deepEqual(Object.keys(NEEDS_YOU_LABELS).sort(), waiting.sort());
  for (const attention of waiting) assert.equal(NEEDS_YOU_LABELS[attention], AUR.ATTENTION[attention].label, attention);
});
