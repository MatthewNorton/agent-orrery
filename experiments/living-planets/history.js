// Pure replay model, shared by the local builder, the browser and the tests.
'use strict';
(function (root) {
  const paths = ['renderer/ships', 'main/live', 'renderer/app', 'renderer/scene', 'renderer/styles', 'main/trail'];
  const folders = paths.map(path => 'src/' + path + '/');
  function history(log) {
    const steps = [];
    for (const entry of log.split('\x1e').slice(1).reverse()) {
      const [header, ...names] = entry.trim().split('\n');
      const [hash, date] = header.trim().split(' ');
      if (!/^[0-9a-f]{8,64}$/.test(hash) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const files = names.map(path => path.trim()).filter(path =>
        folders.some(prefix => path.startsWith(prefix)) && /\.(?:js|css)$/.test(path));
      if (files.length) steps.push({ hash: hash.slice(0, 8), date, files: [...new Set(files)] });
    }
    return steps;
  }

  // Reserve a landing corridor south of the hub. Fill concentric streets, leaving the
  // dish and collectors clear. The complete recording fixes the address of every file.
  const colony = -1;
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

  // One rigid foundation, the lower shell and door, then a joint and shell per
  // additional deck, finally the complete instrument roof.
  function assemblyPlan(decks, kind, from = 0) {
    const steps = [];
    if (!decks) return steps;
    if (from === 0) steps.push('Leveling the foundation', 'Seating deck 1', 'Fitting the airlock');
    for (let i = Math.max(1,from); i < decks; i++) {
      steps.push('Connecting utilities', 'Seating deck ' + (i + 1));
    }
    steps.push(['Installing cooling and communications', 'Mounting the telescope dome',
      'Installing the glass canopy', 'Connecting the storage tanks'][kind]);
    return steps;
  }

  function atlas(steps) {
    const districts = folders.map((path, id) => ({
      path, id, name: paths[id].split('/')[1], files: [],
    }));
    const files = new Map(), connections = new Map();
    steps.forEach((step, i) => {
      const changed = new Set();
      for (const path of step.files) {
        const district = districts.find(d => path.startsWith(d.path));
        if (!district) continue;
        if (!files.has(path)) {
          const file = { path, district: district.id, slot: district.files.length, visits: [] };
          files.set(path, file);
          district.files.push(file);
        }
        files.get(path).visits.push(i + 1);
        changed.add(district.id);
      }
      for (const a of changed) for (const b of changed) {
        if (a >= b) continue;
        const key = a + '/' + b;
        if (!connections.has(key)) connections.set(key, { a, b, visits: [] });
        connections.get(key).visits.push(i + 1);
      }
    });
    return { steps, districts, files, sites: layout(districts, files.size), connections: Array.from(connections.values()) };
  }

  // A position is the number of commits already applied. Zero is intentionally empty.
  function snapshot(model, position) {
    const step = Math.max(0, Math.min(model.steps.length, Math.trunc(position)));
    const count = item => item.visits.filter(n => n <= step).length;
    const visits = new Map();
    const districts = model.districts.map(d => {
      let changes = 0, buildings = 0;
      for (const file of d.files) {
        const n = count(file);
        if (n) { visits.set(file.path, n); changes += n; buildings++; }
      }
      return { ...d, changes, buildings };
    });
    const connections = model.connections.map(edge => ({ ...edge, weight: count(edge) }))
      .filter(edge => edge.weight).sort((a, b) => b.weight - a.weight);
    return { step, commit: model.steps[step - 1], districts, visits, connections };
  }

  function firstChange(step, district) {
    return step?.files.find(path => path.startsWith(district.path));
  }

  // Skip inactive commits during a district replay. The scrubber still exposes every step.
  function nextStep(model, position, focus) {
    if (focus === null || focus === colony) return Math.min(position + 1, model.steps.length);
    for (let i = position; i < model.steps.length; i++) {
      if (firstChange(model.steps[i], model.districts[focus])) return i + 1;
    }
    return model.steps.length;
  }

  function deckCount(changes, preview = false) {
    return changes > 0 ? 1 + Math.floor(Math.log2(changes)) + Number(preview) : 0;
  }

  function growth(state) {
    let started = 0, expanded = 0;
    for (const path of state.commit?.files || []) {
      const n = state.visits.get(path);
      if (n === 1) started++;
      else if (n > 1 && deckCount(n) > deckCount(n - 1)) expanded++;
    }
    return { started, expanded };
  }

  const api = { colony, types, assemblyPlan, growth, folders, history, atlas, snapshot, nextStep, deckCount, firstChange };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AUR.living = api;
})(globalThis);
