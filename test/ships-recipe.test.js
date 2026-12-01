'use strict';

// A built ship model kept as data (src/renderer/ships/recipe.js) and what ships/models.js does with
// it, on the real Babylon build (a NullEngine and a stand-in canvas): a model is built once, and
// every later scene gets the same hull without its build.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const BABYLON = require('babylonjs');
const { withCanvas, onNullScene } = require('../scripts/lib/ship-fingerprint.js');
const { sameItems } = require('./support/ship-assets');
const { loadShipModels: load } = require('./support/ships-models');

const SLOTS = ['albedoTexture', 'bumpTexture', 'metallicTexture', 'emissiveTexture'];
const SAMPLED = ['wrapU', 'wrapV', 'anisotropicFilteringLevel', 'gammaSpace', 'coordinatesIndex', 'level', 'uScale', 'vScale', 'uOffset', 'vOffset', 'hasAlpha', 'noMipmap', 'samplingMode'];
const SET = ['metallic', 'roughness', 'alpha', 'transparencyMode', 'backFaceCulling', 'environmentIntensity', 'specularIntensity', 'directIntensity', 'emissiveIntensity',
  'useRoughnessFromMetallicTextureAlpha', 'useRoughnessFromMetallicTextureGreen', 'useMetallnessFromMetallicTextureBlue', 'useAmbientOcclusionFromMetallicTextureRed'];
const COLORS = ['albedoColor', 'emissiveColor'];
const COAT = ['isEnabled', 'intensity', 'roughness'];

// A canvas whose every pixel is one shade: a new canvas gets a shade no other has, and drawing
// another canvas on it gives it that canvas's. So a map's shade tells whose paint it shows.
let shades = 0;
class ShadedCanvas {
  constructor(width, height) {
    Object.assign(this, { width, height, shade: ++shades });
    const nothing = () => {};
    const image = (wide, high, shade = 0) => ({ width: wide, height: high, data: new Uint8ClampedArray(new Uint32Array(wide * high).fill(shade).buffer) });
    const known = {
      canvas: this,
      drawImage: (source) => { this.shade = source.shade; },
      getImageData: (x, y, wide, high) => image(wide, high, this.shade),
      createImageData: image,
      createLinearGradient: () => ({ addColorStop: nothing }),
      createRadialGradient: () => ({ addColorStop: nothing }),
      measureText: () => ({ width: 0 }),
    };
    this.context = new Proxy(known, { get: (target, key) => (key in target ? target[key] : nothing), set: () => true });
  }
  getContext() { return this.context; }
}
const shadeOf = (map) => map.getContext().canvas.shade;

// Runs `work(AUR, first, second)` with the models loaded once and two scenes of one engine, as
// two views of the app are. The engine records which way up a painted map was uploaded, as WebGL does.
const onTwoScenes = (work) => withCanvas(() => {
  globalThis.OffscreenCanvas = ShadedCanvas;
  return onNullScene(BABYLON, (first) => {
    const engine = first.getEngine();
    engine.updateDynamicTexture = (texture, canvas, invertY) => { texture.invertY = invertY || false; };
    return work(load(), first, new BABYLON.Scene(engine));
  });
});

const digest = (numbers) => crypto.createHash('sha256').update(Buffer.from(numbers.buffer)).digest('hex');
// The boxes a hull and each of its sub-meshes are culled by. A built hull's come from the numbers
// its build wrote and a made one's from the 32-bit floats the frame draws, a rounding apart.
const boxesOf = (hull) => [hull, ...hull.subMeshes].flatMap((bounded) => {
  const { minimum, maximum } = bounded.getBoundingInfo().boundingBox;
  return [...minimum.asArray(), ...maximum.asArray()];
});
const sameBoxes = (a, b) => assert.ok(boxesOf(a).length === boxesOf(b).length && boxesOf(a).every((side, i) => Math.abs(side - boxesOf(b)[i]) < 1e-5), 'culled by the same boxes');

