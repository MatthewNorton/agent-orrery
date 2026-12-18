// @ts-check
// Shared geometry and growth rules for logged file edits and the offline Git experiment.
'use strict';
(function (root) {
  // Reserve a landing corridor south of the hub. Fill concentric streets, leaving the
  // dish and collectors clear. Allocate all sites up front so an edit never moves a neighbor.
  const types = ['Habitat', 'Observatory', 'Greenhouse', 'Fuel works'];
  function layout(districts, count) {
    const lots = [];
    for (let radius = 19; lots.length < count; radius += 9.6) {
      const n = Math.floor(Math.PI / Math.asin(4.72 / radius));
      const ring = [];
      for (let j = 0; j < n; j++) {
        const angle = 2 * Math.PI * (j + .5) / n - Math.PI;
        const x = radius * Math.sin(angle), z = radius * Math.cos(angle);
        if (z < -15 && z > -43 && Math.abs(x) < 38) continue;
        if (Math.hypot(x + 12, z - 9.35) < 11) continue;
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
    lots.sort((a,b) => a.angle - b.angle);
    const sites = [];
    for (const d of districts) {
      const section = lots.slice(sites.length, sites.length + d.files.length);
      section.sort((a,b) => a.radius - b.radius || a.angle - b.angle);
      d.files.forEach((file,i) => {
        const kind = [0,2,0,1,3,0,1,2,3,2,0][(i + d.id * 3) % 11];
        file.plot = sites.length;
        sites.push({ ...section[i], kind, path:file.path, district:d.id });
      });
    }
    return sites;
  }

  function deckCount(changes, preview = false) {
    return changes > 0 ? 1 + Math.floor(Math.log2(changes)) + Number(preview) : 0;
  }

  // The tracker sets the bounded capacity. Reserve it once, but only build occupied sites.
  function surfaceModel(planet) {
    const { limit } = planet.settlement;
    const slots = Array.from({ length: limit }, () => ({ path: null }));
    const sites = layout([{ id: 0, files: slots }], limit);
    const files = new Map(), visits = new Map();
    function refresh() {
      for (const [path, edits] of planet.settlement.plots) {
        if (!files.has(path)) {
          const plot = files.size;
          files.set(path, { path, plot });
          sites[plot].path = path;
        }
        visits.set(path, edits);
      }
    }
    refresh();
    return { projectId: planet.project.id, seed: planet.project.seed, name: planet.name, files, sites, visits, refresh };
  }

  /** Add only verified edits after the log snapshot. Match planet keys by identity as the card does. */
  function recordBuild(planet, event) {
    const state = planet?.settlement;
    if (!state || event.type !== 'build' || event.project !== planet.project.id ||
        event.key !== planet.key || !(event.seq > state.through)) return;
    state.through = event.seq;
    const file = event.file;
    // Match the log's project-relative path bounds. These strings are labels only.
    if (!file || file.length > 512 || /[\x00-\x1f\x7f-\x9f]|^[\\/]|^[A-Za-z]:/.test(file) ||
        file.split(/[\\/]/).includes('..')) return;
    const entry = state.plots.find(([path]) => path === file);
    if (entry) entry[1] = Math.min(entry[1] + 1, Number.MAX_SAFE_INTEGER);
    else if (state.plots.length < state.limit) state.plots.push([file, 1]);
    else state.overflow = true;
  }

  // Security: keep the original path as the plot key. Only show a single line without bidi overrides.
  function displayName(value) {
    return value.replace(/[\p{Zl}\p{Zp}]/gu, ' ').replace(/\p{C}/gu, '').trim() || '(unnamed)';
  }

  const api = { layout, types, deckCount, surfaceModel, recordBuild, displayName };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AUR.living = api;
})(globalThis);
