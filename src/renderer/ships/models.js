// @ts-check
// Ship models built in code. A model flies the rank of a manifest hull, or the ranks of several:
// ship-assets.js asks here for the hull to fly and for its container (the ship as one mesh that
// every ship of the model in a scene instances: built once, and made for each later scene from
// what that build left, ships/recipe.js), ships/livery.js for what a ship's
// hull wears, the views for the lights and the nozzles. A model keeps the finishes it was
// authored with, so it brings its own reflections, tone curve and lights, and no other light of
// the view reaches it.
'use strict';

/**
 * @import { HullEntry } from '../ship-assets.js'
 * @typedef {object} ShipModel one ship, built by its converted modules under ships/<id>/source/
 * @property {string} id also the id of the hull it flies as; in a later one of its own ranks,
 *   `<id>-<n>`, n counting those ranks from 1 (the ringed Petrel's Capital is `petrel-ring-2`)
 * @property {Array<{ hull: string, size?: number }>} replaces the ranks it takes, lowest first: the
 *   manifest hull whose rank it takes, and its longest side there in the fleet's units (the
 *   manifest's Scout file is one unit long), one unit when not given
 * @property {{ scale: number, offset: number[] }} correction to the fleet's frame: its longest
 *   side one unit, centred along its length and across its span, nose on +Z (the offset is in the
 *   model's own units)
 * @property {(scene: BABYLON.Scene) => BABYLON.TransformNode} build one ship with its materials
 * @property {(scene: BABYLON.Scene) => BABYLON.BaseTexture} probe the reflections its finishes were tuned under
 * @property {Record<string, number | { lamps: string, halos?: boolean }>} trim by material name: a
 *   surface that becomes a trim light in the ship color (the number is how hot it emits;
 *   AUR.shipModels.TRIM_LIGHT is a light, less is a lit panel), or one whose emissive map (its
 *   lamps, painted in the color named) shows that color instead; `halos` when the map paints other
 *   colors around them as well, which it then shows in the ship color too
 * @property {() => Array<{ position: number[], radius: number }>} nozzles in the model's own units
 * @property {import('./plate.js').ShipPlate} [plate] the stock plate its maps carry, which a ship's
 *   hull apart in focus mode letters with the ship's own name (ships/plate.js)
 */

