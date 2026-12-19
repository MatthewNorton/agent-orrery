'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const BABYLON = require('babylonjs');
const { loadUtilLayer, runRenderer } = require('./support/renderer-source');

test('the history sun and folder stay on their CSS tracks and leave the live scene intact', (t) => {
  const engine = new BABYLON.NullEngine({ renderWidth: 1600, renderHeight: 800, textureSize: 256,
    deterministicLockstep: false, lockstepMaxSteps: 1 });
  t.after(() => engine.dispose());
  const system = new BABYLON.Scene(engine);
  const window = {};
  const AUR = loadUtilLayer(window, BABYLON);
  for (const file of ['scene/common', 'procedural-worlds', 'worlds/noise', 'worlds/classes', 'worlds/maps',
    'worlds/textures', 'worlds/shaders', 'worlds/material', 'worlds/sun', 'scene/system/history']) {
    runRenderer(file + '.js', { window, self: window, BABYLON, navigator: {} });
  }
  AUR.addSky = () => {}; // no baked cube on the NullEngine
  AUR.log = () => {};
  const maps = AUR.worlds.textures.create();
  const data = { project: { id: 'system', seed: 42 }, planets: [{ name: 'Source', key: 'source' }] };
  const sky = AUR.sceneParts.system.history(engine, data, {
    worldMaps: { ...maps, request: assert.fail }, skyLook: 'distant', quality: { key: 'balanced', sky: 1536 },
  });
  const { scene } = sky;
  const rect = { left: 20, top: 32, width: 800, height: 400 };
  engine.getRenderingCanvas = () => ({ getBoundingClientRect: () => rect });
  function position(mesh) {
    scene.updateTransformMatrix(true);
    const viewport = new BABYLON.Viewport(rect.left, rect.top, rect.width, rect.height);
    const p = BABYLON.Vector3.Project(mesh.position, BABYLON.Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
    return [Math.round(p.x), Math.round(p.y)];
  }
  const folder = { id: 'a', bucket: 'source', key: 'source', x: 606, y: 121 };
  sky.place(505, 248, [folder]);
  const planet = scene.getMeshByName('history-planet');
  const sun = scene.getMeshByName('history-sun');
  assert.deepEqual(position(sun), [505, 248]);
  sun.isReady(true); // the NullEngine prepares shader defines without compiling for a GPU
  assert.ok(sun.subMeshes[0].materialDefines.NORMAL, 'the photosphere gets its normal varying');
  assert.deepEqual(position(planet), [606, 121]);
  rect.width = 600;
  rect.height = 300;
  sky.place(350, 170, [{ ...folder, x: 200, y: 271 }]);
  assert.deepEqual(position(planet), [200, 271], 'reuses and realigns the existing world');
  sky.place(350, 170, [folder, { ...folder, id: 'b', bucket: 'Source', x: 210 }]);
  assert.equal(scene.meshes.filter(mesh => mesh.name === 'history-planet').length, 2, 'case twins get separate worlds');
  sky.place(350, 170, [{ ...folder, key: null }]);
  assert.ok(planet.isDisposed(), 'a folder no longer on the page releases its mesh');
  assert.equal(scene.getMeshByName('history-planet'), null, 'no invented planet for an unplaced edit');
  sky.dispose();
  assert.deepEqual(engine.scenes, [system]);
});
