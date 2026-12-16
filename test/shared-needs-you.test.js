'use strict';

// src/main/shared/needs-you.js against the renderer's util.js, a classic script that cannot require
// it and keeps its own copy.

const test = require('node:test');
const assert = require('node:assert/strict');
const { NEEDS_YOU_LABELS, needsYou } = require('../src/main/shared/needs-you');
const { runRenderer } = require('./support/renderer-source');

function rendererUtil() {
  const window = {};
  runRenderer('util.js', { window });
  return window.AUR;
}

test('main and the renderer agree on which attention needs you', () => {
  const AUR = rendererUtil();
  for (const attention of [...Object.keys(AUR.ATTENTION), null, undefined, 'other']) {
    assert.equal(needsYou(attention), AUR.needsYou(attention), String(attention));
  }
});

test('a notification labels what an agent waits on in the renderer\'s words', () => {
  const AUR = rendererUtil();
  const waiting = Object.keys(AUR.ATTENTION).filter((attention) => AUR.needsYou(attention));
  assert.deepEqual(Object.keys(NEEDS_YOU_LABELS).sort(), waiting.sort());
  for (const attention of waiting) assert.equal(NEEDS_YOU_LABELS[attention], AUR.ATTENTION[attention].label, attention);
});
