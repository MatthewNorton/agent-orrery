'use strict';

// The system sun's glare (src/renderer/worlds/sun.js), with Babylon faked: its corona and glow
// billboards draw at a share of their strength.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

function loadSun() {
  const strengths = {};
  const AUR = {
    worlds: {
      shaders: {},
      shader: (scene, name) => ({ setColor3() {}, setFloat: (key, value) => { if (key === 'strength') strengths[name] = value; } }),
    },
  };
  const BABYLON = {
    MaterialPluginBase: class {},
    MeshBuilder: { CreatePlane: () => ({ position: { copyFrom() {} } }) },
    Mesh: { BILLBOARDMODE_ALL: 7 },
  };
  runRenderer('worlds/sun.js', { window: { AUR }, BABYLON });
  const sun = { material: { emissiveColor: { clone: () => ({}) } }, position: {} };
  const sunFx = AUR.worlds.createSun({}, sun, { diameter: 1, glow: { addExcludedMesh() {} }, tier: 'high' });
  return { sunFx, strengths };
}

test('the sun\'s corona and glow draw at full strength, and at the share setGlare gives them', () => {
  const { sunFx, strengths } = loadSun();
  const full = { ...strengths };
  sunFx.setGlare(0.5);
  const half = { ...strengths };
  sunFx.setGlare(1);
  assert.deepEqual([full, half, strengths],
    [{ 'sun-corona': 0.45, 'sun-glow': 0.24 }, { 'sun-corona': 0.225, 'sun-glow': 0.12 }, { 'sun-corona': 0.45, 'sun-glow': 0.24 }]);
});
