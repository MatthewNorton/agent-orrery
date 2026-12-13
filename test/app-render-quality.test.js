'use strict';

// src/renderer/app/render-quality.js: the graphics tier picked in Settings.

const assert = require('node:assert/strict');
const test = require('node:test');
const { fakeDocument } = require('./support/fake-dom');
const { runRenderer } = require('./support/renderer-source');

test('render quality: a tier picked is stored, sets the engine\'s scale and the view\'s detail, and drops the travel streak kept', () => {
  const real = { AUR: { ProjectVcsStatus: { FILTERS: { ALL: 'all' } }, worlds: { textures: { create: () => ({}) } } } };
  runRenderer('app/state.js', { window: real });
  const { const: C, state } = real.AUR.app;
  const document = fakeDocument(['render-quality', 'render-quality-value', 'render-quality-scale']);
  const window = { devicePixelRatio: 2, matchMedia: () => ({ matches: false }), addEventListener() {} };
  runRenderer('util.js', { window, document });
  const calls = [];
  let scale = 1;
  Object.assign(window.AUR, { storedJson: (key, fallback) => fallback, storeJson: (...args) => calls.push(['stored', ...args]) });
  window.AUR.app = {
    const: C,
    state: { renderQuality: state.renderQuality, engine: { getHardwareScalingLevel: () => scale, setHardwareScalingLevel: (level) => { scale = level; } },
      activeView: { setQuality: (tier) => calls.push(['view', tier.key]) } },
    dropTravelStreak: () => calls.push(['dropped']),
  };
  runRenderer('app/render-quality.js', { window, document });
  window.AUR.app.wireRenderQuality();
  const input = document.getElementById('render-quality');
  input.value = '0';
  input.fire('change');
  const low = C.RENDER_QUALITIES[0];
  assert.deepEqual([calls, scale], [[['stored', C.RENDER_QUALITY_STORAGE_KEY, low.key], ['dropped'], ['view', low.key]], 1 / (2 * low.resolution)]);
});
