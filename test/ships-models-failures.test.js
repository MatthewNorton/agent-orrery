'use strict';

// AUR.shipModels on the real Babylon build (a NullEngine and a stand-in canvas): what it refuses,
// and what a build, a registration or a copy that fails leaves behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { onNullScene } = require('../scripts/lib/ship-fingerprint.js');
const { logsOf } = require('./support/renderer-source');
const { sameItems } = require('./support/ship-assets');
const { manifest, loadShipModels: load, onModelScene, leavesOnlyTheScenes } = require('./support/ships-models');

const SCOUT = manifest.hulls.find((hull) => hull.id === 'aur-lance-interceptor-v3');

// Runs `work(scene, models, petrel, AUR)` on a fresh scene.
const onScene = (work) => onModelScene((scene, models, AUR) => work(scene, models, models.inPlaceOf(SCOUT).model, AUR));

test('a build that cannot be merged into one hull is refused by the model\'s name, and leaves nothing in the scene', () => {
  onModelScene((scene, models) => {
    const probe = () => new BABYLON.Texture(null, scene);
    const refused = (id, build, why) => {
      assert.throws(() => models.container(scene, { id, build, probe }), why);
      assert.deepEqual(['meshes', 'transformNodes', 'materials', 'multiMaterials'].map((list) => scene[list].length), [0, 0, 0, 0], id);
    };
    refused('bare', () => new BABYLON.TransformNode('root', scene), /bare did not merge into one mesh: it has no parts, or Babylon could not merge them\./);
    // A color per instance: a merged hull is one mesh, with nowhere to keep it. The part that is
    // instanced is refused, with or without an instance.
    const painted = (instances) => () => {
      const root = new BABYLON.TransformNode('root', scene);
      const arm = BABYLON.MeshBuilder.CreateBox('arm', { size: 1 }, scene);
      arm.parent = root;
      arm.material = new BABYLON.PBRMaterial('arm finish', scene);
      arm.registerInstancedBuffer('color', 4);
      for (let i = 0; i < instances; i++) arm.createInstance('arm ' + i).parent = root;
      return root;
    };
    for (const instances of [0, 2]) refused('painted', painted(instances), /arm(?: \d)? uses instanced values \(color\), which a merged hull cannot keep\./);
  });
});

test('a model takes an id and ranks no other model has, and one that does not is not registered at all', () => {
  const { shipModels: models } = load();
  const petrel = models.model('petrel');
  const scout = models.inPlaceOf(SCOUT);
  const free = manifest.hulls.find((hull) => models.inPlaceOf(hull) === hull);
  assert.throws(() => models.register({ ...petrel, replaces: [{ hull: free.id }] }), /Ship model petrel is registered already\./);
  assert.throws(() => models.register({ ...petrel, id: 'gull', replaces: [{ hull: free.id }, { hull: SCOUT.id }] }), /Ship model gull cannot replace aur-lance-interceptor-v3: petrel does\./);
  assert.throws(() => models.register({ ...petrel, id: 'tern', replaces: [{ hull: free.id }, { hull: free.id }] }), new RegExp(`Ship model tern cannot replace ${free.id}: it names it twice\\.`));
  // A model's later ranks fly as `<id>-<n>`: no model may have that for its id, before it or after.
  const [workhorse, capital] = [5, 20].map((builds) => models.inPlaceOf(manifest.hulls.find((hull) => hull.family === SCOUT.family && hull.minBuilds === builds)));
  assert.deepEqual([workhorse.id, capital.id], ['petrel-ring', 'petrel-ring-2']);
  assert.throws(() => models.register({ ...petrel, id: 'petrel-ring-2', replaces: [{ hull: free.id }] }), /Ship model petrel-ring-2 cannot fly as petrel-ring-2: petrel-ring does\./);
  const other = manifest.hulls.find((hull) => hull !== free && models.inPlaceOf(hull) === hull);
  models.register({ ...petrel, id: 'skua-2', replaces: [{ hull: other.id }] });
  assert.throws(() => models.register({ ...petrel, id: 'skua', replaces: [{ hull: 'one' }, { hull: 'two' }] }), /Ship model skua cannot fly as skua-2: skua-2 does\./);
  assert.equal(models.inPlaceOf(free), free, 'the rank a refused model named first stays free');
  assert.equal(models.inPlaceOf(SCOUT), scout);
  assert.throws(() => models.model('gull'), /not registered/);
  assert.deepEqual([models.nozzles('gull'), models.nozzles('tern')], [null, null]);
});

