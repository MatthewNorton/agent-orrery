// @ts-check
// Fixed geometry and growth rules for verified file edits in one folder.
'use strict';
(function (root) {
  // Reserve a landing corridor south of the hub. Fill concentric streets, leaving the
  // dish and collectors clear. Allocate all sites up front so an edit never moves a neighbor.
  const dishPosition = { x: -12, z: 9.35 };
  const types = ['Habitat', 'Observatory', 'Greenhouse', 'Fuel works'];
  function layout(count) {
    const lots = [];
    for (let radius = 19; lots.length < count; radius += 9.6) {
      const n = Math.floor(Math.PI / Math.asin(4.72 / radius));
      const ring = [];
      for (let j = 0; j < n; j++) {
        const angle = 2 * Math.PI * (j + .5) / n - Math.PI;
        const x = radius * Math.sin(angle), z = radius * Math.cos(angle);
        if (z < -15 && z > -43 && Math.abs(x) < 38) continue;
        if (Math.hypot(x - dishPosition.x, z - dishPosition.z) < 11) continue;
        ring.push({ x, z, angle, radius, arc: 2*Math.PI/n });
      }
      const take = Math.min(count - lots.length, ring.length);
      if (take >= 8 && take < n && ring.length === n && radius > 58) {
        // Space a partial outer street evenly, beyond the reserved landing corridor.
        const arc = 2 * Math.PI / take;
        for (let k = 0; k < take; k++) {
          const angle = arc * (k + .5) - Math.PI;
          lots.push({ x: radius * Math.sin(angle), z: radius * Math.cos(angle), angle, radius, arc });
        }
      } else {
        for (let k = 0; k < take; k++) lots.push(ring[Math.floor(k * ring.length / take)]);
      }
    }
    const kinds = [0,2,0,1,3,0,1,2,3,2,0];
    return lots.map((lot, i) => ({ ...lot, kind: kinds[i % kinds.length], path: null }));
  }

  function deckCount(changes) {
    return changes > 0 ? 1 + Math.floor(Math.log2(changes)) : 0;
  }

  // The tracker sets the bounded capacity. Reserve it once, but only build occupied sites.
  function surfaceModel(planet) {
    const { limit } = planet.settlement;
    // A shared workshop holds activity beyond the per-file plot cap. An empty
    // path cannot name a real edit and is never sent outside the renderer.
    const sites = layout(limit + 1);
    const files = new Map(), visits = new Map();
    function visit(path, edits) {
      if (!files.has(path)) {
        const plot = path === '' ? limit : files.size - Number(files.has(''));
        files.set(path, { path, plot });
        sites[plot].path = path;
      }
      visits.set(path, edits);
    }
    function refresh() {
      for (const [path, edits] of planet.settlement.plots) visit(path, edits);
      if (planet.settlement.overflow) visit('', planet.settlement.overflow);
    }
    refresh();
    const plotPath = path => files.has(path) ? path : files.has('') ? '' : null;
    return { plotPath, projectId: planet.project.id, seed: planet.project.seed, name: planet.name, key: planet.key, files, sites, visits, refresh };
  }

  // Security: the same bounds as the log's keptKey and projectFile gates.
  function validBuild({ file, key }) {
    const clean = (text, limit) => typeof text === 'string' && text.length > 0 &&
      text.length <= limit && !/[\x00-\x1f\x7f-\x9f]/.test(text);
    return clean(key, 256) && clean(file, 512) && !/^[\\/]|^[A-Za-z]:/.test(file) &&
      !file.split(/[\\/]/).includes('..');
  }

  // Security: only plain file identities can have their own plots. Match fileName
  // in the log projection, including its code-point limit and whitespace rules.
  function plotFile(file) {
    return file.trim() === file && !/[\p{C}\p{Zl}\p{Zp}]| {2}/u.test(file) &&
      (file.length <= 120 || Array.from(file).length <= 120) ? file : '';
  }

  /** Apply only writes published after the log snapshot. */
  function recordBuild(planet, event) {
    const state = planet?.settlement;
    if (!state || event.type !== 'build' || event.project !== planet.project.id ||
        event.key !== planet.key || !(event.seq > state.through)) return;
    state.through = event.seq;
    if (!validBuild(event)) return;
    const file = plotFile(event.file);
    const entry = state.plots.find(([path]) => path === file);
    if (entry) entry[1] = Math.min(entry[1] + 1, Number.MAX_SAFE_INTEGER);
    else if (file && state.plots.length < state.limit) state.plots.push([file, 1]);
    else state.overflow = Math.min(state.overflow + 1, Number.MAX_SAFE_INTEGER);
  }

  // Security: keep the original path as the plot key. Only show a single line without bidi overrides.
  function displayName(value) {
    return value.replace(/[\p{Zl}\p{Zp}]/gu, ' ').replace(/\p{C}/gu, '').trim() || '(unnamed)';
  }

  const api = { dishPosition, validBuild, plotFile, layout, types, deckCount, surfaceModel, recordBuild, displayName };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AUR.living = api;
})(globalThis);
