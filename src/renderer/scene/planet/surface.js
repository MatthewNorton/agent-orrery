// @ts-check
// A live worksite on the selected folder planet. The harbor and lots have one ground frame
// (+Y up, landing corridor to the south). A close inspection clears the neighbouring lots
// and turns the airlock toward -Z so that the rack and the crane share the plot's axes.
'use strict';

(function () {
  const AUR = window.AUR;
  const L = AUR.living;
  const motion = () => AUR.app.state.travel.mode === 'always' || !AUR.reducedMotion();

  // From the surface, the same first moon seen in orbit rises beyond the ridge.
  function horizon(scene, ctx, model) {
    const sky = AUR.addSky(scene, null, ctx.skyLook, ctx.quality.sky);
    const maps = ctx.worldMaps;
    const spec = AUR.worlds.moonSpec(model.projectId, model.name, 0, AUR.sunColor(model.seed));
    const world = AUR.worlds.createWorld(scene, spec, {
      maps, epoch: maps.open(scene), name: 'moon0', radius: 26, segments: 48,
    });
    world.globe.isPickable = false;
    world.globe.infiniteDistance = true;
    world.globe.position.set(-316, 29, 490);
    world.globe.rotation.z = -.36;
    world.setSun(new BABYLON.Vector3(-80000, 50000, -49000));
    world.show(512, 1, AUR.worlds.textures.PLACEHOLDER.planet);
    return {
      setSkyLook: sky.setLook,
      setQuality(tier) {
        sky.setSize(tier.sky);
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

  function surveyCamera(scene, ctx) {
    /** @type {BABYLON.ArcRotateCamera} */
    const camera = AUR.viewCamera(scene, 'survey', .92, 90, {
      minZ: .16, maxZ: 2400, lowerRadiusLimit: 8, upperRadiusLimit: 360,
      lowerBetaLimit: .08, upperBetaLimit: 1.53, panningSensibility: 0,
    });
    const canvas = scene.getEngine().getRenderingCanvas();
    let distance = 90, width = 90, fitted = 0, inspecting = false;
    function resize() {
      const h = Math.max(1, canvas.clientHeight);
      const room = ctx.defaultPanelRoom();
      const w = Math.max(320, canvas.clientWidth - (inspecting ? 0 : room.left + room.right));
      // Keep the boom above the transport controls. Preserve the viewer's zoom on resize.
      const scale = Math.max(1, .89 * h / Math.max(260, h - 175));
      const radius = Math.max(distance * scale, width * h / w);
      camera.radius = radius * (fitted ? camera.radius / fitted : 1);
      fitted = radius;
    }
    function frame(plot, radius) {
      drift = null;
      AUR.stillCamera(camera);
      fitted = 0;
      inspecting = Boolean(plot);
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
        // Keep the whole site in frame for reduced motion and after a building replay.
        radius = Math.max(34, radius);
        camera.setTarget(new BABYLON.Vector3(0, 2.35, -Math.max(5, 22 - radius * .38)), false, false, true);
        camera.fov = .74;
        camera.alpha = -Math.PI / 2 - .23;
        camera.beta = Math.PI / 2 - .68;
        distance = Math.max(88, radius * 2.75 + 13);
        width = Math.max(122, radius * 3.2 + 17);
      }
      resize();
    }
    // Look across the airlock and the working side of the crane. After a drag
    // or zoom the viewer owns this orbit for the rest of the visit.
    let following = motion(), drift = null;
    const M = window.AUR_TRAVEL;
    const pointer = BABYLON.PointerEventTypes;
    scene.onPrePointerObservable.add(() => {
      if (scene.activeCamera !== camera) return;
      following = false;
      drift = null;
    }, pointer.POINTERDOWN | pointer.POINTERWHEEL);

    // Pick a clear sightline through the service lane. The dish can fill the
    // whole frame if a camera arrives behind its bowl on the inside street.
    function approach(plot) {
      const { x, z } = plot.node.position;
      const front = -Math.PI / 2 - plot.node.rotation.y;
      let best = front, clearance = -Infinity;
      for (const yaw of [.48, -.48, .72, -.72, .25, -.25]) {
        const angle = front + yaw, dx = Math.cos(angle), dz = Math.sin(angle);
        function distance(px, pz) {
          const along = Math.min(22, Math.max(0, (px - x) * dx + (pz - z) * dz));
          return Math.hypot(px - x - along * dx, pz - z - along * dz);
        }
        const space = Math.min(distance(L.dishPosition.x, L.dishPosition.z) - 7, distance(0, 0) - 8, 3);
        if (space > clearance) { best = angle; clearance = space; }
      }
      return M.nearestAngle(camera.alpha, best);
    }

    function follow(plot, arriving) {
      if (!following || inspecting || !motion()) return;
      const { x, z } = plot.node.position;
      const target = new BABYLON.Vector3(x * .96, Math.max(2.5, plot.cap.y - .78), z * .96);
      const alpha = approach(plot);
      const from = camera.target.clone(), start = camera.radius;
      const angle = camera.alpha, pitch = camera.beta;
      distance = 16.4;
      width = 16;
      fitted = 0;
      resize();
      const span = BABYLON.Vector3.Distance(from, target);
      const arc = Math.min(1, span / 48);
      const pose = u => {
        const lift = 4 * u * (1 - u) * arc;
        BABYLON.Vector3.LerpToRef(from, target, u, camera.target);
        camera.alpha = angle + (alpha - angle) * u;
        camera.beta = pitch + (1.04 - pitch) * u - .54 * lift;
        camera.radius = start + (fitted - start) * u + 34 * lift;
      };
      if (arriving) pose(1);
      else {
        pose(0);
        drift = { pose, elapsed: 0, duration: .52 + .76 * arc };
        return drift.duration;
      }
    }
    scene.onBeforeRenderObservable.add(() => {
      if (!drift || scene.activeCamera !== camera) return;
      drift.elapsed += Math.min(.1, scene.getEngine().getDeltaTime() / 1000);
      drift.pose(M.smooth(drift.elapsed / drift.duration));
      if (drift.elapsed >= drift.duration) drift = null;
    });
    return { frame, follow, resize };
  }

  /**
   * The app owns the engine, the render loop and the build clock. Updates made while watching
   * one build are caught up together when the viewer returns to the colony.
   * @param {BABYLON.Engine} engine
   * @param {(path: string) => void} onPick
   */
  AUR.sceneParts.planet.surface = function createSurface(engine, ctx, model, onPick, shipId) {
    const scene = new BABYLON.Scene(engine);
    scene.clearColor = new BABYLON.Color4(.018, .027, .05, 1);
    scene.skipPointerMovePicking = true;
    scene.metadata = { view: 'planet' };
    const camera = surveyCamera(scene, ctx);
    const sky = horizon(scene, ctx, model);
    const basin = new BABYLON.TransformNode('basin', scene);
    const [ground, rocks] = L.terrain(scene, basin);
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

    function setQuality(tier) {
      sky.setQuality(tier);
      light.setQuality(tier);
    }
    setQuality(ctx.quality);

    const construction = L.liveConstruction(model, city, camera.follow, () => light.illuminate(colony));
    scene.onBeforeRenderObservable.add(() => {
      if (inspection || AUR.travelDraws(scene)) return;
      if (construction.advance(Math.min(.1, engine.getDeltaTime() / 1000))) light.refresh();
    });

    function sync() {
      if (inspection) return;
      const reset = extent < 0;
      if (reset) {
        extent = 0;
        for (const lot of model.sites) if (model.visits.has(lot.path)) extent = Math.max(extent, lot.radius);
        camera.frame(null, extent);
      }
      const builds = ctx.folderBuilds(model.projectId, model.key);
      const selected = builds.find(b => b.ship.id === shipId);
      construction.sync(new Set(builds.map(b => model.plotPath(b.file))), selected ? model.plotPath(selected.file) : null, motion(), reset);
    }
    function overview() {
      inspection?.site.stop();
      inspection = null;
      yard.setEnabled(true);
      extent = -1;
      sync();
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
      if (inspection) inspection.site.stop();
      else construction.suspend();
      yard.setEnabled(false);
      city.sync(model, { path });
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
      if (inspection || AUR.travelDraws(scene) || event.event.button !== 0) return;
      const index = event.pickInfo?.pickedMesh?.metadata?.plot;
      const path = model.sites[index]?.path;
      if (path != null && model.visits.has(path)) onPick(path);
    }, BABYLON.PointerEventTypes.POINTERPICK);

    return {
      currentWork: construction.current,
      travelAnchor: route => route.projectId === model.projectId &&
        route.landing && route.view === 'planet' && route.planetName === model.name
        ? { mesh: ground, closeUp: true } : null,
      scene, sync, overview, focus, paint, setQuality, setSkyLook: sky.setSkyLook, resize: camera.resize,
      dispose() { AUR.disposeView(scene); },
    };
  };
})();
