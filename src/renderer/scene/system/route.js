// @ts-check
// A SHIP'S LOG session's route on the system map (app/panels/log-route.js): one thin line in the
// session's tint through the planets it edited, in order, following them round their orbits, and a
// label under each planet it stopped at with the numbers of its stops ("2 · 5" for a planet visited
// twice; the first stop of the session reads "Start · 1"). A stop whose planet is not drawn is
// left out and keeps its number. Nothing of it moves on its own, so reduced motion asks nothing more.
'use strict';

(function () {
  const AUR = window.AUR;
  const LINE_ALPHA = 0.55;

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

  AUR.sceneParts.system.route = function (view) {
    const { scene, gui, glow, planets } = view;
    /** @type {{ path: any[], positions: Float32Array, line: BABYLON.LinesMesh | null, labels: BABYLON.GUI.TextBlock[] } | null} */
    let shown = null;

    function clearRoute() {
      if (!shown) return;
      shown.line?.dispose(); // takes itself out of the glow pass's excluded set
      for (const label of shown.labels) label.dispose();
      shown = null;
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
      const positions = new Float32Array(path.length * 3);
      let line = null;
      if (path.length >= 2) {
        line = BABYLON.MeshBuilder.CreateLines('log-route', { points: path.map((planet) => planet.mesh.position.clone()), updatable: true }, scene);
        line.color = AUR.color3(color);
        line.alpha = LINE_ALPHA;
        line.isPickable = false;
        line.alwaysSelectAsActiveMesh = true; // its bounds are the first frame's; the planets move on
        glow.addExcludedMesh(line);
      }
      const labels = marks.map(({ planet, text }) => AUR.label(gui, text, {
        mesh: planet.mesh, offsetY: 16 + planet.dia * 5, color, fontSize: 12, weight: '600', mono: true,
      }));
      shown = { path, positions, line, labels };
      return path.length;
    }

    // Each frame, after the planets move: the line's points are their centers.
    function animateRoute() {
      if (!shown || !shown.line) return;
      const { path, positions, line } = shown;
      for (let i = 0; i < path.length; i++) {
        const at = path[i].mesh.position;
        positions[i * 3] = at.x;
        positions[i * 3 + 1] = at.y;
        positions[i * 3 + 2] = at.z;
      }
      line.updateVerticesData(BABYLON.VertexBuffer.PositionKind, positions);
    }

    return { showRoute, clearRoute, animateRoute };
  };
  AUR.sceneParts.system.route.plan = routePlan;
})();