// A hull as plain data: its geometry as the frame draws it (32-bit floats, hashed: the yard has
// three million of them), and each finish as Babylon serializes it without its maps, with the maps
// it holds by slot (their names, their paint, how they are sampled and which way up they were
// uploaded) and the tone curve it wears.
function described(hull) {
  const finishes = hull.material.subMaterials.map((finish) => {
    const worn = [...SLOTS, 'reflectionTexture'].map((slot) => [slot, finish[slot]]);
    for (const [slot] of worn) finish[slot] = null;
    const json = finish.serialize();
    for (const [slot, map] of worn) finish[slot] = map;
    delete json.uniqueId;
    return {
      json: JSON.stringify(json),
      // What the models' sources set on a finish, read off it: a recipe carries a finish through
      // serialize() too, so the line above alone would not notice what serialize() leaves out.
      set: [...SET.map((key) => finish[key]), ...COLORS.map((key) => finish[key].asArray()), ...COAT.map((key) => finish.clearCoat[key])],
      maps: SLOTS.map((slot) => finish[slot] && [finish[slot].name, finish[slot].getSize(), shadeOf(finish[slot]),
        finish[slot].getInternalTexture().invertY, ...SAMPLED.map((key) => finish[slot][key])]),
      toneMapped: finish.imageProcessingConfiguration.toneMappingEnabled,
    };
  });
  return {
    name: hull.name, material: hull.material.name, sideOrientation: hull.sideOrientation, vertexCount: hull.getTotalVertices(),
    vertices: Object.fromEntries(hull.getVerticesDataKinds().map((kind) => [kind, digest(new Float32Array(hull.getVerticesData(kind)))])),
    indices: digest(new Uint32Array(hull.getIndices())),
    parts: hull.subMeshes.map((part) => [part.materialIndex, part.verticesStart, part.verticesCount, part.indexStart, part.indexCount]),
    finishes,
  };
}

for (const id of ['petrel', 'petrel-ring', 'breakwater']) {
  test(`${id} is built once: a second scene gets the same hull, with finishes and maps of its own, without the build`, () => {
    onTwoScenes((AUR, first, second) => {
      const model = AUR.shipModels.model(id);
      let builds = 0;
      const build = model.build;
      model.build = (scene) => { builds++; return build(scene); };

      const built = AUR.shipModels.container(first, model).meshes[0];
      const made = AUR.shipModels.container(second, model).meshes[0];
      assert.equal(builds, 1, 'the second scene builds nothing');
      assert.deepEqual(described(made), described(built));
      sameBoxes(made, built);
      assert.ok(built.material.subMaterials.some((finish) => finish.albedoTexture && finish.albedoTexture.getInternalTexture().invertY),
        'a painted map is uploaded flipped, and its copy the same way');

      // Nothing of the second scene's hull is the first scene's.
      assert.ok(made.getScene() === second, 'the hull is the second scene\'s');
      const mine = (hull) => [hull.material, ...hull.material.subMaterials, ...hull.material.subMaterials.flatMap((finish) => finish.getActiveTextures())];
      for (const item of mine(made)) {
        assert.ok(item.getScene() === second, item.name);
        assert.ok(!mine(built).includes(item), item.name + ' is the second scene\'s own');
      }
      // A map two finishes share is one texture in the second scene too.
      const count = (hull) => new Set(hull.material.subMaterials.flatMap((finish) => SLOTS.map((slot) => finish[slot]).filter(Boolean))).size;
      assert.equal(count(made), count(built));

      // Both scenes go, as a view's does when another opens: the built maps with the first, and
      // with the second the maps drawn from the kept canvases. What was kept is still whole.
      const whole = described(made);
      const engine = second.getEngine();
      first.dispose();
      second.dispose();
      assert.deepEqual(described(AUR.shipModels.container(new BABYLON.Scene(engine), model).meshes[0]), whole);
      assert.equal(builds, 1);
    });
  });
}

test('a hull made from what was kept is a container as a built one is: it owns its materials and maps, and takes them with it', () => {
  onTwoScenes((AUR, first, second) => {
    const model = AUR.shipModels.model('petrel');
    AUR.shipModels.container(first, model);
    const held = AUR.shipModels.container(second, model);
    assert.equal(second.meshes.length, 0, 'held out of the scene');
    assert.equal(held.materials.length, held.meshes[0].material.subMaterials.length);
    assert.ok(held.textures.length > 0);
    const [{ reflectionTexture }] = held.materials;
    held.dispose();
    // What stays is the scene's: the reflections, for the next model finished under them, and
    // the lookup texture a scene's first PBR material makes.
    assert.equal(second.materials.length + second.multiMaterials.length + second.geometries.length, 0);
    assert.ok(sameItems(second.textures, [reflectionTexture, second.environmentBRDFTexture]), 'only the scene\'s own textures stay');
  });
});

