// Planet close-up: one large generated world (worlds/material.js) with its air, clouds and
// rings, generated moons, and this project's ships orbiting with name labels. The detail map
// lands after the view opens; readiness is held until it does, unless a travel's camera draws it
// (kit 15 D3; kit/SPEC.md §2).
'use strict';

(function () {
  const AUR = window.AUR;

  AUR.views.planet = function (engine, data, ctx) {
    if (data.surface) return AUR.app.surfaceView(engine, data, ctx);
    const store = ctx.store;
    const pd = data.planet;
    const projectId = data.projectId;
    const name = data.name;
    const project = pd.project;

    const scene = new BABYLON.Scene(engine);
    scene.clearColor = AUR.color4('#04050a', 1);
    scene.ambientColor = new BABYLON.Color3(0.06, 0.07, 0.1);

    const PDIA = 12;
    const camera = AUR.viewCamera(scene, 'pcam', 1.24, PDIA * 1.9, {
      lowerRadiusLimit: PDIA * 1.15, upperRadiusLimit: PDIA * 4,
      lowerBetaLimit: 0.2, upperBetaLimit: 1.55, panningSensibility: 0, minZ: 0.05,
    });

    if (data.orbit) Object.assign(camera, data.orbit.camera);
    const key = new BABYLON.DirectionalLight('key', new BABYLON.Vector3(0.55, -0.35, 0.75), scene);
    key.intensity = 1.6;
    const hemi = new BABYLON.HemisphericLight('h', new BABYLON.Vector3(0, 1, 0), scene);
    hemi.intensity = 0.22;

    const glow = new BABYLON.GlowLayer('pglow', scene, { blurKernelSize: 64 });
    glow.intensity = 0.5;

    const sky = AUR.addSky(scene, glow, ctx.skyLook, ctx.quality.sky);
    const gui = AUR.guiLayer(scene);

    // ---- planet ----
    const W = AUR.worlds;
    const { SIZES, PLACEHOLDER } = W.textures;
    const maps = ctx.worldMaps;
    const epoch = maps.open(scene);
    let tier = ctx.quality;
    const sunHex = AUR.sunColor(project.seed);
    // Where the shaders' sun stands, and the way the key light the ships use shines: from SUNWARD at
    // rest, and from a camera travel's pose for it while one flies to or from the system (setTravelPose).
    const SUNWARD = key.direction.scale(-1).normalize();
    const restSun = SUNWARD.scale(1e5); // where it stands at rest, which a travel is told (travelAnchor)
    const sunPosition = restSun.clone();
    const worldOpts = { segments: 64, clouds: true, glow, maps, epoch };
    const world = W.createWorld(scene, W.worldSpec(projectId, name, sunHex), { ...worldOpts, name: 'planet', radius: PDIA / 2 });
    const planet = world.globe;
    planet.metadata = { worldType: world.spec.cls };
    // Tilted from a parent node, so the globe spins about its own axis.
    const TILT = 0.35;
    const tilt = new BABYLON.TransformNode('planet-tilt', scene);
    tilt.rotation.z = TILT;
    planet.parent = tilt;
    world.setSun(sunPosition);
    world.setClouds(tier.key === 'high');

    // D3 (world.show): the best cached map now, 512 soon if nothing that good is cached, then the
    // detail map. The scene stays unready (shots and polish harnesses wait on it) until the
    // detail map of the latest tier is bound or 6 s pass; a tier change replaces the one waited for.
    const opened = performance.now();
    const detail = { swapMs: null, heldReady: false };
    let hold = {};
    scene.addPendingData(hold);
    const release = () => {
      if (!hold) return;
      scene.removePendingData(hold);
      hold = null;
      clearTimeout(holdTimer);
    };
    const holdTimer = setTimeout(release, 6000);
    // Released with the scene too, also when the build fails after this (AUR.buildView). A travel's
    // camera shows the planet as a cut does, with the best map at hand, so readiness waits for no detail map.
    scene.onDisposeObservable.addOnce(release);
    scene.onActiveCameraChanged.add(() => { if (AUR.travelDraws(scene)) release(); });
    let latest = null;
    const showDetail = () => {
      const shown = latest = world.show(SIZES[tier.key].detail, 3, PLACEHOLDER.planet);
      shown.then((bound) => {
        if (!bound || shown !== latest) return;
        if (detail.swapMs == null) Object.assign(detail, { swapMs: Math.round(performance.now() - opened), heldReady: hold !== null });
        release();
      });
    };
    showDetail();

    scene.metadata = {
      view: 'planet',
      providerStats() {
        return AUR.sceneProviderStats(scene);
      },
      worldStats() {
        return {
          view: 'planet', ...W.sceneStats(scene, maps, epoch, tier.key), planets: [], sun: null,
          detail: { name, mapWidth: world.mapWidth, swapMs: detail.swapMs, heldReady: detail.heldReady, source: world.source },
        };
      },
    };

    // ---- moons ----
    const moons = [];
    const MOON_SIZE = { min: 0.8, max: 1.9 }; // diameter
    // In planet diameters; ships orbit beyond it. Moons keep clear of the world's rings and air by
    // more than their own radius, so none passes through them.
    const clear = (world.outerRadius + MOON_SIZE.max / 2) / PDIA + 0.02;
    const MOON_ORBIT = { min: Math.max(0.9, clear), max: Math.max(1.4, clear + 0.2) };
    (function buildMoons() {
      const rand = AUR.mulberry32(AUR.fnv1a(projectId + ':moons:' + name));
      const nm = 1 + Math.floor(rand() * 2);
      for (let i = 0; i < nm; i++) {
        const md = MOON_SIZE.min + rand() * (MOON_SIZE.max - MOON_SIZE.min);
        const moon = W.createWorld(scene, W.moonSpec(projectId, name, i, sunHex), { ...worldOpts, name: 'moon' + i, radius: md / 2, segments: 48 });
        moon.globe.isPickable = false;
        moon.setSun(sunPosition);
        moon.show(512, 1, PLACEHOLDER.planet);
        moons.push({
          world: moon, mesh: moon.globe, r: PDIA * (MOON_ORBIT.min + rand() * (MOON_ORBIT.max - MOON_ORBIT.min)), a: rand() * 6.28,
          speed: (0.006 + rand() * 0.006) * (rand() > 0.5 ? 1 : -1),
          tilt: (rand() - 0.5) * 0.8, yoff: (rand() - 0.5) * PDIA * 0.4,
        });
      }
    })();

    // ---- ships ----
    const ships = new Map();
    const SIZE = AUR.SHIP_SIZE.planet;
    const MOON_SHELL = PDIA * (MOON_ORBIT.max + 0.1); // beyond the outermost moon and half a moon
    AUR.shipLights(scene);
    function buildShip(s) {
      const { mesh, tint, providerKey, scale } = AUR.shipMesh(scene, s, 'p', SIZE);
      const rand = AUR.mulberry32(AUR.fnv1a(s.id));
      const label = AUR.label(gui, s.name, { fontSize: 12, mono: true, mesh, offsetY: -20 });
      const rec = {
        id: s.id, mesh, label, tint, providerKey, scale,
        r: MOON_SHELL + rand() * PDIA * 0.25, a: rand() * 6.28,
        speed: (AUR.MOTION.planetShipOrbitMin +
          rand() * AUR.MOTION.planetShipOrbitRange) * (rand() > 0.5 ? 1 : -1),
        tilt: (rand() - 0.5) * 0.7, yoff: (rand() - 0.5) * PDIA * 0.5,
      };
      ships.set(s.id, rec);
      return rec;
    }
    function removeShip(id) {
      const r = ships.get(id);
      if (!r) return;
      r.label.dispose();
      AUR.disposeMeshAndMaterial(r.mesh);
      ships.delete(id);
    }
    for (const s of store.ships.values()) if (s.project === projectId) buildShip(s);

    if (data.orbit) {
      planet.rotation.y = data.orbit.spin;
      moons.forEach((m, i) => { m.a = data.orbit.moons[i]; });
      for (const ship of ships.values()) ship.a = data.orbit.ships.get(ship.id) ?? ship.a;
    }
    const markers = pd.settlement && !pd.procedural && ctx.folderBuilds ?
      AUR.sceneParts.planet.markers(scene, ctx, pd, PDIA / 2, () => ({
        camera: { alpha: camera.alpha, beta: camera.beta, radius: camera.radius },
        spin: planet.rotation.y, moons: moons.map(m => m.a),
        ships: new Map(Array.from(ships, ([id, ship]) => [id, ship.a])),
      })) : null;

    // ---- animation ----
    const heading = new BABYLON.Vector3();
    scene.onBeforeRenderObservable.add(() => {
      const dt = engine.getDeltaTime() / 1000;
      planet.rotation.y += dt * AUR.MOTION.planetDetailAxialRotation;
      world.update(dt);
      for (const m of moons) {
        m.a += m.speed * dt;
        AUR.orbitPoint(m.a, m.r, m.yoff + Math.sin(m.a) * m.r * m.tilt, m.mesh.position);
        m.world.update(dt);
      }
      const fit = AUR.shipFit(scene, SIZE.minPx);
      for (const r of ships.values()) {
        r.a += r.speed * dt;
        AUR.orbitPoint(r.a, r.r, r.yoff + Math.sin(r.a) * r.r * r.tilt, r.mesh.position);
        const ahead = r.a + Math.sign(r.speed) * 0.025;
        r.mesh.lookAt(AUR.orbitPoint(ahead, r.r, r.yoff, heading));
        AUR.fitShip(fit, r, r.mesh.position);
      }
    });

    function update(batch) {
      if (markers && batch.some(ev => ev.type === 'build' || ev.type.startsWith('ship-'))) markers.update();
      for (const ev of batch) {
        if (ev.type === 'ship-spawned' && ev.ship.project === projectId) {
          if (!ships.has(ev.ship.id)) buildShip(ev.ship);
        } else if (ev.type === 'ship-departed') {
          removeShip(ev.shipId);
        }
      }
    }

    return {
      scene,
      planetData: pd,
      update,
      resize() { markers?.resize(); },
      setQuality(next) {
        tier = next;
        world.setClouds(tier.key === 'high');
        showDetail();
        sky.setSize(next.sky);
      },
      setSkyLook: sky.setLook,
      travelAnchor(route) {
        if (route.projectId !== projectId) return null;
        if (route.landing && route.planetName === name) return { mesh: planet, light: restSun };
        return route.view === 'system' ? { mesh: planet, light: restSun, closeUp: true } : null;
      },
      setTravelFade(level) { gui.rootContainer.alpha = 1 - level; markers?.fade(level); },
      // `level` of the way from rest to the system's pose: no tilt, and lit from `light` (a direction).
      // The globe's shells, its rings and the moons share its sun, so they follow.
      setTravelPose(light, level) {
        tilt.rotation.z = TILT * (1 - level);
        if (light) BABYLON.Vector3.SlerpToRef(SUNWARD, light, level, sunPosition);
        else sunPosition.copyFrom(SUNWARD);
        key.direction.copyFrom(sunPosition).scaleInPlace(-1);
        sunPosition.scaleInPlace(1e5);
      },
      dispose() { AUR.disposeView(scene, gui); },
    };
  };
})();
