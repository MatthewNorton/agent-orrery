// @ts-check
// A SHIP'S LOG session's route on the system map (app/panels/log/route.js): a 2 px line in the
// session's tint through the planets it edited, in order, each leg a curve that bends around the
// sun, following the planets round their orbits; and beside each planet it stopped at, a badge in
// the tint with the numbers of its stops ("1 · 4" for a planet visited twice, "1 – 29 ×15" past
// three visits, "Start · 1" on the session's first stop, on a whole route) over the planet's name.
// A stop whose planet is not drawn is left out and keeps its number, and the route is planned again
// when the view draws a planet. Nothing of it moves on its own, so reduced motion asks nothing more.
//
// The line is a camera-facing strip of its own (two vertices per point, written into one array each
// frame and from it straight into its vertex buffer). Babylon's GreasedLine draws a line in pixels,
// but moving its points means setPoints, which builds its buffers again on every call; its updatable
// offsets leave the widening direction where the points were made.
'use strict';

(function () {
  const AUR = window.AUR;
  const LINE_ALPHA = 0.9;
  const HALF_WIDTH_PX = 1; // a 2 px line
  const PER_LEG = 16; // points sampled on each leg's curve
  const BADGE_INK = '#0b0e14';
  const BADGE_GAP_PX = 8; // CSS px, as the badge's own sizes
  const MARK_NUMBERS = 3; // the most stop numbers a badge lists in full

  /**
   * Where a route goes in a view: the planets of its stops in order, those `find` has, and one mark
   * per planet with the numbers of its stops, the first numbered `first`. Stop 1 is marked "Start"
   * only when the route is `whole`, said as true: the log may have dropped where the session
   * started, so a route that does not say stays without it.
   * @template P
   * @param {{ key: string, planet: string }[]} stops
   * @param {(stop: { key: string, planet: string }) => P | null} find
   * @param {number} first
   * @param {boolean} whole
   * @returns {{ path: P[], marks: { planet: P, text: string }[] }}
   */
  function routePlan(stops, find, first, whole) {
    /** @type {P[]} */
    const path = [];
    /** @type {Map<P, number[]>} */
    const numbers = new Map();
    stops.forEach((stop, i) => {
      const planet = find(stop);
      if (!planet) return;
      path.push(planet);
      AUR.memo(numbers, planet, () => []).push(first + i);
    });
    const marks = [...numbers].map(([planet, list]) => ({ planet, text: (whole === true && list[0] === 1 ? 'Start · ' : '') + markText(list) }));
    return { path, marks };
  }

  /**
   * A badge's numbers: all of them up to MARK_NUMBERS, past that the first, the last and how many
   * ("1 – 29 ×15"; an ellipsis sits on the baseline in the mono face and reads as "_"), so a badge
   * stays short whatever the route.
   * @param {number[]} list
   */
  function markText(list) {
    return list.length <= MARK_NUMBERS ? list.join(' · ') : `${list[0]} – ${list[list.length - 1]} ×${list.length}`;
  }

  /**
   * Samples the route's legs into `out` (PER_LEG points a leg, then the last stop): each a quadratic
   * curve from stop to stop whose control point is pushed out from the sun (at the origin) just
   * enough that the curve keeps `clear` away from it where the straight leg came closest; a leg that
   * passes wide of the sun stays straight.
   * @param {Float32Array} stops x, y, z of each stop @param {number} count stops @param {number} clear
   * @param {Float32Array} out ((count - 1) * PER_LEG + 1) * 3 numbers
   */
  function sampleLegs(stops, count, clear, out) {
    for (let leg = 0; leg < count - 1; leg++) {
      const a = leg * 3, b = a + 3;
      const ax = stops[a], ay = stops[a + 1], az = stops[a + 2], bx = stops[b], by = stops[b + 1], bz = stops[b + 2];
      const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? AUR.clamp(-(ax * dx + az * dz) / len2, 0, 1) : 0;
      const qx = ax + t * dx, qz = az + t * dz, near = Math.hypot(qx, qz);
      let cx = (ax + bx) / 2, cz = (az + bz) / 2;
      if (near < clear) {
        // Out from the sun through the leg's nearest point; across the leg when it runs through the center.
        const len = Math.sqrt(len2) || 1;
        const ux = near > 1e-6 ? qx / near : -dz / len, uz = near > 1e-6 ? qz / near : dx / len;
        const tc = AUR.clamp(t, 0.1, 0.9);
        const push = (clear - near) / (2 * tc * (1 - tc)); // the curve moves 2t(1-t) of it at t
        cx += ux * push;
        cz += uz * push;
      }
      for (let i = 0; i < PER_LEG; i++) {
        const s = i / PER_LEG, u = 1 - s, o = (leg * PER_LEG + i) * 3;
        out[o] = u * u * ax + 2 * s * u * cx + s * s * bx;
        out[o + 1] = u * ay + s * by;
        out[o + 2] = u * u * az + 2 * s * u * cz + s * s * bz;
      }
    }
    const last = (count - 1) * 3, o = (count - 1) * PER_LEG * 3;
    out[o] = stops[last];
    out[o + 1] = stops[last + 1];
    out[o + 2] = stops[last + 2];
  }

  /**
   * A strip facing the eye along `points`, written into `out` (two vertices a point): at each point
   * `perDistance` × its distance from the eye to either side, so it is as wide on screen everywhere.
   * @param {Float32Array} points @param {number} count @param {{ x: number, y: number, z: number }} eye
   * @param {number} perDistance @param {Float32Array} out count * 6 numbers
   */
  function faceStrip(points, count, eye, perDistance, out) {
    for (let i = 0; i < count; i++) {
      const p = i * 3, prev = Math.max(0, i - 1) * 3, next = Math.min(count - 1, i + 1) * 3;
      const tx = points[next] - points[prev], ty = points[next + 1] - points[prev + 1], tz = points[next + 2] - points[prev + 2];
      const ex = eye.x - points[p], ey = eye.y - points[p + 1], ez = eye.z - points[p + 2];
      let sx = ty * ez - tz * ey, sy = tz * ex - tx * ez, sz = tx * ey - ty * ex;
      const side = Math.hypot(sx, sy, sz);
      const scale = side > 1e-9 ? (Math.hypot(ex, ey, ez) * perDistance) / side : 0;
      sx *= scale; sy *= scale; sz *= scale;
      const o = i * 6;
      out[o] = points[p] + sx; out[o + 1] = points[p + 1] + sy; out[o + 2] = points[p + 2] + sz;
      out[o + 3] = points[p] - sx; out[o + 4] = points[p + 1] - sy; out[o + 5] = points[p + 2] - sz;
    }
  }

  AUR.sceneParts.system.route = function (view) {
    const { scene, gui, glow, planets, canvas } = view;
    // Leaving a sun of this size this far behind keeps a leg out of its glare.
    const clear = view.sunDia * 0.75 + 1.5;
    const right = new BABYLON.Vector3(0, 0, 0); // the camera's right, each frame
    let shown = null;
    let fade = 0; // a camera travel's, as the GUI's labels fade with it

    /**
     * A badge in `color` with the numbers of a planet's stops, over the planet's name, made as the
     * scene's labels are (AUR.label); quiet, no glow. Its sizes are CSS pixels: animateRoute scales
     * it by the GUI layer's pixels to a CSS pixel.
     */
    function badge(planet, text, color) {
      const mark = new BABYLON.GUI.StackPanel('log-route-mark');
      Object.assign(mark, { isVertical: true, adaptWidthToChildren: true, isHitTestVisible: false, alpha: 0 });
      const pill = new BABYLON.GUI.Rectangle('log-route-badge');
      Object.assign(pill, { background: color, color: color, thickness: 0, cornerRadius: 3, adaptWidthToChildren: true, adaptHeightToChildren: true });
      // Medium (500): the mono face ships at 400 and 500 only (styles/tokens.css).
      const numbers = AUR.label(pill, text, { color: BADGE_INK, fontSize: 13, mono: true, weight: '500', outline: 0 });
      Object.assign(numbers, { paddingLeft: '5px', paddingRight: '5px', paddingTop: '1px', paddingBottom: '1px' });
      mark.addControl(pill);
      const name = AUR.label(mark, planet.name, { fontSize: 13, weight: '600' });
      name.paddingTop = '2px';
      // Inert, every part of it: a container hands picking to its children before it asks its own
      // isHitTestVisible (Babylon GUI's Container._processPicking).
      for (const part of [pill, numbers, name]) part.isHitTestVisible = false;
      gui.addControl(mark); // first: a control links to a mesh only once it is in the layer
      mark.linkWithMesh(planet.mesh);
      return { planet, mark, name, offset: NaN };
    }

    function clearRoute() {
      if (!shown) return;
      shown.line?.dispose(false, true); // its material too; takes itself out of the glow pass's excluded set
      for (const { mark } of shown.badges) mark.dispose();
      shown = null;
    }

    /** The strip's mesh for `count` points: two vertices a point, two triangles between points. */
    function stripMesh(count, color) {
      const line = new BABYLON.Mesh('log-route', scene);
      const data = new BABYLON.VertexData();
      const indices = [];
      for (let i = 0; i + 1 < count; i++) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
      data.positions = new Float32Array(count * 6);
      data.indices = indices;
      data.applyToMesh(line, true);
      const material = AUR.unlitMaterial(scene, 'log-route-m', AUR.color3(color), LINE_ALPHA * (1 - fade));
      material.disableLighting = true;
      material.backFaceCulling = false;
      line.material = material;
      line.isPickable = false;
      line.alwaysSelectAsActiveMesh = true; // its bounds are the first frame's; the planets move on
      glow.addExcludedMesh(line);
      return line;
    }

    /** @param {{ key: string, planet: string }} stop */
    const planetOf = (stop) => AUR.planetOfBuild(planets.values(), { key: stop.key, bucket: stop.planet });

    /** Draws the route `asked` for along the path and marks of `plan`. */
    function draw(asked, { path, marks }) {
      const count = path.length >= 2 ? (path.length - 1) * PER_LEG + 1 : 0;
      const line = count ? stripMesh(count, asked.color) : null;
      shown = {
        asked, planetCount: planets.size,
        path, count, stops: new Float32Array(path.length * 3), points: new Float32Array(count * 3), strip: new Float32Array(count * 6),
        line, positions: line && line.getVertexBuffer(BABYLON.VertexBuffer.PositionKind),
        badges: marks.map(({ planet, text }) => badge(planet, text, asked.color)),
      };
    }

    /**
     * Draws a session's route in `color` (its provider's tint), in place of any other; `first` is
     * the number of its first stop (1 unless earlier stops were left out), and stop 1 is the
     * session's start only when the route is `whole` (TrailRoute `whole`). Returns how many stops
     * have their planet drawn; when a planet drawn later changes that, it is planned again and
     * `onDrawn` told the new count. What it draws from is each stop's key and planet, `first`,
     * `whole` and `color`: the panel compares exactly these to know whether to draw again
     * (app/panels/log/route.js sameRoute), so the two change together.
     * @param {{ key: string, planet: string }[]} stops @param {string} color @param {number} [first]
     * @param {boolean} [whole] @param {((drawn: number) => void) | null} [onDrawn]
     */
    function showRoute(stops, color, first = 1, whole = false, onDrawn = null) {
      clearRoute();
      const asked = { stops, color, first, whole, onDrawn };
      draw(asked, routePlan(stops, planetOf, first, whole));
      return shown.path.length;
    }

    // The view drew a planet since the route was planned (scene/system/ships.js, after a build
    // started it, live or in playback): planned again, and drawn again if its path changed.
    function replan() {
      const { asked, path } = shown;
      shown.planetCount = planets.size;
      const plan = routePlan(asked.stops, planetOf, asked.first, asked.whole);
      if (plan.path.length === path.length && plan.path.every((planet, i) => planet === path[i])) return;
      clearRoute();
      draw(asked, plan);
      if (asked.onDrawn) asked.onDrawn(plan.path.length);
    }

    // Each frame, after the planets move: the legs from where the planets are now, the strip turned
    // to the camera, and each badge beside its planet on the side away from the sun.
    function animateRoute() {
      const camera = scene.activeCamera;
      if (!shown || !camera || !camera.globalPosition) return;
      if (planets.size !== shown.planetCount) replan();
      const eye = camera.globalPosition;
      // World units a pixel spans at distance 1 from the eye: a CSS pixel of the canvas, for the line.
      const perPixel = AUR.unitsPerPixel(scene, canvas.clientHeight);
      const { path, count, stops, points, strip, line } = shown;
      if (line) {
        for (let i = 0; i < path.length; i++) {
          const at = path[i].mesh.position;
          stops[i * 3] = at.x; stops[i * 3 + 1] = at.y; stops[i * 3 + 2] = at.z;
        }
        sampleLegs(stops, path.length, clear, points);
        faceStrip(points, count, eye, perPixel * HALF_WIDTH_PX, strip);
        // Into the buffer it has: the mesh's updateVerticesData would end in Geometry._notifyUpdate,
        // which makes its vertex arrays again and has its material checked again, every frame.
        shown.positions.updateDirectly(strip, 0);
      }
      camera.getDirectionToRef(BABYLON.Axis.X, right);
      // The badges are placed in the GUI layer's pixels, which are the display's (AUR.guiLayer): on
      // a display at 200 % a disc is twice as many of them as of the canvas's CSS pixels, and a
      // badge, sized in CSS pixels, is scaled up by as much.
      const guiHeight = gui.getSize().height;
      const perGuiPixel = AUR.unitsPerPixel(scene, guiHeight);
      const scale = Math.max(1, guiHeight) / Math.max(1, canvas.clientHeight || 1);
      for (let i = 0; i < shown.badges.length; i++) {
        const badged = shown.badges[i];
        const { planet, mark, name } = badged;
        const at = planet.mesh.position;
        // Its own label up (hover, the heaviest planets), the badge does not name it again.
        name.isVisible = !planet.label.isVisible;
        mark.scaleX = mark.scaleY = scale; // the GUI marks it changed only when it is
        const distance = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z);
        const radius = (planet.dia / 2) * planet.mesh.scaling.x / Math.max(1e-6, distance * perGuiPixel);
        const side = at.x * right.x + at.y * right.y + at.z * right.z >= 0 ? 1 : -1;
        // Written only when it moves a whole pixel: the GUI reads each value written as a string.
        const offset = Math.round(side * (radius + (BADGE_GAP_PX + mark.widthInPixels / 2) * scale));
        if (offset !== badged.offset) mark.linkOffsetX = badged.offset = offset;
        // Not shown until the GUI has measured it: unmeasured, it would sit over its planet.
        if (mark.widthInPixels > 0) mark.alpha = 1;
      }
    }

    // Leaving the view on a camera travel, the line fades with the badges. @param {number} level
    function fadeRoute(level) {
      fade = level;
      if (shown && shown.line) shown.line.material.alpha = LINE_ALPHA * (1 - level);
    }

    return { showRoute, clearRoute, animateRoute, fadeRoute };
  };
  Object.assign(AUR.sceneParts.system.route, { plan: routePlan, sampleLegs, faceStrip, PER_LEG });
})();
