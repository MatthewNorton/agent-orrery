'use strict';

// The system sun's brightness (src/renderer/worlds/sun.js), with Babylon faked: its photosphere and
// its corona and glow billboards draw at a share of it.

const assert = require('node:assert/strict');
const test = require('node:test');
const { runRenderer } = require('./support/renderer-source');

function loadSun() {
  const strengths = {};
  const plugins = [];
  const AUR = {
    worlds: {
      shaders: {},
      shader: (scene, name) => ({ setColor3() {}, setFloat: (key, value) => { if (key === 'strength') strengths[name] = value; } }),
    },
  };
  const BABYLON = {
    MaterialPluginBase: class { constructor() { plugins.push(this); } },
    MeshBuilder: { CreatePlane: () => ({ position: { copyFrom() {} } }) },
    Mesh: { BILLBOARDMODE_ALL: 7 },
  };
  runRenderer('worlds/sun.js', { window: { AUR }, BABYLON });
  const sun = { material: { emissiveColor: { clone: () => ({}) } }, position: {} };
  const sunFx = AUR.worlds.createSun({}, sun, { diameter: 1, glow: { addExcludedMesh() {} }, tier: 'high' });
  // The share the photosphere's shader is given as the material binds it.
  const photosphere = () => {
    const bound = {};
    plugins[0].bindForSubMesh({ updateFloat: (name, value) => { bound[name] = value; } });
    return bound.sunShare;
  };
  return { sunFx, strengths, plugin: plugins[0], photosphere };
}

test('the sun\'s photosphere, corona and glow draw at full brightness, and at the share setGlare gives them', () => {
  const { sunFx, strengths, photosphere } = loadSun();
  const full = [{ ...strengths }, photosphere()];
  sunFx.setGlare(0.5);
  const half = [{ ...strengths }, photosphere()];
  sunFx.setGlare(1);
  assert.deepEqual([full, half, [strengths, photosphere()]], [
    [{ 'sun-corona': 0.45, 'sun-glow': 0.24 }, 1],
    [{ 'sun-corona': 0.225, 'sun-glow': 0.12 }, 0.5],
    [{ 'sun-corona': 0.45, 'sun-glow': 0.24 }, 1],
  ]);
});

test('the photosphere\'s shader declares the share and scales its color by it', () => {
  const { plugin } = loadSun();
  const { ubo, fragment } = plugin.getUniforms();
  const code = plugin.getCustomCode('fragment').CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR;
  assert.deepEqual([ubo.some((u) => u.name === 'sunShare'), /uniform float sunShare;/.test(fragment), /\* sunShare;\s*\}$/.test(code)], [true, true, true]);
});
