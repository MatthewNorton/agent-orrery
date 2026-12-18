// Helpers shared by the views, and the AUR.sceneParts
// registry the split-off scene/<view>/*.js parts add their builders to.
'use strict';

(function () {
  const AUR = window.AUR;

  AUR.sceneParts = { universe: {}, system: {}, planet: {} };

  // The px the scene keeps clear of the chrome's edges.
  const GAP = 8;
  const shownRect = (id) => {
    const el = document.getElementById(id);
    return AUR.isShown(el) ? el.getBoundingClientRect() : null;
  };

  // The part of the canvas not covered by the fixed chrome: below the top bar, between the rails,
  // above the timeline. Labels and the chrome-occlusion stats both lay out inside it. Given `room`
  // ({ left, right, bottom } px in from those edges, as AUR.app.defaultPanelRoom gives), it stands
  // in for the rails and the timeline, and only the top bar is measured.
  AUR.chromeBounds = function (canvas, room) {
    const edge = (id, side, fallback) => {
      const rect = shownRect(id);
      return rect ? rect[side] : fallback;
    };
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const top = edge('topbar', 'bottom', 0) + GAP;
    // In icon mode either panel container can be the drawer on the left.
    let left = room ? room.left : edge('rail-left', 'right', 0);
    let right = room ? width - room.right : width;
    if (!room) {
      if (document.body.classList.contains('panel-navigation')) {
        left = Math.max(left, edge('panel-navigation', 'right', 0), edge('sidebar', 'right', 0));
      } else right = edge('sidebar', 'left', width);
    }
    left += GAP;
    right -= GAP;
    const bottom = (room ? height - room.bottom : edge('history-bar', 'top', height)) - GAP;
    return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  };

  // Scene units per screen pixel at unit distance from the view's camera: the per-frame constant
  // of the ship size floor, computed once per animate loop. A pixel of the render unless `height`
  // gives the pixels the view is tall in another measure (a CSS pixel of the canvas, a GUI pixel).
  AUR.unitsPerPixel = function (scene, height) {
    const camera = scene.activeCamera;
    if (!camera) return 0;
    return 2 * Math.tan((camera.fov || 0.8) / 2) / Math.max(1, height || scene.getEngine().getRenderHeight());
  };

  // Whether a camera travel's camera (AUR.travelRig, which marks it) draws `scene` instead of the view's own.
  AUR.travelDraws = (scene) => Boolean(scene.activeCamera?.metadata?.travel);

  // What one animate loop needs to size its ships: the camera and the floor per unit of distance.
  AUR.shipFit = function (scene, minPx) {
    return { camera: scene.activeCamera, floorPerUnit: minPx * AUR.unitsPerPixel(scene) };
  };

  // A ship's full scale this frame: its view scale, or what keeps the view's pixel minimum of hull
  // on screen where that is larger.
  AUR.shipScale = function (fit, rec, position) {
    if (!fit.camera) return rec.scale;
    return Math.max(rec.scale, fit.floorPerUnit * BABYLON.Vector3.Distance(fit.camera.globalPosition, position));
  };

  // A ship's display scale this frame: its full scale, less the warp-in growth since `rec.born`
  // (none without one).
  AUR.fitShip = function (fit, rec, position, now) {
    const grow = rec.born == null ? 1 : Math.min(1, 0.3 + 0.7 * (now - rec.born) / 900);
    rec.mesh.scaling.setAll(AUR.shipScale(fit, rec, position) * grow);
  };

  // The box a ship's hull fills in the frame of its mesh, the root that carries the display scale:
  // the same box however the ship is turned or sized that frame. Null while the hull shows no
  // geometry; a node with none (a file's root, a correction) is no part of the box.
  AUR.shipHullBox = function (mesh) {
    const toMesh = mesh.computeWorldMatrix(true).clone().invert();
    const min = new BABYLON.Vector3(Infinity, Infinity, Infinity);
    const max = min.negate();
    for (const part of AUR.nodeFamily(AUR.shipHullNode(mesh))) {
      if (!part.getTotalVertices()) continue;
      const local = part.computeWorldMatrix(true).multiply(toMesh);
      for (const corner of part.getBoundingInfo().boundingBox.vectors) {
        const at = BABYLON.Vector3.TransformCoordinates(corner, local);
        min.minimizeInPlace(at);
        max.maximizeInPlace(at);
      }
    }
    return min.x <= max.x ? { min, max } : null;
  };

  // Ship-only key and rim: hull maps need a viewer-relative key while the planets keep their sun
  // (the studio environment is the fill). The lights follow the active camera each frame and
  // affect only meshes carrying AUR.SHIP_LAYER, which every dart and fleet hull mesh gets at birth
  // (a ship model's hull carries AUR.shipModels.LAYER and its own lights instead).
  const shipLight = (light, intensity, diffuse) => AUR.layerLight(light, intensity, diffuse, AUR.SHIP_LAYER);
  AUR.shipLights = function (scene) {
    const keyDir = new BABYLON.Vector3(0.45, -0.55, 1); // camera-relative: over the right shoulder
    const rimDir = new BABYLON.Vector3(-0.5, -0.3, -1); // and from behind the ship, cool
    const key = shipLight(new BABYLON.DirectionalLight('ship-key', keyDir.clone(), scene), 2.6, new BABYLON.Color3(1, 0.96, 0.9));
    const rim = shipLight(new BABYLON.DirectionalLight('ship-rim', rimDir.clone(), scene), 1.3, new BABYLON.Color3(0.7, 0.82, 1));
    scene.onBeforeRenderObservable.add(() => {
      const camera = scene.activeCamera;
      if (!camera) return;
      camera.getDirectionToRef(keyDir, key.direction);
      camera.getDirectionToRef(rimDir, rim.direction);
    });
    AUR.shipModels.lights(scene); // the ships built in code bring their own
  };

  // Where `mesh` stands as the view's own `camera` frames it, also while a travel's camera draws
  // the scene: its point on the canvas in CSS px, or null behind the camera.
  function meshPoint(camera, canvas, mesh) {
    const engine = camera.getScene().getEngine();
    const [renderWidth, renderHeight] = [engine.getRenderWidth(), engine.getRenderHeight()];
    const transform = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
    const at = BABYLON.Vector3.Project(mesh.computeWorldMatrix(true).getTranslation(), BABYLON.Matrix.IdentityReadOnly,
      transform, camera.viewport.toGlobal(renderWidth, renderHeight));
    if (at.z < 0 || at.z > 1) return null;
    return { x: at.x * canvas.clientWidth / renderWidth, y: at.y * canvas.clientHeight / renderHeight };
  }

  // Whether `mesh` stands in the part of the map the chrome leaves clear (AUR.chromeBounds), `inset`
  // px in from its edges (by default more than half a ship mark).
  AUR.meshInView = function (camera, canvas, mesh, inset = 24) {
    const at = meshPoint(camera, canvas, mesh);
    const b = AUR.chromeBounds(canvas);
    return Boolean(at) && at.x >= b.x + inset && at.x <= b.x + b.width - inset &&
      at.y >= b.y + inset && at.y <= b.y + b.height - inset;
  };

  // Whether `mesh` stands under a piece of the fixed chrome shown.
  AUR.meshUnderChrome = function (camera, canvas, mesh) {
    const at = meshPoint(camera, canvas, mesh);
    return Boolean(at) && AUR.FIXED_CHROME_IDS.some((id) => {
      const r = shownRect(id);
      return r && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom;
    });
  };

  // The mark a Fleet row's "show on the map" puts on a ship (a view's markShip): four corner
  // brackets around `mesh` on the view's GUI layer and its name on a pill under them, both in the
  // ship's provider `tint` (the pill the only filled, colored label on a map) and above every other
  // control on the layer. Sized in CSS pixels: the layer counts device pixels. It shows from the
  // first frame the view's own camera draws (not a travel's), closes in from far out once so the
  // motion leads the eye, holds, then fades; reduced motion keeps it still and takes it away without
  // the fade. It goes with its mesh. `onUp(true)` runs as it is made and `onUp(false)` as it goes,
  // however it goes. Returns its dispose.
  const SHIP_MARK = AUR.SHIP_MARK = Object.freeze({
    size: 44, arm: 12, line: 2, from: 8, closeMs: 700, holdMs: 5000, fadeMs: 800,
    plateY: 40, fontSize: 13, padX: 8, padY: 3, // CSS px; the pill's middle below the ship's
    zIndex: 10, // above the layer's other controls (0)
  });
  const DARK_INK = '#04060b'; // the page's --space: the name on the pill

  function namePlate(gui, mesh, name, tint, k) {
    const { Rectangle, TextBlock } = BABYLON.GUI;
    const plate = new Rectangle('ship-mark-plate');
    Object.assign(plate, {
      thickness: 0, background: tint, cornerRadius: (SHIP_MARK.fontSize * 0.6 + SHIP_MARK.padY) * k,
      adaptWidthToChildren: true, adaptHeightToChildren: true, alpha: 0, isHitTestVisible: false, zIndex: SHIP_MARK.zIndex,
    });
    const text = new TextBlock('ship-mark-name', name);
    const padX = `${SHIP_MARK.padX * k}px`, padY = `${SHIP_MARK.padY * k}px`;
    Object.assign(text, {
      color: DARK_INK, fontSize: SHIP_MARK.fontSize * k, fontFamily: AUR.LABEL_FONTS.mono, fontWeight: '500', resizeToFit: true,
      paddingLeft: padX, paddingRight: padX, paddingTop: padY, paddingBottom: padY,
    });
    plate.addControl(text);
    gui.addControl(plate); // first: a control links to a mesh only once it is in the layer
    plate.linkWithMesh(mesh);
    plate.linkOffsetY = SHIP_MARK.plateY * k;
    return plate;
  }

  AUR.shipMark = function (scene, gui, mesh, { name, tint, onUp = null }) {
    const { Control, Rectangle } = BABYLON.GUI;
    const k = window.devicePixelRatio || 1; // device pixels to a CSS pixel
    const frame = new Rectangle('ship-mark');
    Object.assign(frame, { thickness: 0, alpha: 0, isHitTestVisible: false, zIndex: SHIP_MARK.zIndex });
    for (const horizontalAlignment of [Control.HORIZONTAL_ALIGNMENT_LEFT, Control.HORIZONTAL_ALIGNMENT_RIGHT]) {
      for (const verticalAlignment of [Control.VERTICAL_ALIGNMENT_TOP, Control.VERTICAL_ALIGNMENT_BOTTOM]) {
        for (const [width, height] of [[SHIP_MARK.arm, SHIP_MARK.line], [SHIP_MARK.line, SHIP_MARK.arm]]) {
          const arm = new Rectangle();
          Object.assign(arm, { thickness: 0, background: tint, horizontalAlignment, verticalAlignment, isHitTestVisible: false });
          arm.widthInPixels = width * k;
          arm.heightInPixels = height * k;
          frame.addControl(arm);
        }
      }
    }
    gui.addControl(frame); // first: a control links to a mesh only once it is in the layer
    frame.linkWithMesh(mesh);
    const label = namePlate(gui, mesh, name, tint, k);
    const still = AUR.reducedMotion();
    const size = (n) => { frame.widthInPixels = frame.heightInPixels = SHIP_MARK.size * n * k; };
    size(still ? 1 : SHIP_MARK.from);
    if (onUp) onUp(true);
    let start = null, gone = false;
    const observer = scene.onBeforeRenderObservable.add(() => {
      if (AUR.isNodeDisposed(mesh)) return dispose();
      const now = performance.now();
      if (start === null) {
        if (AUR.travelDraws(scene)) return;
        start = now;
      }
      const t = now - start;
      if (t >= SHIP_MARK.holdMs + (still ? 0 : SHIP_MARK.fadeMs)) return dispose();
      if (!still) size(1 + (SHIP_MARK.from - 1) * (1 - Math.min(1, t / SHIP_MARK.closeMs)) ** 3); // ease-out
      const alpha = Math.min(1, 1 - (t - SHIP_MARK.holdMs) / SHIP_MARK.fadeMs);
      frame.alpha = alpha;
      label.alpha = alpha;
    });
    function dispose() {
      if (gone) return;
      gone = true;
      scene.onBeforeRenderObservable.remove(observer);
      frame.dispose();
      label.dispose();
      if (onUp) onUp(false);
    }
    return dispose;
  };

  // A view's markShip over its `view.ships` records (`mesh`, `tint`): marks ship `id` as `name`
  // (AUR.shipMark), taking the mark off the one before; null only takes it off. A ship out of view
  // asks `frameIf(mesh, fits)` for a framing that puts it in view; one in view leaves the camera
  // where it is. `onUp(record, up)` runs as its mark comes and goes. markShip answers true once
  // marked, false for a ship the view does not draw; for one no framing puts in view, 'covered'
  // when the last framing tried drew it under the chrome, else 'away'. dropShip(id) takes
  // the mark off a ship that leaves.
  AUR.shipMarker = function (view, frameIf, onUp) {
    let marked = null; // { id, dispose }
    function markShip(id, name) {
      if (marked) marked.dispose();
      marked = null;
      const r = id == null ? null : view.ships.get(id);
      if (!r) return false;
      let covered = false;
      const inView = () => {
        const clear = AUR.meshInView(view.camera, view.canvas, r.mesh);
        covered = !clear && AUR.meshUnderChrome(view.camera, view.canvas, r.mesh);
        return clear;
      };
      if (!inView() && !frameIf(r.mesh, inView)) return covered ? 'covered' : 'away';
      const shown = (up) => onUp(r, up);
      marked = { id, dispose: AUR.shipMark(view.scene, view.gui, r.mesh, { name, tint: r.tint, onUp: shown }) };
      return true;
    }
    const dropShip = (id) => { if (marked && marked.id === id) markShip(null); };
    return { markShip, dropShip };
  };

  // Stops what a drag or the wheel left an orbit camera still doing: its turn, tilt, zoom and pan.
  AUR.stillCamera = (camera) => Object.assign(camera, {
    inertialAlphaOffset: 0, inertialBetaOffset: 0, inertialRadiusOffset: 0, inertialPanningX: 0, inertialPanningY: 0,
  });

  // Every view's orbit camera; settings are properties set on it, such as its radius and beta limits.
  AUR.viewCamera = function (scene, name, beta, radius, settings) {
    const camera = new BABYLON.ArcRotateCamera(name, -Math.PI / 2, beta, radius, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(scene.getEngine().getRenderingCanvas(), true);
    Object.assign(camera, { minZ: 0.1, maxZ: 6000, ...settings });
    return AUR.configureComfortCamera(camera);
  };

  // A ship's mesh: a transmission glyph for signals, else its hull, or a dart until the hull loads
  // under it. Names start with prefix; `size` is the view's AUR.SHIP_SIZE entry, and the root
  // carries the resulting scale (the views animate it).
  AUR.shipMesh = function (scene, ship, prefix, size) {
    const tint = AUR.shipTint(ship.id, ship.provider);
    const signal = AUR.isSignalEntity(ship);
    const scale = signal ? size.signal : size.hull * (ship.kind === 'drone' ? AUR.DRONE_SCALE : 1);
    let mesh = signal
      ? AUR.signalMarker(scene, prefix + 'sig_' + ship.id, tint)
      : AUR.ships.instantiate(scene, ship);
    const usedFallback = !signal && !mesh;
    if (usedFallback) mesh = AUR.dartMesh(scene, prefix + 'shp_' + ship.id, tint);
    mesh.scaling.setAll(scale);
    const provider = AUR.markShipMesh(mesh, ship);
    if (usedFallback) AUR.ships.upgrade(scene, ship, mesh);
    return { mesh, tint, providerKey: provider.key, scale };
  };

  // The view `factory` builds. A factory that throws leaves no scene behind: what it had made of
  // one (its sky, its sun, its planets, the map requests it opened) goes before the error is passed on.
  AUR.buildView = function (factory, engine, data, ctx) {
    const before = new Set(engine.scenes);
    try {
      return factory(engine, data, ctx);
    } catch (error) {
      for (const scene of engine.scenes.filter((made) => !before.has(made))) {
        try {
          AUR.ships.dispose(scene);
          scene.dispose();
        } catch (e) { AUR.log('half-built scene not removed:', e && e.message); }
      }
      throw error;
    }
  };

  // The teardown every view ends with, after its own. The scene goes even when a step before it
  // throws, and with it what the view tied to its dispose (its timers, its elements on the page).
  // The cursor is the view's with the pointer: Babylon resets it as a scene lets the pointer go,
  // at its dispose too, and a scene that let it go before (one a travel left) leaves it alone.
  AUR.disposeView = function (scene, gui) {
    try {
      scene.onBeforeRenderObservable.clear();
      scene.onPointerObservable.clear();
      gui?.dispose();
      AUR.ships.dispose(scene);
    } finally {
      scene.dispose();
    }
  };

  // Hull materials are shared per scene and released by AUR.ships.dispose. Any other material is
  // the mesh's own, textures included (a signal marker draws its glyph into one).
  AUR.disposeMeshAndMaterial = function (mesh) {
    if (!mesh) return;
    const material = mesh.material;
    const sharedAssetMaterial = Boolean(mesh.metadata && mesh.metadata.assetHullId);
    mesh.dispose();
    if (material && !sharedAssetMaterial) material.dispose(false, true);
  };
})();
