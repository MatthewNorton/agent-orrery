// @ts-check
// A built ship model kept as data, so only the first scene that flies it pays for its build: a
// view makes its own scene, a mesh and its materials belong to one scene, and a model's build runs
// its modules, paints its maps and merges its parts (a quarter of a second for the yard, nearer a
// half the first time). What is kept is what no scene owns: the merged hull's vertices, each finish
// as Babylon serializes it, and the maps the model painted, as canvases. Making the hull again
// uploads them and builds nothing. Of a map it carries the pixels and how it is sampled (SAMPLED),
// of a finish what serialize() does. Every hull made from them draws from the same kept arrays and
// canvases (the first scene's, the one that was built, has its own), so nothing may write to a
// model hull's vertices or paint on its maps once it is built.
'use strict';

/**
 * @typedef {{ name: string, canvas: any, mipmaps: boolean, samplingMode: number, invertY: boolean,
 *   sampled: Record<string, any> }} KeptMap a painted map and how it is sampled
 * @typedef {{ name: string, material: string, sideOrientation: number,
 *   vertices: Record<string, Float32Array>, indices: Uint32Array,
 *   parts: Array<{ materialIndex: number, verticesStart: number, verticesCount: number, indexStart: number, indexCount: number }>,
 *   finishes: Array<{ json: string, maps: Array<KeptMap | null> }> }} ShipRecipe
 */

