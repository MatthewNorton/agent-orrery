// @ts-check
// The timeline draws over this quiet, face-on system. Only the visible folders have globes.
// The live system keeps its camera, ships and planet positions for the return trip.
'use strict';

/** @import { SystemData } from '../../../types/contract' */
/** @typedef {{ id: string, bucket: string, key: string | null, x: number, y: number }} HistoryPlanet */

(function () {
  const AUR = window.AUR;
  const UNIT = 0.1; // scene units per CSS pixel on the plane of the chart
  const TILT = 0.22; // near the system's north pole, keeping its rings and sky in view

  /** @param {BABYLON.Engine} engine @param {SystemData} system @param {any} ctx */
  function build(engine, system, ctx) {
    const scene = new BABYLON.Scene(engine);
    scene.detachControl(); // the chart owns all input
    scene.clearColor = AUR.color4('#04050a', 1);
    const origin = BABYLON.Vector3.Zero();
    const camera = new BABYLON.ArcRotateCamera('history-camera', -Math.PI / 2, TILT, 100, origin, scene);
    AUR.addSky(scene, null, ctx.skyLook, ctx.quality.sky);

    const W = AUR.worlds;
    const sunHex = AUR.sunColor(system.project.seed);
    const diameter = 46 * UNIT;
    // The photosphere plugin reads vNormalW. StandardMaterial supplies that varying
    // only with a light in the scene, even on the emissive sun.
    new BABYLON.HemisphericLight('history-light', BABYLON.Vector3.Up(), scene);
    const sun = BABYLON.MeshBuilder.CreateSphere('history-sun', { diameter, segments: 32 }, scene);
    sun.material = AUR.unlitMaterial(scene, 'history-sun', AUR.color3(sunHex));
    const fx = W.createSun(scene, sun, { diameter, glow: null, tier: ctx.quality.key });
    scene.onBeforeRenderObservable.add(() => fx.update(engine.getDeltaTime() / 1000));

    const maps = ctx.worldMaps;
    const epoch = maps.open(scene);
    const worlds = new Map();
    function makeWorld(id, name) {
      let world;
      try {
        const spec = W.worldSpec(system.project.id, name, sunHex);
        world = W.createWorld(scene, spec, {
          name: 'history-planet', radius: 7 * UNIT, segments: 16, clouds: false, maps, epoch,
        });
        // The system's 64px preview map already covers the entire 14px globe. No worker
        // request or full-size upload when paging through a long list of folders.
        const width = W.textures.PLACEHOLDER.system;
        world.show(width, 1, width);
        world.setSun(origin);
        worlds.set(id, world);
        return world;
      } catch (error) {
        world?.dispose();
        AUR.log('history planet not drawn', error && error.message);
        return null;
      }
    }

    /** @param {number} cx @param {number} cy @param {HistoryPlanet[]} planets */
    function place(cx, cy, planets) {
      const rect = engine.getRenderingCanvas().getBoundingClientRect();
      camera.radius = UNIT / AUR.unitsPerPixel(scene, rect.height);
      camera.targetScreenOffset.set((cx - rect.left - rect.width / 2) * UNIT, (rect.top + rect.height / 2 - cy) * UNIT);
      const keep = new Set();
      for (const p of planets) {
        if (p.key === null) continue; // unplaced edits have no planet
        const name = AUR.planetOfBuild(system.planets, p)?.name ?? p.bucket;
        const world = worlds.get(p.id) || makeWorld(p.id, name);
        if (!world) continue;
        keep.add(p.id);
        // All globes share the sun's depth. The camera's up vector at this tilt
        // converts screen y without introducing foreshortening along the tracks.
        const up = (cy - p.y) * UNIT;
        world.globe.position.set((p.x - cx) * UNIT, up * Math.sin(TILT), up * Math.cos(TILT));
        world.update(0); // ring shadows only need updating when their planet moves
      }
      for (const [id, world] of worlds) {
        if (keep.has(id)) continue;
        world.dispose();
        worlds.delete(id);
      }
    }

    return { scene, place, dispose: () => scene.dispose() };
  }

  AUR.sceneParts.system.history = (engine, system, ctx) => AUR.buildView(build, engine, system, ctx);
})();
