// @ts-check
// Engine plumes in the system view: one ribbon per stern nozzle, anchored on the hull's glow discs
// in the ship's tint and trailing its motion; a dart trails from its tail until its hull arrives.
'use strict';

(function () {
  const AUR = window.AUR;
  // Ribbon history in frames, its blend, the share of the hull's length from the stern that holds
  // its nozzles, the dart's tail and its plume's radius in the dart's own size (AUR.DART_SIZE), and
  // the plume's radius, as a share of its length, of a hull that shows no nozzle.
  const PLUME = Object.freeze({ length: 18, alpha: 0.5, sternShare: 0.25, dartTail: -1, dartRadius: 0.16, bareRadius: 0.08 });

  AUR.sceneParts.system.exhaust = function (view) {
    const { scene, glow } = view;
    const materials = new Map(); // tint -> the plume material every ship of that tint shares
    const hulls = new Map(); // hull id -> its stern nozzles, the same for every ship of that hull
    const dartNozzles = [{ position: new BABYLON.Vector3(0, 0, PLUME.dartTail * AUR.DART_SIZE), radius: PLUME.dartRadius * AUR.DART_SIZE }];

    const plumeMaterial = (tint) => AUR.memo(materials, tint, () => {
      const material = AUR.unlitMaterial(scene, 'plume_' + tint, AUR.color3(tint), PLUME.alpha);
      material.alphaMode = BABYLON.Constants.ALPHA_ADD;
      return material;
    });

    // Each glow island of a hull as a centre and radius in the ship root's frame (the root carries
    // the display scale, so the plumes follow it).
    function glowIslands(root) {
      const toRoot = root.computeWorldMatrix(true).clone().invert();
      const islands = [];
      for (const mesh of root.getChildMeshes(false)) {
        if (!mesh.material || !mesh.material.metadata || mesh.material.metadata.role !== 'glow') continue;
        const positions = mesh.getVerticesData(BABYLON.VertexBuffer.PositionKind);
        const indices = mesh.getIndices();
        if (!positions || !indices) continue;
        const local = mesh.computeWorldMatrix(true).multiply(toRoot);
        const scale = BABYLON.Vector3.TransformNormal(BABYLON.Vector3.Right(), local).length();
        for (const island of AUR.meshIslands(positions, indices)) {
          islands.push({
            position: BABYLON.Vector3.TransformCoordinates(BABYLON.Vector3.FromArray(island.center), local),
            radius: island.radius * scale,
          });
        }
      }
      return islands;
    }

    // The nozzles a ship trails from, found once per hull: the ones its model names (a station
    // names none, and trails nothing), else its hull's stern glow discs, else the end of its hull
    // on its axis (+Z its nose). A dart trails from its tail, and so does a hull that shows no
    // geometry, which has no stern to measure.
    function nozzles(rec) {
      if (!rec.hull) return dartNozzles;
      return AUR.memo(hulls, rec.hull, () => {
        const named = AUR.shipModels.nozzles(rec.hull);
        if (named) return named;
        const box = AUR.shipHullBox(rec.mesh);
        if (!box) return dartNozzles;
        const length = box.max.z - box.min.z;
        const islands = glowIslands(rec.mesh);
        const discs = AUR.sternIslands(islands, length, PLUME.sternShare);
        return discs.length ? discs : [{ position: new BABYLON.Vector3(0, 0, box.min.z), radius: PLUME.bareRadius * length }];
      });
    }

    // Hangs the plumes of the hull the ship flies, which the record then names.
    function attachExhaust(rec) {
      rec.hull = AUR.shipHullId(rec.mesh);
      const material = plumeMaterial(rec.tint);
      rec.plumes = nozzles(rec).map(({ position, radius }, i) => {
        const id = rec.id + '_' + i;
        const anchor = new BABYLON.TransformNode('nz_' + id, scene);
        anchor.parent = rec.mesh;
        anchor.position.copyFrom(position);
        const trail = new BABYLON.TrailMesh('t_' + id, anchor, scene, radius, PLUME.length, true);
        trail.material = material;
        trail.isPickable = false;
        glow.addExcludedMesh(trail); // additive already; the glow pass would draw it a second time
        return { anchor, trail };
      });
    }

    // Hangs the plumes again when the hull under the ship has changed: its arrival under the dart,
    // a promotion. True when it did, so focus mode can fade the new meshes; the ships part asks
    // every frame.
    function refreshExhaust(rec) {
      if (rec.hull === AUR.shipHullId(rec.mesh)) return false;
      detachExhaust(rec);
      attachExhaust(rec);
      return true;
    }

    function detachExhaust(rec) {
      for (const plume of rec.plumes) {
        plume.trail.dispose(); // takes itself out of the glow pass's excluded set
        plume.anchor.dispose();
      }
      rec.plumes = [];
    }

    return { attachExhaust, refreshExhaust, detachExhaust };
  };
})();
