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
    return { steps, districts, files, connections: Array.from(connections.values()) };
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
    if (focus === null) return Math.min(position + 1, model.steps.length);
    for (let i = position; i < model.steps.length; i++) {
      if (firstChange(model.steps[i], model.districts[focus])) return i + 1;
    }
    return model.steps.length;
  }

  function deckCount(changes, preview = false) {
    return changes > 0 ? 1 + Math.floor(Math.log2(changes)) + Number(preview) : 0;
  }

  const api = { folders, history, atlas, snapshot, nextStep, deckCount, firstChange };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AUR.living = api;
})(globalThis);
