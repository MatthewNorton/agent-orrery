// Galaxy regions on the universe map: each galaxy is a tilted, lifted
// pivot carrying its body (scene/universe/stars.js), an outline and its project glyphs; the
// project layout that places each glyph in its galaxy; and the camera framing that keeps them
// all on screen, with the pan bounds and speed.
'use strict';

(function () {
  const AUR = window.AUR;
  const GALAXY = window.AUR_GALAXY;

  AUR.sceneParts.universe.galaxies = function (view) {
    const { scene, camera, canvas, gui, store, glyphs, galaxies } = view;
    const opening = { alpha: camera.alpha, beta: camera.beta };

    function galaxyLabelText(spec, memberCount) {
      if (spec.key === 'graveyard') {
        return 'GRAVEYARD · ' + memberCount;
      }
      return 'GALAXY · ' + String(spec.label).toUpperCase() + ' · ' + memberCount;
    }

    function buildGalaxyVisual(spec, memberCount) {
      const colorHex = GALAXY.galaxyColor(spec.key);
      const color = AUR.color3(colorHex);
      const dim = spec.key === 'graveyard';
      const pivot = new BABYLON.TransformNode('galaxy:' + spec.key, scene);

      const outline = AUR.orbitRing(scene, 1, colorHex, dim ? 0.03 : 0.05, 0);
      outline.name = 'galaxy-outline:' + spec.key;
      outline.parent = pivot;
      outline.isPickable = false;

      const label = AUR.label(gui, galaxyLabelText(spec, memberCount), {
        fontSize: 12, weight: '700', color: colorHex, outline: 4, mesh: pivot, offsetY: -12,
      });
      label.name = 'galaxy-label:' + spec.key;
      label.isVisible = false;

      const record = {
        key: spec.key, colorHex, color, dim, pivot, outline, label,
        labelOffsetY: -12, labelScreen: null,
      };
      updateGalaxyVisual(record, spec, memberCount);
      galaxies.set(spec.key, record);
      return record;
    }

    function updateGalaxyVisual(record, spec, memberCount) {
      record.radius = spec.radius;
      record.memberCount = memberCount;
      record.labelText = spec.label;
      record.pivot.position.set(spec.x, spec.y, spec.z);
      record.pivot.rotation.set(spec.tiltX, 0, spec.tiltZ);
      record.outline.scaling.set(spec.radius, 1, spec.radius);
      record.label.text = galaxyLabelText(spec, memberCount);
      record.labelWidth = AUR.clamp(record.label.text.length * 7.8, 90, 260);
      view.buildGalaxyStars(record, spec);
    }

    // Called once the galaxy's glyphs have moved to another pivot; disposing the pivot takes the
    // outline with it.
    function disposeGalaxyVisual(record) {
      view.disposeGalaxyStars(record);
      record.label.dispose();
      record.pivot.dispose();
    }

    function rebuildGalaxyLayout() {
      const layout = GALAXY.layoutGalaxyProjects([...store.projects.values()]);
      const galaxySpecs = new Map(layout.galaxies.map((item) => [item.key, item]));
      const projectSpecs = new Map(layout.projects.map((item) => [item.id, item]));
      const memberCounts = new Map();
      for (const item of layout.projects) {
        memberCounts.set(item.galaxyKey, (memberCounts.get(item.galaxyKey) || 0) + 1);
      }

      for (const spec of layout.galaxies) {
        const count = memberCounts.get(spec.key) || 0;
        const record = galaxies.get(spec.key);
        if (record) updateGalaxyVisual(record, spec, count);
        else buildGalaxyVisual(spec, count);
      }

      // Glyphs ride their galaxy's pivot, so the tilt and lift reach them for free.
      for (const g of glyphs.values()) {
        const project = store.projects.get(g.id);
        const spec = projectSpecs.get(g.id);
        const galaxy = spec && galaxies.get(spec.galaxyKey);
        if (!project || !spec || !galaxy) continue;
        g.root.parent = galaxy.pivot;
        g.root.position.set(spec.localX, spec.localY, spec.localZ);
        g.galaxyKey = spec.galaxyKey;
        view.refreshProjectLabel(g, project);
      }

      for (const [key, record] of galaxies) {
        if (galaxySpecs.has(key)) continue;
        disposeGalaxyVisual(record);
        view.forgetGalaxyFields(key);
        galaxies.delete(key);
      }
      view.markLabelLayoutDirty();
      if (galaxies.size === 0) return;
      const box = galaxyBounds();
      if (!reframeCamera(box)) limitPanning(box);
    }

    const framed = { radius: NaN, x: NaN, z: NaN, alpha: NaN, beta: NaN };
    const SKY_REACH = 0.9; // the share of the sky dome's radius the camera may be from its centre
    const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

    // The world-space box of every galaxy's disc, tilt and lift included.
    function galaxyBounds() {
      const min = new BABYLON.Vector3(Infinity, Infinity, Infinity);
      const max = new BABYLON.Vector3(-Infinity, -Infinity, -Infinity);
      const corner = new BABYLON.Vector3();
      for (const galaxy of galaxies.values()) {
        const world = galaxy.pivot.computeWorldMatrix(true);
        for (const [x, z] of CORNERS) {
          BABYLON.Vector3.TransformCoordinatesFromFloatsToRef(x * galaxy.radius, 0, z * galaxy.radius, world, corner);
          min.minimizeInPlace(corner);
          max.maximizeInPlace(corner);
        }
      }
      return { min, max };
    }

    function frameCamera(box = galaxyBounds()) {
      if (galaxies.size === 0) return;
      const { min, max } = box;
      const cx = (min.x + max.x) / 2;
      const cz = (min.z + max.z) / 2;
      const extentX = (max.x - min.x) / 2;
      // Lift shows on screen much like depth does at this pitch, so it widens the depth extent.
      const extentZ = (max.z - min.z) / 2 + Math.max(Math.abs(min.y), Math.abs(max.y));
      // Fit into what the panels leave clear at their default sizes, whatever they do now; the near
      // edge of the tilted ground decides the radius, and the target centres the world in that area.
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const bounds = AUR.chromeBounds(canvas, view.defaultPanelRoom());
      if (bounds.width < 10 || bounds.height < 10) {
        const desiredRadius = Math.max(90, Math.max(extentX, extentZ) * 2.55 + 44);
        camera.upperRadiusLimit = Math.max(320, desiredRadius * 1.25);
        camera.setTarget(new BABYLON.Vector3(cx, 0, cz), false, false, true);
        camera.radius = Math.min(desiredRadius, camera.upperRadiusLimit);
        limitPanning(box);
        return;
      }
      const tanFov = Math.tan(camera.fov / 2);
      const sinB = Math.sin(camera.beta);
      const cosB = Math.max(0.2, Math.cos(camera.beta));
      const rx = extentZ * sinB + extentX * height / (bounds.width * tanFov);
      const rz = extentZ * sinB + extentZ * cosB * height / (bounds.height * tanFov);
      const desiredRadius = Math.max(90, Math.max(rx, rz) * 1.02 + 12);
      camera.upperRadiusLimit = Math.max(320, desiredRadius * 1.25);
      camera.radius = Math.min(desiredRadius, camera.upperRadiusLimit);
      const unit = 2 * camera.radius * tanFov / height;
      const dx = (bounds.x + bounds.width / 2 - width / 2) * unit;
      const dy = (bounds.y + bounds.height / 2 - height / 2) * unit / cosB;
      const right = camera.getDirection(BABYLON.Axis.X);
      const forward = camera.getDirection(BABYLON.Axis.Z);
      const ground = new BABYLON.Vector3(forward.x, 0, forward.z).normalize();
      // The last argument keeps the angles and the radius just fitted; without it Babylon derives
      // them again from where the camera was, and each fit would turn and move the map.
      camera.setTarget(new BABYLON.Vector3(
        cx - right.x * dx + ground.x * dy, 0, cz - right.z * dx + ground.z * dy), false, false, true);
      Object.assign(framed, { radius: camera.radius, x: camera.target.x, z: camera.target.z,
        alpha: camera.alpha, beta: camera.beta });
      limitPanning(box);
    }

    // Frames the whole map as frameCamera does, at the viewer's angles and then at the opening ones
    // (the fit takes the galaxies' X as across the screen, so a turned map can stay cut off), and
    // keeps the first framing where `fits()` holds (a ship a Fleet row shows is in view); otherwise
    // the camera, its limits and the framing it remembers go back to what they were. Whether a
    // framing was kept. The ship's mesh, which a system's frameHomeIf turns to, is not needed here.
    function frameCameraIf(mesh, fits) {
      const before = { alpha: camera.alpha, beta: camera.beta, radius: camera.radius, target: camera.target.clone(),
        upper: camera.upperRadiusLimit, framed: { ...framed } };
      for (const angles of [{}, opening]) {
        Object.assign(camera, angles);
        frameCamera();
        if (fits()) {
          Object.assign(camera, { inertialAlphaOffset: 0, inertialBetaOffset: 0 });
          return true;
        }
      }
      camera.upperRadiusLimit = before.upper;
      Object.assign(camera, { alpha: before.alpha, beta: before.beta });
      camera.setTarget(before.target, false, false, true);
      camera.radius = before.radius;
      Object.assign(framed, before.framed);
      if (galaxies.size > 0) limitPanning(galaxyBounds());
      return false;
    }

    // Re-fit after the layout, the top bar or the window changes, unless the viewer moved the
    // camera: zoomed, panned, turned or tilted it.
    function reframeCamera(box) {
      const untouched = Number.isNaN(framed.radius) || (Math.abs(camera.radius - framed.radius) < 0.5 &&
        Math.abs(camera.target.x - framed.x) < 0.5 && Math.abs(camera.target.z - framed.z) < 0.5 &&
        Math.abs(camera.alpha - framed.alpha) < 1e-3 && Math.abs(camera.beta - framed.beta) < 1e-3);
      if (untouched) frameCamera(box);
      return untouched;
    }

    // Panning stays over the galaxies: the target roams their footprint, and always reaches where
    // it already is (framing shifts it to clear the top bar and the default panels), since Babylon
    // refuses any pan step that would end outside the limit. The sky dome grows to hold the camera
    // zoomed all the way out wherever the target roams, so its edge never shows.
    function limitPanning({ min, max }) {
      const cx = (min.x + max.x) / 2;
      const cz = (min.z + max.z) / 2;
      camera.panningOriginTarget.set(cx, 0, cz);
      camera.panningDistanceLimit = Math.max((max.x - min.x) / 2, (max.z - min.z) / 2,
        Math.hypot(camera.target.x - cx, camera.target.z - cz));
      const reach = Math.hypot(cx, cz) + camera.panningDistanceLimit + camera.upperRadiusLimit;
      view.sky.scaling.setAll(Math.max(1, reach / (view.skyRadius * SKY_REACH)));
    }

    // A drag moves the ground about as far as the pointer at any zoom: Babylon divides the
    // pointer's travel by the sensibility, then lets the pan coast out over panningInertia.
    function updatePanSpeed() {
      const unit = 2 * camera.radius * Math.tan(camera.fov / 2) / Math.max(1, canvas.clientHeight);
      camera.panningSensibility = 1 / (unit * (1 - camera.panningInertia));
    }

    // The first galaxy up close: the kit's proof shot of a body.
    function frameGalaxy() {
      const galaxy = galaxies.values().next().value;
      if (!galaxy) return false;
      camera.setTarget(galaxy.pivot.getAbsolutePosition().clone());
      camera.radius = Math.max(camera.lowerRadiusLimit, galaxy.radius * 2.2);
      camera.beta = 1;
      return true;
    }

    return { rebuildGalaxyLayout, frameCamera, frameCameraIf, reframeCamera, frameGalaxy, updatePanSpeed };
  };
})();