(function () {
  const AUR = window.AUR;
  // The slots a model's finish holds a painted map in.
  const MAP_SLOTS = ['albedoTexture', 'bumpTexture', 'metallicTexture', 'emissiveTexture'];
  const SAMPLED = /** @type {const} */ (['wrapU', 'wrapV', 'anisotropicFilteringLevel', 'gammaSpace', 'coordinatesIndex', 'level', 'uScale', 'vScale', 'uOffset', 'vOffset', 'hasAlpha']);

  /** How a texture is sampled, which a copy of it keeps. @param {BABYLON.BaseTexture} map */
  const sampling = (map) => Object.fromEntries(SAMPLED.map((key) => [key, map[key]]));

  /**
   * What `work(maps)` returns, run with the material's `slots` empty: Babylon serializes and clones
   * a material's textures with it. The material gets its maps back whether or not the work is done.
   * @template T @param {BABYLON.Material} material @param {string[]} slots @param {(maps: any[]) => T} work @returns {T}
   */
  function withoutMaps(material, slots, work) {
    const maps = slots.map((slot) => material[slot]);
    try {
      for (const slot of slots) material[slot] = null;
      return work(maps);
    } finally {
      slots.forEach((slot, i) => { material[slot] = maps[i]; });
    }
  }

  /**
   * A canvas of the recipe's own holding what the map shows: the map's canvas goes with its scene.
   * @param {BABYLON.DynamicTexture} map
   */
  function keptCanvas(map) {
    const { width, height } = map.getSize();
    const canvas = map.getScene().getEngine().createCanvas(width, height);
    // Every scene's grey copy of a lamp map reads it: kept where reading is cheap.
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(map.getContext().canvas, 0, 0);
    return canvas;
  }

  /**
   * What makes `hull` again in another scene. Throws for a hull it cannot keep whole: a finish
   * that is not a PBR material's, or one holding a map the model did not paint on a canvas.
   * @param {BABYLON.Mesh} hull one mesh, a sub-mesh per finish @returns {ShipRecipe}
   */
  function keep(hull) {
    /** @type {Map<BABYLON.DynamicTexture, KeptMap>} */
    const maps = new Map();
    /** @param {BABYLON.DynamicTexture} map @returns {KeptMap} */
    const keptMap = (map) => ({
      name: map.name, canvas: keptCanvas(map), mipmaps: !map.noMipmap, samplingMode: map.samplingMode,
      invertY: map.getInternalTexture().invertY, sampled: sampling(map),
    });
    const finishes = /** @type {BABYLON.MultiMaterial} */ (hull.material).subMaterials.map((finish) => {
      if (!(finish instanceof BABYLON.PBRMaterial)) throw new Error(`${finish && finish.name} is not a PBR finish.`);
      const worn = MAP_SLOTS.map((slot) => finish[slot]);
      const odd = finish.getActiveTextures().find((texture) => !worn.includes(texture)) || worn.find((texture) => texture && !(texture instanceof BABYLON.DynamicTexture));
      if (odd) throw new Error(`${finish.name} holds ${odd.name}, which is not a map painted on a canvas.`);
      return withoutMaps(finish, MAP_SLOTS, () => ({
        json: JSON.stringify(finish.serialize()), maps: worn.map((map) => map && AUR.memo(maps, map, () => keptMap(map))),
      }));
    });
    return {
      name: hull.name, material: hull.material.name, sideOrientation: hull.sideOrientation,
      vertices: Object.fromEntries(hull.getVerticesDataKinds().map((kind) => [kind, new Float32Array(hull.getVerticesData(kind))])),
      indices: new Uint32Array(hull.getIndices()),
      parts: hull.subMeshes.map(({ materialIndex, verticesStart, verticesCount, indexStart, indexCount }) =>
        ({ materialIndex, verticesStart, verticesCount, indexStart, indexCount })),
      finishes,
    };
  }

  /**
   * A kept map in `scene`, drawn from the recipes' canvas: nothing paints on a model's map once it
   * is built, and a texture leaves a canvas it was handed alone when it goes.
   * @param {BABYLON.Scene} scene @param {KeptMap} kept
   */
  function paintedMap(scene, kept) {
    const map = new BABYLON.DynamicTexture(kept.name, kept.canvas, scene, kept.mipmaps, kept.samplingMode);
    return AUR.dressed(map, () => {
      Object.assign(map, kept.sampled);
      map.update(kept.invertY);
    });
  }

  /**
   * The kept hull in `scene`, with materials and maps of its own there. A failure part-way leaves
   * what it made in the scene, for its caller to dispose as it does a failed build's.
   * @param {BABYLON.Scene} scene @param {ShipRecipe} recipe @returns {BABYLON.Mesh}
   */
  function make(scene, recipe) {
    const hull = new BABYLON.Mesh(recipe.name, scene);
    for (const [kind, data] of Object.entries(recipe.vertices)) hull.setVerticesData(kind, data, false);
    hull.setIndices(recipe.indices);
    hull.sideOrientation = recipe.sideOrientation;
    hull.releaseSubMeshes();
    for (const part of recipe.parts) {
      new BABYLON.SubMesh(part.materialIndex, part.verticesStart, part.verticesCount, part.indexStart, part.indexCount, hull); // adds itself to the hull
    }
    /** @type {Map<KeptMap, BABYLON.DynamicTexture>} */
    const maps = new Map();
    const worn = new BABYLON.MultiMaterial(recipe.material, scene);
    worn.subMaterials = recipe.finishes.map(({ json, maps: kept }) => {
      const finish = BABYLON.Material.Parse(JSON.parse(json), scene, '');
      MAP_SLOTS.forEach((slot, i) => { if (kept[i]) finish[slot] = AUR.memo(maps, kept[i], () => paintedMap(scene, kept[i])); });
      return finish;
    });
    hull.material = worn;
    return hull;
  }

  /** @type {Map<string, ShipRecipe | null>} model id -> its recipe; null once it cannot be kept or made */
  const recipes = new Map();

  // A model whose hull cannot be kept, or made from what was kept, is built in each view from then on.
  function giveUp(id, what, error) {
    recipes.set(id, null);
    AUR.log(`Ship model ${id} ${what} (${(error && error.message) || error}); it is built again in each view.`);
  }

  /**
   * Model `id`'s hull in `scene` from what was kept of it, or null when nothing is. A recipe that
   * fails is dropped before the failure is passed on (see make): its caller clears up and builds
   * the model there, as every scene after does.
   * @param {BABYLON.Scene} scene @param {string} id
   */
  function remade(scene, id) {
    const recipe = recipes.get(id);
    if (!recipe) return null;
    try {
      return make(scene, recipe);
    } catch (error) {
      giveUp(id, 'cannot be made from what was kept', error);
      throw error;
    }
  }

  /** Keeps the hull model `id`'s first build left. @param {string} id @param {BABYLON.Mesh} hull */
  function remember(id, hull) {
    if (recipes.has(id)) return;
    try {
      recipes.set(id, keep(hull));
    } catch (error) {
      giveUp(id, 'cannot be kept', error);
    }
  }

  /** Whether something is kept of model `id` to make its hull from. @param {string} id */
  const kept = (id) => Boolean(recipes.get(id));

  AUR.shipRecipe = { MAP_SLOTS, sampling, withoutMaps, kept, remade, remember };
})();