test('the models of a scene finished under one probe share it, made once', () => {
  onTwoScenes((AUR, first, second) => {
    const [petrel, ringed, yard] = ['petrel', 'petrel-ring', 'breakwater'].map((id) => AUR.shipModels.model(id));
    assert.deepEqual([ringed.probe, yard.probe], [petrel.probe, petrel.probe]);
    let probes = 0;
    const probe = petrel.probe;
    petrel.probe = ringed.probe = yard.probe = (scene) => { probes++; return probe(scene); };
    const reflections = (scene, model) => new Set(AUR.shipModels.container(scene, model).meshes[0].material.subMaterials.map((finish) => finish.reflectionTexture));
    const [a, b, c] = [petrel, ringed, yard].map((model) => reflections(first, model));
    assert.equal(probes, 1);
    assert.equal(a.size, 1);
    assert.ok(sameItems([...b, ...c], [...a, ...a]), 'all three under the one probe');
    const other = reflections(second, yard);
    assert.equal(probes, 2, 'a scene has reflections of its own');
    assert.ok([...other][0] !== [...a][0], 'not the first scene\'s');
    assert.ok([...other][0].getScene() === second, 'made in the second scene');
  });
});

test('a model that cannot be kept whole is built in every scene, and says so once', () => {
  onTwoScenes((AUR, first, second) => {
    const logged = [];
    AUR.log = (...parts) => logged.push(parts.join(' '));
    const petrel = AUR.shipModels.model('petrel');
    let builds = 0;
    // A finish holding a map that was not painted on a canvas: a file's, which a recipe does not carry.
    const odd = {
      ...petrel, id: 'odd',
      build: (scene) => {
        builds++;
        const root = petrel.build(scene);
        root.getChildMeshes(false).find((mesh) => mesh.material).material.ambientTexture = new BABYLON.Texture(null, scene);
        return root;
      },
    };
    for (const scene of [first, second, first]) {
      assert.equal(AUR.shipModels.container(scene, odd).meshes[0].material.subMaterials.length, 24);
    }
    assert.equal(builds, 3);
    assert.equal(logged.filter((line) => /odd/.test(line)).length, 1, logged.join('\n'));
    assert.match(logged.find((line) => /odd/.test(line)), /built again in each view/);
  });
});

test('a recipe that fails part-way leaves nothing of the hull in the scene', () => {
  onTwoScenes((AUR, first, second) => {
    const model = AUR.shipModels.model('petrel');
    const finishes = AUR.shipModels.container(first, model).meshes[0].material.subMaterials.length;
    const counts = () => [second.meshes, second.materials, second.multiMaterials, second.textures, second.geometries].map((list) => list.length);
    AUR.shipModels.container(second, model).dispose();
    const clean = counts();
    const logged = [];
    AUR.log = (...parts) => logged.push(parts.join(' '));
    let builds = 0;
    const build = model.build;
    model.build = (scene) => { builds++; return build(scene); };

    // A failure that is not the recipe's is thrown as it is: what was kept stays, and nothing is built.
    const probe = model.probe;
    model.probe = () => { throw new Error('no reflections'); };
    try {
      assert.throws(() => AUR.shipModels.container(second, model), /no reflections/);
    } finally {
      model.probe = probe;
    }
    assert.equal(builds, 0);
    assert.deepEqual(counts(), clean);

    const parse = BABYLON.Material.Parse;
    let parsed = 0;
    BABYLON.Material.Parse = function (...args) {
      if (++parsed === 5) throw new Error('no such finish');
      return parse.apply(this, args);
    };
    // The hull is built where what was kept failed, and the half-made one is gone from the scene.
    let held;
    try {
      held = AUR.shipModels.container(second, model);
    } finally {
      BABYLON.Material.Parse = parse;
    }
    assert.equal(builds, 1, 'built in the scene where the recipe failed');
    assert.equal(held.meshes[0].material.subMaterials.length, finishes);
    held.dispose();
    assert.deepEqual(counts(), clean);

    // What was kept failed once: it is not tried in every view after. The model is built again.
    for (const scene of [second, first]) {
      assert.equal(AUR.shipModels.container(scene, model).meshes[0].material.subMaterials.length, finishes);
    }
    assert.equal(builds, 3, 'and in each scene after');
    assert.deepEqual(logged, ['Ship model petrel cannot be made from what was kept (no such finish); it is built again in each view.']);
  });
});
