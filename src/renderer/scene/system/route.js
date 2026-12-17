// @ts-check
// A SHIP'S LOG session's route on the system map (app/panels/log-route.js): a 2 px line in the
// session's tint through the planets it edited, in order, each leg a curve that bends around the
// sun, following the planets round their orbits; and beside each planet it stopped at, a badge in
// the tint with the numbers of its stops ("1 · 4" for a planet visited twice, "Start · 1" on the
// session's first stop) over the planet's name. A stop whose planet is not drawn is left out and
// keeps its number. Nothing of it moves on its own, so reduced motion asks nothing more.
//
// The line is a camera-facing strip of its own (two vertices per point, written into one array each
// frame). Babylon's GreasedLine draws a line in pixels, but moving its points means setPoints, which
// builds its buffers again on every call; its updatable offsets leave the widening direction where
// the points were made.
'use strict';

(function () {
  const AUR = window.AUR;
  const LINE_ALPHA = 0.9;
  const HALF_WIDTH_PX = 1; // a 2 px line
  const PER_LEG = 16; // points sampled on each leg's curve
  const BADGE_INK = '#0b0e14';
  const BADGE_GAP_PX = 8;

  /**
   * Where a route goes in a view: the planets of its stops in order, those `find` has, and one mark
   * per planet with the numbers of its stops, the first numbered `first`.
   * @template P
   * @param {{ key: string, planet: string }[]} stops
   * @param {(stop: { key: string, planet: string }) => P | null} find
   * @param {number} first
   * @returns {{ path: P[], marks: { planet: P, text: string }[] }}
   */
  function routePlan(stops, find, first) {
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
    const marks = [...numbers].map(([planet, list]) => ({ planet, text: (list[0] === 1 ? 'Start · ' : '') + list.join(' · ') }));
    return { path, marks };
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

    /** A badge in `color` with the numbers of a planet's stops, over the planet's name; quiet, no glow. */
    function badge(planet, text, color) {
      const mark = new BABYLON.GUI.StackPanel('log-route-mark');
      Object.assign(mark, { isVertical: true, adaptWidthToChildren: true, isHitTestVisible: false });
      const pill = new BABYLON.GUI.Rectangle('log-route-badge');
      Object.assign(pill, { background: color, color: color, thickness: 0, cornerRadius: 3, adaptWidthToChildren: true, adaptHeightToChildren: true });
      const numbers = new BABYLON.GUI.TextBlock('log-route-numbers', text);
      Object.assign(numbers, {
        color: BADGE_INK, fontSize: 13, fontFamily: AUR.LABEL_FONTS.mono, fontWeight: '700', resizeToFit: true,
        paddingLeft: '5px', paddingRight: '5px', paddingTop: '1px', paddingBottom: '1px',
      });
      pill.addControl(numbers);
      const name = new BABYLON.GUI.TextBlock('log-route-name', planet.name);
      Object.assign(name, {
        color: '#eeece6', fontSize: 13, fontFamily: AUR.LABEL_FONTS.sans, fontWeight: '600', resizeToFit: true,
        outlineWidth: 3, outlineColor: 'rgba(4,6,11,0.8)', paddingTop: '2px',
      });
      mark.addControl(pill);
      mark.addControl(name);
      gui.addControl(mark); // first: a control links to a mesh only once it is in the layer
      mark.linkWithMesh(planet.mesh);
      return { planet, mark, name };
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

    /**
     * Draws a session's route in `color` (its provider's tint), in place of any other; `first` is
     * the number of its first stop (1 unless earlier stops were left out). Returns how many stops
     * have their planet drawn.
     * @param {{ key: string, planet: string }[]} stops @param {string} color @param {number} [first]
     */
    function showRoute(stops, color, first = 1) {
      clearRoute();
      const { path, marks } = routePlan(stops, (stop) => AUR.planetOfBuild(planets.values(), { key: stop.key, bucket: stop.planet }), first);
      const count = path.length >= 2 ? (path.length - 1) * PER_LEG + 1 : 0;
      shown = {
        path, count, stops: new Float32Array(path.length * 3), points: new Float32Array(count * 3), strip: new Float32Array(count * 6),
        line: count ? stripMesh(count, color) : null,
        badges: marks.map(({ planet, text }) => badge(planet, text, color)),
      };
      return path.length;
    }

    // Each frame, after the planets move: the legs from where the planets are now, the strip turned
    // to the camera, and each badge beside its planet on the side away from the sun.
    function animateRoute() {
      const camera = scene.activeCamera;
      if (!shown || !camera || !camera.globalPosition) return;
      const eye = camera.globalPosition;
      // World units a pixel spans at distance 1 from the eye.
      const perPixel = (2 * Math.tan((camera.fov || 0.8) / 2)) / Math.max(1, canvas.clientHeight || 1);
      const { path, count, stops, points, strip, line } = shown;
      if (line) {
        for (let i = 0; i < path.length; i++) {
          const at = path[i].mesh.position;
          stops[i * 3] = at.x; stops[i * 3 + 1] = at.y; stops[i * 3 + 2] = at.z;
        }
        sampleLegs(stops, path.length, clear, points);
        faceStrip(points, count, eye, perPixel * HALF_WIDTH_PX, strip);
        line.updateVerticesData(BABYLON.VertexBuffer.PositionKind, strip);
      }
      camera.getDirectionToRef(BABYLON.Axis.X, right);
      for (let i = 0; i < shown.badges.length; i++) {
        const { planet, mark, name } = shown.badges[i];
        const at = planet.mesh.position;
        // Its own label up (hover, the heaviest planets), the badge does not name it again.
        name.isVisible = !planet.label.isVisible;
        const distance = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z);
        const radius = (planet.dia / 2) * planet.mesh.scaling.x / Math.max(1e-6, distance * perPixel);
        const side = at.x * right.x + at.y * right.y + at.z * right.z >= 0 ? 1 : -1;
        mark.linkOffsetX = side * (radius + BADGE_GAP_PX + mark.widthInPixels / 2);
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