test('a build that fails part-way leaves nothing of its own in the scene', () => {
  onScene((scene, models, petrel) => {
    // Reflections that fail half-made go too, and the next model's are made afresh.
    const halfMade = (on) => { new BABYLON.Texture(null, on); throw new Error('no probe'); };
    assert.throws(() => models.container(scene, { ...petrel, probe: halfMade }), /no probe/);
    leavesOnlyTheScenes(scene);
    let reflections = null;
    const probe = (on) => (reflections = petrel.probe(on));
    for (const finish of [() => null, () => new BABYLON.MultiMaterial('two finishes', scene)]) { // a part wears one finish
      const build = () => { const root = petrel.build(scene); root.getChildMeshes(false)[0].material = finish(); return root; };
      assert.throws(() => models.container(scene, { ...petrel, build, probe }), /wears (no finish|several finishes); a model gives each part one/);
      leavesOnlyTheScenes(scene, reflections);
    }
    const whole = models.container(scene, { ...petrel, probe });
    assert.equal(whole.meshes.length, 1, 'and the scene can still build the model');
    assert.equal(whole.materials[0].reflectionTexture, reflections, 'under the reflections the scene already has');
  });
});

test('a build that fails part-way and cannot dispose one of its materials throws its own cause, and disposes the rest', () => {
  onScene((scene, models, petrel, AUR) => {
    const logs = logsOf({ AUR });
    const count = scene.materials.length;
    let stuck = null;
    const failing = {
      ...petrel,
      build(on) {
        petrel.build(on);
        stuck = Object.assign(scene.materials[count], { dispose() { throw new Error('no dispose'); } });
        throw new Error('no build');
      },
    };
    assert.throws(() => models.container(scene, failing), /no build/);
    assert.ok(sameItems(scene.materials, [stuck]), 'only the material that could not be disposed stays');
    assert.deepEqual(['meshes', 'transformNodes', 'multiMaterials'].map((list) => scene[list].length), [0, 0, 0]);
    assert.deepEqual(scene.textures.map((texture) => texture === scene.environmentBRDFTexture || !(texture instanceof BABYLON.DynamicTexture)), [true, true],
      'and the scene\'s own textures: its reflections and its BRDF lookup');
    assert.deepEqual(logs, [stuck.name + ' from a failed build of petrel could not be disposed (no dispose).']);
    delete stuck.dispose;
    stuck.dispose();
  });
});

test('a grey copy of a lamp map that cannot be read or painted leaves no map in the scene, and the next is whole', () => {
  onScene((scene, models, petrel) => {
    const base = models.container(scene, petrel).meshes[0].material.subMaterials.find((finish) => finish.name === 'pearl pressure hull');
    const haloed = { ...petrel, trim: { 'pearl pressure hull': { lamps: '#ffb15a', halos: true } } };
    const lamps = base.emissiveTexture;
    const [textures, finishes] = [scene.textures.length, scene.materials.length];
    const context = BABYLON.DynamicTexture.prototype.getContext;
    const failing = (how) => {
      BABYLON.DynamicTexture.prototype.getContext = function () { return how(this, context.call(this)); };
      try {
        assert.throws(() => models.material(new Map(), haloed, 'claude', '#d97757', base), /no pixels|no paint/);
      } finally {
        BABYLON.DynamicTexture.prototype.getContext = context;
      }
      assert.deepEqual([scene.textures.length, scene.materials.length], [textures, finishes]);
    };
    failing((map, held) => (map === lamps ? { getImageData() { throw new Error('no pixels'); } } : held));
    failing((map, held) => (map === lamps ? held : { putImageData() { throw new Error('no paint'); } }));
    const worn = models.material(new Map(), haloed, 'claude', '#d97757', base);
    assert.deepEqual([worn.emissiveTexture.name, scene.textures.length], ['pearl pressure hull in grey', textures + 1]);
  });
});