(function () {
  const AUR = window.AUR;
  // Outside the cameras' default mask like AUR.SHIP_LAYER, and apart from it: the model lights
  // reach only meshes with this bit and every other light skips them (the fleet's key and rim
  // reach only AUR.SHIP_LAYER).
  const LAYER = 0x20000000;
  // The inspection lights the models' finishes were tuned under.
  const LIGHTS = [
    { name: 'model-sun', direction: [0.55, -0.95, -0.74], hex: '#fff1e3', intensity: 2.55, radius: 0.065 },
    { name: 'model-rim', direction: [-0.82, -0.23, 0.75], hex: '#ecdbce', intensity: 0.82, radius: 0.13 },
    { name: 'model-fill', direction: [-0.13, 0.94, -0.31], hex: '#f1e6dc', intensity: 1.78, radius: 0.27 },
  ];
  const EXPOSURE = 1.02;
  // Trim lights emit hotter than the key light leaves the hull, so a line reads as a light, not
  // paint: its core runs toward white and the glow pass blooms the ship color around it.
  const TRIM_LIGHT = 1.5;
  // A wide surface, or a long thin one, glows in the ship color as a lit panel, not a lamp.
  const TRIM_PANEL = 0.55;
  const { MAP_SLOTS, sampling, withoutMaps } = AUR.shipRecipe;
  const TEXTURE_SLOTS = [...MAP_SLOTS, 'reflectionTexture'];
  // The scene lists a build adds to.
  const BUILT = ['meshes', 'transformNodes', 'materials', 'multiMaterials', 'textures'];

  // A rank a model flies in: the manifest hull it replaces, the id its hull flies under there, and
  // the model's correction at its size there.
  /** @typedef {{ hull: string, model: ShipModel, id: string, correction: ShipModel['correction'] }} TakenRank */
  /** @type {Map<string, TakenRank>} */
  const ranks = new Map(); // replaced hull id -> the rank a model takes from it
  /** @type {Map<string, HullEntry>} */
  const hulls = new Map(); // replaced hull id -> the hull entry the model flies as
  /** @type {Map<string, TakenRank>} */
  const flown = new Map(); // the id a model hull flies under -> its rank

  /** @type {Map<string, ShipModel>} */
  const models = new Map(); // id -> the model registered under it
  /** @type {WeakMap<BABYLON.Scene, Map<ShipModel['probe'], BABYLON.BaseTexture>>} */
  const probes = new WeakMap(); // scene -> the reflections its models are finished under, by what makes them

  /**
   * A model takes ranks no other has, and flies under ids no other does: nothing is registered of
   * one that does not.
   * @param {ShipModel} model
   */
  function register(model) {
    const refuse = (why) => { throw new Error('Ship model ' + model.id + ' ' + why + '.'); };
    if (models.has(model.id)) refuse('is registered already');
    // In a later rank its hull flies as `<id>-<n>`, which another model may have for its own id.
    const taking = model.replaces.map(({ hull, size = 1 }, rank) => ({
      hull, model, id: rank ? model.id + '-' + (rank + 1) : model.id,
      correction: { ...model.correction, scale: model.correction.scale * size },
    }));
    for (const { hull, id } of taking) {
      if (ranks.has(hull)) refuse('cannot replace ' + hull + ': ' + ranks.get(hull).model.id + ' does');
      if (taking.filter((other) => other.hull === hull).length > 1) refuse('cannot replace ' + hull + ': it names it twice');
      if (flown.has(id)) refuse('cannot fly as ' + id + ': ' + flown.get(id).model.id + ' does');
    }
    models.set(model.id, model);
    for (const rank of taking) {
      ranks.set(rank.hull, rank);
      flown.set(rank.id, rank);
    }
  }

  /** A registered model, for one built on it: a station wears the trim of the ships parked on it. @param {string} id */
  function modelOf(id) {
    const model = models.get(id);
    if (!model) throw new Error('Ship model ' + id + ' is not registered.');
    return model;
  }

  /**
   * The hull to fly for a manifest hull: the model that replaces it, in its rank and at its size
   * there, else itself.
   * @param {HullEntry} hull @returns {HullEntry}
   */
  function inPlaceOf(hull) {
    const taken = ranks.get(hull.id);
    if (!taken) return hull;
    const { model, id, correction } = taken;
    // The file names no file: it keys the model's container, templates and materials in a scene,
    // one for every rank it flies. The id names the rank, so a promotion between two of them
    // rebuilds the hull at its new size.
    return AUR.memo(hulls, hull.id, () => ({
      id, file: 'model:' + model.id, family: hull.family, role: hull.role, minBuilds: hull.minBuilds, correction, model,
    }));
  }

  /**
   * One built ship, dressed, held out of the scene as one mesh with a sub-mesh per finish. It owns
   * the materials and textures it was built with, so disposing it releases them as a file's
   * container does; they stay in the scene, which marks its materials dirty when it changes.
   */
  function container(scene, model) {
    const count = () => Object.fromEntries(BUILT.map((list) => [list, scene[list].length]));
    let counts = count();
    // What was added to a scene list since the count, less the BRDF lookup texture a scene's first
    // PBR material makes: that is the scene's, and every later PBR material uses it.
    const made = (list) => scene[list].slice(counts[list]).filter((item) => item !== scene.environmentBRDFTexture);
    const kept = AUR.shipRecipe.kept(model.id);
    let held;
    try {
      // The reflections are the scene's, made once for every model finished under them, and no
      // container's: they go with the scene, so the count starts again after them.
      const probe = AUR.memo(AUR.memo(probes, scene, () => new Map()), model.probe, () => model.probe(scene));
      counts = count();
      held = dressed(scene, model, probe);
    } catch (error) {
      // A build that fails part-way disposes what it made (reflections that failed half-made too).
      for (const list of BUILT) {
        for (const item of made(list)) AUR.disposeLogged(item, item.name + ' from a failed build of ' + model.id);
      }
      // It throws its own cause, unless what failed was what was kept of the model: that is
      // dropped by then, and the model is built here instead.
      if (kept && !AUR.shipRecipe.kept(model.id)) return container(scene, model);
      throw error;
    }
    held.materials.push(...made('materials'));
    held.multiMaterials.push(...made('multiMaterials'));
    held.textures.push(...made('textures'));
    return held;
  }

  /**
   * A part as a mesh: a model may instance the parts it repeats, and a merge takes no instance, so
   * each gets a mesh on its source's geometry, standing where the instance stands. The instance
   * stays, since parts under it stand on it, and goes with the built root.
   * @param {BABYLON.AbstractMesh} part @returns {BABYLON.Mesh}
   */
  function solid(part) {
    // A value per instance (a color, say) has no place in a merged mesh: the merge would drop it.
    const instanced = Object.keys(part.instancedBuffers || {});
    if (instanced.length) throw new Error(`${part.name} uses instanced values (${instanced.join(', ')}), which a merged hull cannot keep.`);
    if (!(part instanceof BABYLON.InstancedMesh)) return /** @type {BABYLON.Mesh} */ (part);
    const source = part.sourceMesh;
    const mesh = new BABYLON.Mesh(part.name, part.getScene(), part.parent);
    source.geometry.applyToMesh(mesh);
    mesh.material = source.material;
    mesh.sideOrientation = source.sideOrientation;
    mesh.position.copyFrom(part.position);
    mesh.rotation.copyFrom(part.rotation);
    mesh.rotationQuaternion = part.rotationQuaternion && part.rotationQuaternion.clone();
    mesh.scaling.copyFrom(part.scaling);
    return mesh;
  }

  /**
   * The model as one mesh, a sub-mesh per finish. Its build runs once: a scene after the first
   * makes the hull from what that build left (ships/recipe.js), in a fraction of the time.
   * @returns {BABYLON.Mesh}
   */
  function shaped(scene, model) {
    const made = AUR.shipRecipe.remade(scene, model.id);
    if (made) return made;
    const root = model.build(scene);
    const parts = root.getChildMeshes(false).map(solid);
    // A part wears one finish: the probe, the tone curve and the fade go on its one material, and
    // a part with none would be merged into the first finish.
    const odd = parts.find((part) => !part.material || part.material instanceof BABYLON.MultiMaterial);
    if (odd) throw new Error(`${odd.name} of ${model.id} wears ${odd.material ? 'several finishes' : 'no finish'}; a model gives each part one.`);
    // Every mesh of a hull is placed and culled once per ship, so its parts, thirty-odd or two
    // hundred, become one mesh, grouped by finish: one draw per finish for all the ships of a template.
    const hull = BABYLON.Mesh.MergeMeshes(parts, true, true, undefined, false, true);
    if (!hull) throw new Error(`${model.id} did not merge into one mesh: it has no parts, or Babylon could not merge them.`);
    root.dispose();
    hull.name = model.id;
    hull.material.name = model.id + ' finishes';
    AUR.shipRecipe.remember(model.id, hull);
    return hull;
  }

  function dressed(scene, model, probe) {
    const hull = shaped(scene, model);
    // The model's own tone curve, on its materials only: the scene keeps its own.
    const image = new BABYLON.ImageProcessingConfiguration();
    image.toneMappingEnabled = true;
    image.toneMappingType = BABYLON.ImageProcessingConfiguration.TONEMAPPING_ACES;
    image.exposure = EXPOSURE;
    for (const material of /** @type {BABYLON.PBRMaterial[]} */ (/** @type {BABYLON.MultiMaterial} */ (hull.material).subMaterials)) {
      material.reflectionTexture = probe;
      material.imageProcessingConfiguration = image;
      AUR.fadeWithMesh(material);
    }
    const held = new BABYLON.AssetContainer(scene);
    held.meshes.push(hull);
    held.removeAllFromScene();
    return held;
  }

  // Material.clone() would clone each texture too (and give a painted one a blank canvas): a copy
  // shares the model's. The model's finish gets its maps back whether or not the clone is made,
  // and a copy that cannot take them is not left in the scene.
  /** @param {BABYLON.PBRMaterial} material @param {string} name */
  function copyMaterial(material, name) {
    const scene = material.getScene();
    const count = scene.materials.length;
    const textures = TEXTURE_SLOTS.map((slot) => material[slot]);
    let copy;
    try {
      copy = withoutMaps(material, TEXTURE_SLOTS, () => material.clone(name));
    } catch (error) {
      // A clone that failed once made: its copy is not left in the scene.
      for (const partial of scene.materials.slice(count)) AUR.disposeLogged(partial, 'A failed copy of ' + material.name);
      throw error;
    }
    return AUR.dressed(copy, (made) => {
      TEXTURE_SLOTS.forEach((slot, i) => { made[slot] = textures[i]; });
      made.imageProcessingConfiguration = material.imageProcessingConfiguration;
    });
  }

  /**
   * Each pixel in grey, in place: its luminance, linearized as the frame reads the map and encoded
   * back as the map was painted.
   * @param {Uint8ClampedArray} data RGBA
   */
  function greyPixels(data) {
    const color = new BABYLON.Color3();
    const greys = new Map(); // each color the map paints -> its grey, worked out once
    for (let i = 0; i < data.length; i += 4) {
      const painted = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
      let grey = greys.get(painted);
      if (grey === undefined) {
        const light = color.set(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255).toLinearSpaceToRef(color).toLuminance();
        grey = color.set(light, light, light).toGammaSpaceToRef(color).r * 255;
        greys.set(painted, grey);
      }
      data[i] = data[i + 1] = data[i + 2] = grey;
    }
  }

  /**
   * A new map the size of `map`, sampled as it is, with what `paint(ctx)` paints on it.
   * @param {BABYLON.DynamicTexture} map @param {string} name @param {(ctx: any) => void} paint
   */
  function mapCopy(map, name, paint) {
    const { width, height } = map.getSize();
    return AUR.dressed(new BABYLON.DynamicTexture(name, { width, height }, map.getScene(), !map.noMipmap, map.samplingMode), (copy) => {
      Object.assign(copy, sampling(map));
      paint(copy.getContext());
      copy.update();
    });
  }

  /** A painted map read in grey, sampled as the map is. @param {BABYLON.DynamicTexture} map @param {string} name */
  function greyMap(map, name) {
    const { width, height } = map.getSize();
    const image = map.getContext().getImageData(0, 0, width, height);
    greyPixels(image.data);
    return mapCopy(map, name, (ctx) => ctx.putImageData(image, 0, 0));
  }

  /**
   * A trim light in the ship color: a dark surface, so the light adds no white, and the color as
   * the emission (the PBR emissive slot is linear: linearized, the frame shows the exact hex).
   * @param {BABYLON.PBRMaterial | BABYLON.StandardMaterial} material standard when a hull file's own could not be cloned
   * @param {BABYLON.Color3} tint
   */
  function trimLight(material, tint, intensity = TRIM_LIGHT) {
    const surface = tint.scale(0.25);
    if ('albedoColor' in material) {
      material.albedoColor = surface.toLinearSpace();
      material.emissiveIntensity = intensity;
    } else {
      material.diffuseColor = surface;
    }
    material.emissiveColor = tint.toLinearSpace();
  }

  /**
   * What a ship's hull wears: the model's own finishes, except its trim, which is copied once per
   * palette into `materials` (the scene's hull materials and the grey maps they share, released
   * with them).
   * @param {Map<string, any>} materials @param {ShipModel} model @param {string} palette
   * @param {string} hex the ship color
   * @param {BABYLON.PBRMaterial | BABYLON.MultiMaterial} base the hull's material, or one of its finishes
   * @returns {BABYLON.PBRMaterial | BABYLON.MultiMaterial}
   */
  function material(materials, model, palette, hex, base) {
    const whole = base instanceof BABYLON.MultiMaterial;
    const role = model.trim[base.name];
    if (!role && !whole) return base;
    return AUR.memo(materials, model.id + ':' + palette + ':' + base.name, () => {
      if (base instanceof BABYLON.MultiMaterial) {
        return AUR.dressed(new BABYLON.MultiMaterial(base.name + ' ' + palette, base.getScene()), (worn) => {
          worn.subMaterials = base.subMaterials.map((finish) =>
            material(materials, model, palette, hex, /** @type {BABYLON.PBRMaterial} */ (finish)));
        });
      }
      return AUR.dressed(copyMaterial(base, base.name + ' ' + palette), (copy) => {
        /** @type {BABYLON.Color3} */
        const tint = AUR.color3(hex);
        if (typeof role !== 'number') {
          // The map times the emissive color is what shows, and the level the model lights its
          // lamps to is its emissive color's brightest channel (a tinted one loses its tint).
          const painted = AUR.color3(role.lamps).toLinearSpace();
          const shown = tint.toLinearSpace();
          const { r, g, b } = base.emissiveColor;
          const level = Math.max(r, g, b);
          if (role.halos) {
            // The frame linearizes the map and the glow pass does not, so only a map without a hue
            // of its own shows the ship color in both: read in grey, its lamps show it at that
            // level and the rest of it as much dimmer as it is. One grey map serves every palette.
            copy.emissiveTexture = AUR.memo(materials, model.id + ':grey:' + base.name,
              () => greyMap(/** @type {BABYLON.DynamicTexture} */ (base.emissiveTexture), base.name + ' in grey'));
            copy.emissiveColor = shown.scale(level / painted.toLuminance());
            return;
          }
          // With the painted color divided out, the frame shows the ship color. The glow pass
          // reads the map without linearizing it, so lamps painted in a warm color bloom bluer
          // than the ship color: on a Codex Scout, a faint blue bloom around the hull's hairline
          // guide lamps with the chase camera at its closest.
          copy.emissiveColor = new BABYLON.Color3(
            shown.r / Math.max(painted.r, 0.01), shown.g / Math.max(painted.g, 0.01), shown.b / Math.max(painted.b, 0.01)).scale(level);
          return;
        }
        copy.albedoTexture = null;
        copy.emissiveTexture = null;
        trimLight(copy, tint, role);
      });
    });
  }

  /**
   * The model lights of a view that lights its ships; they stay where the finishes expect them.
   * They are all that lights a model hull: a material draws four lights at most, so the view's
   * own lights, the ones it has and the ones it adds later, are kept off it.
   */
  function lights(scene) {
    const own = new Set();
    const keepOff = (light) => { if (!own.has(light)) light.excludeWithLayerMask |= LAYER; };
    for (const { name, direction, hex, intensity, radius } of LIGHTS) {
      const light = new BABYLON.DirectionalLight(name, BABYLON.Vector3.FromArray(direction), scene);
      light.radius = radius;
      own.add(AUR.layerLight(light, intensity, AUR.color3(hex).toLinearSpace(), LAYER));
    }
    scene.lights.forEach(keepOff);
    scene.onNewLightAddedObservable.add(keepOff);
  }

  /**
   * A model hull's stern nozzles in the ship root's frame (the root carries the display scale,
   * the hull's correction its rank's size), or null when the hull is not a model's.
   * @param {string} hullId the id a hull flies under (`inPlaceOf` gives a model hull's)
   */
  function nozzles(hullId) {
    const hull = flown.get(hullId);
    if (!hull) return null;
    const { scale, offset } = hull.correction;
    const shift = BABYLON.Vector3.FromArray(offset);
    return hull.model.nozzles().map(({ position, radius }) => ({
      position: BABYLON.Vector3.FromArray(position).addInPlace(shift).scaleInPlace(scale),
      radius: radius * scale,
    }));
  }

  AUR.shipModels = { LAYER, TRIM_LIGHT, TRIM_PANEL, register, model: modelOf, inPlaceOf, container, material, copyMaterial, mapCopy, trimLight, lights, nozzles };
})();
