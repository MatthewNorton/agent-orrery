// @ts-check
// A settlement on the selected planet's moon. The harbor and lots have one ground frame
// (+Y up, landing corridor to the south). A close inspection clears the neighbouring lots
// and turns the airlock toward -Z so that the rack and the crane share the plot's axes.
'use strict';

(function () {
  const AUR = window.AUR;
  const L = AUR.living;

  // A real generated world above the rim, with the same identity and lighting as the planet
  // above this moon. Its distance follows the sky cube, well beyond the last terrain vertices.
  function horizon(scene, ctx, model) {
    const sky = AUR.addSky(scene, null, ctx.skyLook, ctx.quality.sky);
    const maps = ctx.worldMaps;
    const spec = AUR.worlds.worldSpec(model.projectId, model.name, AUR.sunColor(model.seed));
    const world = AUR.worlds.createWorld(scene, spec, {
      maps, epoch: maps.open(scene), name: 'home world', radius: 26, segments: 48, clouds: true,
    });
    world.globe.isPickable = false;
    world.globe.infiniteDistance = true;
    world.globe.position.set(-316, 29, 490);
    world.globe.rotation.z = -.36;
    world.setSun(new BABYLON.Vector3(-80000, 50000, -49000));
    world.show(512, 1, AUR.worlds.textures.PLACEHOLDER.planet);
    if (spec.rings) scene.activeCamera.onViewMatrixChangedObservable.add(() => world.update(0));
    return {
      setSkyLook: sky.setLook,
      setQuality(tier) {
        sky.setSize(tier.sky);
        world.setClouds(tier.key === 'high');
      },
    };
  }

  // Cache the shadow pass while the settlement is at rest, even as the viewer orbits.
  // In inspection the small frustum resolves the trusswork and the suspended panel.
  /** @param {BABYLON.Scene} scene @param {BABYLON.AbstractMesh} rocks */
  function sunlight(scene, rocks, quality) {
    scene.environmentTexture = AUR.useShipModule('petrel/light-probe').createInspectionProbe(scene);
    const key = new BABYLON.DirectionalLight('sun', new BABYLON.Vector3(.8, -.5, .49).normalize(), scene);
    const origin = key.direction.scale(-129);
    key.diffuse = new BABYLON.Color3(1, .924, .812);
    key.intensity = 3.75;
    key.shadowMinZ = 40;
    key.shadowMaxZ = 220;
    const fill = new BABYLON.HemisphericLight('bounce', BABYLON.Vector3.Up(), scene);
    fill.diffuse = new BABYLON.Color3(.63, .77, 1);
    const shadows = new BABYLON.ShadowGenerator(quality.key === 'low' ? 1024 : 2048, key);
    shadows.usePercentageCloserFiltering = true;
    shadows.bias = .00012;
    shadows.normalBias = .027;
    const refresh = () => shadows.getShadowMap().resetRefreshCounter();
    scene.executeWhenReady(refresh);
    return {
      refresh,
      setQuality(tier) {
        shadows.mapSize = tier.key === 'low' ? 1024 : 2048;
        shadows.filteringQuality = tier.key === 'low'
          ? BABYLON.ShadowGenerator.QUALITY_LOW : BABYLON.ShadowGenerator.QUALITY_MEDIUM;
        shadows.getShadowMap().refreshRate = BABYLON.RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
        refresh();
      },
      illuminate(root, site = null) {
        scene.environmentIntensity = site ? .39 : .21;
        fill.intensity = site ? .34 : .09;
        shadows.setDarkness(site ? .14 : 0);
        key.position.copyFrom(origin);
        if (site) key.position.addInPlace(root.position);
        key.shadowFrustumSize = site ? 19 : 162;
        // Include staged parts even when disabled. They can appear on a seek in either direction.
        const list = root.getChildMeshes();
        if (site) list.push(...site.root.getChildMeshes());
        list.push(rocks);
        shadows.getShadowMap().renderList = list;
        refresh();
      },
    };
  }

  function surveyCamera(scene) {
    /** @type {BABYLON.ArcRotateCamera} */
    const camera = AUR.viewCamera(scene, 'survey', .92, 90, {
      minZ: .16, maxZ: 2400, lowerRadiusLimit: 8, upperRadiusLimit: 360,
      lowerBetaLimit: .08, upperBetaLimit: 1.53, panningSensibility: 0,
    });
    const canvas = scene.getEngine().getRenderingCanvas();
    let distance = 90, width = 90, fitted = 0;
    function resize() {
      const h = Math.max(1, canvas.clientHeight);
      const w = Math.max(1, canvas.clientWidth);
      // Keep the boom above the transport controls. Preserve the viewer's zoom on resize.
      const scale = Math.max(1, .89 * h / Math.max(260, h - 175));
      const radius = Math.max(distance * scale, width * h / w);
      camera.radius = radius * (fitted ? camera.radius / fitted : 1);
      fitted = radius;
    }
    function frame(plot, radius) {
      AUR.stillCamera(camera);
      fitted = 0;
      if (plot) {
        const { x, z } = plot.node.position;
        const height = Math.max(plot.cap.y + 3.98, plot.height);
        camera.setTarget(new BABYLON.Vector3(x, height * .476, z - .25), false, false, true);
        camera.fov = .48;
        camera.alpha = -Math.PI / 2 + .295;
        camera.beta = Math.PI / 2 - .075;
        distance = Math.max(20.1, (height + 2.13) * 2.27);
        width = 27;
      } else {
        // Include the south berth and arrays even before the first file arrives. The outer
        // streets only enter the framing as their lots fill up.
        camera.setTarget(new BABYLON.Vector3(0, 2.35, -Math.max(5, 22 - radius * .38)), false, false, true);
        camera.fov = .74;
        camera.alpha = -Math.PI / 2 - .23;
        camera.beta = Math.PI / 2 - .68;
        distance = Math.max(88, radius * 2.75 + 13);
        width = Math.max(122, radius * 3.2 + 17);
      }
      resize();
    }
    return { frame, resize };
  }

  /**
   * The app owns the engine, the render loop and the build clock. Updates made while watching
   * one build are caught up together when the viewer returns to the colony.
   * @param {BABYLON.Engine} engine
   * @param {(path: string) => void} onPick
   */
  AUR.sceneParts.planet.surface = function createSurface(engine, ctx, model, onPick) {
    const scene = new BABYLON.Scene(engine);
    scene.clearColor = new BABYLON.Color4(.018, .027, .05, 1);
    scene.skipPointerMovePicking = true;
    scene.metadata = { view: 'planet' };
    const camera = surveyCamera(scene);
    const sky = horizon(scene, ctx, model);
    const basin = new BABYLON.TransformNode('basin', scene);
    const [, rocks] = L.terrain(scene, basin);
    const light = sunlight(scene, rocks, ctx.quality);
    const materials = AUR.useShipModule('breakwater/finishes').createFinishes(scene);
    const colony = new BABYLON.TransformNode('outpost', scene);
    colony.parent = basin;
    const yard = new BABYLON.TransformNode('flight line', scene);
    yard.parent = colony;
    L.harbor(scene, yard, materials);
    for (const mesh of yard.getChildMeshes()) mesh.receiveShadows = true;
    const city = L.settlement(scene, colony, materials, model);
    let inspection, extent = -1;
    let growth = [], elapsed = 0;

    function setQuality(tier) {
      sky.setQuality(tier);
      light.setQuality(tier);
    }
    setQuality(ctx.quality);

    function grow(progress) {
      if (L.growPlots(growth, progress)) light.refresh();
      if (progress >= 1) growth.length = 0;
    }
    scene.onBeforeRenderObservable.add(() => {
      if (!growth.length) return;
      elapsed += Math.min(.1, engine.getDeltaTime() / 1000);
      grow(elapsed / L.growthSeconds);
    });

    // A live update may add streets, but it never takes control of the viewer's camera.
    function showColony(animate, reset) {
      const { changed, moving } = city.sync(model, null, false, false, animate && !AUR.reducedMotion());
      if (changed || reset) light.illuminate(colony);
      if (moving.length) {
        if (growth.length) grow(1);
        growth = moving;
        elapsed = 0;
        grow(0);
      }
      if (reset) {
        extent = 0;
        for (const lot of model.sites) if (model.visits.has(lot.path)) extent = Math.max(extent, lot.radius);
        camera.frame(null, extent);
      }
    }
    function sync(animate = false) {
      if (!inspection) showColony(animate, extent < 0);
    }
    function overview() {
      inspection?.site.stop();
      inspection = null;
      yard.setEnabled(true);
      showColony(false, true);
    }
    function paint(fraction) {
      if (!inspection) return null;
      const phase = L.sequence.phaseAt(inspection.plan, fraction);
      inspection.site.paint(phase);
      light.refresh();
      return phase;
    }
    function focus(path) {
      const file = model.files.get(path);
      if (!file || !model.visits.get(path)) return null;
      if (growth.length) grow(1);
      inspection?.site.stop();
      yard.setEnabled(false);
      city.sync(model, path, false, true, false);
      const plot = city.plots[file.plot];
      const site = city.site();
      site.start(plot);
      const plan = L.sequence.assemblyPlan(plot.decks, plot.kind);
      inspection = { site, plan };
      light.illuminate(plot.node, site);
      camera.frame(plot);
      return plan;
    }

    scene.onPointerObservable.add((event) => {
      if (inspection || event.event.button !== 0) return;
      const index = event.pickInfo?.pickedMesh?.metadata?.plot;
      const path = model.sites[index]?.path;
      if (path && model.visits.has(path)) onPick(path);
    }, BABYLON.PointerEventTypes.POINTERPICK);

    return {
      scene, sync, overview, focus, paint, setQuality, setSkyLook: sky.setSkyLook, resize: camera.resize,
      dispose() { AUR.disposeView(scene); },
    };
  };
})();