test('a trim copy that cannot be dressed is not left in the scene, and the next one is made whole', () => onNullScene(BABYLON, (scene) => {
  const models = load().shipModels;
  const lamp = new BABYLON.PBRMaterial('lamp', scene);
  const hull = new BABYLON.MultiMaterial('hull', scene);
  hull.subMaterials = [lamp];
  const model = { id: 'probe', trim: { lamp: { lamps: '#ffb24a' } } };
  const materials = new Map();
  const made = () => [scene.materials.length, scene.multiMaterials.length];
  const before = made();

  const emissive = lamp.emissiveColor;
  lamp.emissiveColor = null; // what a lamp's dressing reads
  lamp.clone('a copy can still be made').dispose();
  assert.throws(() => models.material(materials, model, 'claude', '#ff7a1a', hull), TypeError);
  assert.deepEqual(made(), before, 'neither the lamp copy nor the hull material that was to hold it stays');
  assert.equal(materials.size, 0, 'and nothing half dressed is kept for the next ship');

  lamp.emissiveColor = emissive;
  const worn = models.material(materials, model, 'claude', '#ff7a1a', hull);
  assert.deepEqual(made(), [before[0] + 1, before[1] + 1]);
  assert.notEqual(worn.subMaterials[0], lamp, 'the hull wears the lamp in the ship color');
}));

test('a trim copy that cannot be made leaves the model finish every map it had, and the next copy is whole', () => {
  onScene((scene, models, petrel) => {
    const finish = models.container(scene, petrel).meshes[0].material.subMaterials.find((made) => made.name === 'pearl pressure hull');
    const slots = ['albedoTexture', 'bumpTexture', 'metallicTexture', 'emissiveTexture', 'reflectionTexture'];
    const maps = slots.map((slot) => finish[slot]);
    const mapsOf = (material) => slots.map((slot) => material[slot]);
    const materials = new Map();
    const count = scene.materials.length;
    const wear = () => models.material(materials, petrel, 'claude', '#d97757', finish);
    const clone = finish.clone;

    finish.clone = () => { throw new Error('no clone'); };
    assert.throws(wear, /no clone/);
    assert.ok(sameItems(mapsOf(finish), maps), 'the finish keeps its maps when the clone fails');
    finish.clone = function (name) { // a clone that fails once Babylon has made the copy
      clone.call(this, name);
      throw new Error('no plugins');
    };
    assert.throws(wear, /no plugins/);
    assert.equal(scene.materials.length, count, 'a copy the clone made before it failed is not left in the scene');
    assert.ok(sameItems(mapsOf(finish), maps), 'and the finish keeps its maps');
    finish.clone = function (name) { // and one whose copy cannot be disposed either: the cause is still the clone's
      clone.call(this, name).dispose = () => { throw new Error('no dispose'); };
      throw new Error('no plugins');
    };
    assert.throws(wear, /no plugins/);
    assert.ok(sameItems(mapsOf(finish), maps));
    const kept = scene.materials[scene.materials.length - 1]; // the copy that could not be disposed
    delete kept.dispose;
    kept.dispose();
    finish.getScene = () => { throw new Error('no scene'); }; // a failure before the copy is begun
    assert.throws(wear, /no scene/);
    assert.ok(sameItems(mapsOf(finish), maps), 'the finish keeps its maps whatever fails');
    delete finish.getScene;
    finish.clone = function (name) { // a copy made that cannot take the model's tone curve
      return Object.defineProperty(clone.call(this, name), 'imageProcessingConfiguration', { set() { throw new Error('no tone curve'); } });
    };
    assert.throws(wear, /no tone curve/);
    assert.ok(sameItems(mapsOf(finish), maps), 'and when the copy cannot take them');
    assert.deepEqual([scene.materials.length, materials.size], [count, 0], 'no copy is left in the scene or kept');
    let metallic = finish.metallicTexture; // a map that cannot be taken off, after two that were
    Object.defineProperty(finish, 'metallicTexture', {
      configurable: true,
      get: () => metallic,
      set(value) { if (value === null) throw new Error('no strip'); metallic = value; },
    });
    assert.throws(wear, /no strip/);
    assert.ok(sameItems(mapsOf(finish), maps), 'and when a map cannot be taken off');
    delete finish.metallicTexture;

    delete finish.clone;
    assert.ok(maps.every(Boolean) && sameItems(mapsOf(wear()), maps), 'the next copy shares every map');
  });
});
