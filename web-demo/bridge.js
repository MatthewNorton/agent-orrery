// @ts-check
// The browser demo's stand-in for the `window.AU` bridge (kit/SPEC.md §3; src/preload.js in the app).
// No main process: it replays web-demo/feed.json, recorded by scripts/capture-web-demo.mjs from the
// real Tracker over the synthetic universe. The snapshot and every system and planet answer as
// recorded; the recorded cycle of event batches plays in a loop, its times moved to now and each
// loop's counts carried on, so ships keep building and planets keep growing. Everything that would
// reach the user's machine (terminal, folders, tasks, ideas, recovery, backup, history) answers as
// unavailable; the demo page hides those controls (web-demo/demo.css).
// Loaded before the app's scripts: every app module reads window.AU once, when it loads.
'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.install(root);
})(typeof self !== 'undefined' ? self : this, function () {
  const TIME_KEYS = new Set(['ts', 'firstSeen', 'lastActivity', 'lastEvent', 'attentionSince']);
  const HALF_HOUR = 1_800_000;

  /** A deep copy of `value` with every timestamp field moved by `delta` ms. */
  function shiftTimes(value, delta) {
    if (Array.isArray(value)) return value.map((v) => shiftTimes(v, delta));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = TIME_KEYS.has(key) && Number.isFinite(v) ? v + delta : shiftTimes(v, delta);
    }
    return out;
  }

  /** The recorded builds-per-half-hour moved onto today's bins (src/main/shared/build-histogram.js). */
  function shiftHistogram(histogram, delta, now) {
    if (!histogram || !Array.isArray(histogram.bins)) return histogram;
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const day = today.getTime();
    const bins = new Array(48).fill(0);
    histogram.bins.forEach((count, i) => {
      const at = Math.floor((histogram.day + i * HALF_HOUR + delta - day) / HALF_HOUR);
      if (at >= 0 && at < 48) bins[at] += count;
    });
    return { day, bins };
  }

  const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
  const planetKey = (projectId, key) => projectId + '\u0000' + key;

  /**
   * @param {any} feed web-demo/feed.json
   * @param {{ now?: () => number, setTimer?: (fn: () => void, ms: number) => any }} [clock]
   */
  function createDemoBridge(feed, clock = {}) {
    const now = clock.now || (() => Date.now());
    const setTimer = clock.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const cycleMs = feed.cycleMs;
    const startedAt = now();
    const delta = startedAt - feed.capturedAt;
    const epoch = feed.snapshot.streamEpoch;
    const meta = { streamEpoch: epoch, mode: 'live' };

    // What one loop of the recording adds, so loop k's counts start where loop k-1's ended.
    const cycleProjectBuilds = new Map(), cycleShipBuilds = new Map();
    for (const batch of feed.batches) {
      for (const ev of batch.events) {
        if (ev.type !== 'build') continue;
        bump(cycleProjectBuilds, ev.project);
        if (ev.shipId) bump(cycleShipBuilds, ev.shipId);
      }
    }
    const firstShips = new Map(feed.snapshot.ships.map((s) => [s.id, s]));
    /** The bridge's own view of the universe, kept as the replayed events change it. */
    const projects = new Map(feed.snapshot.projects.map((p) => [p.id, shiftTimes(p, delta)]));
    const ships = new Map([...firstShips].map(([id, s]) => [id, shiftTimes(s, delta)]));
    const planetBuilds = new Map();
    const listeners = { events: [], debugView: [] };
    let seq = feed.snapshot.eventSequence;
    let loop = 0, next = 0, running = false;

    /** One recorded event as loop `loop` sends it: moved in time, renumbered, its counts carried on. */
    function replayed(ev) {
      const out = shiftTimes(ev, delta + loop * cycleMs);
      out.seq = ++seq;
      if (out.project && typeof out.project === 'object') {
        out.project = { ...out.project, totalBuilds: out.project.totalBuilds + loop * (cycleProjectBuilds.get(out.project.id) || 0) };
      }
      if (out.ship) out.ship = { ...out.ship, builds: out.ship.builds + loop * (cycleShipBuilds.get(out.ship.id) || 0) };
      if (out.type === 'build' && loop > 0) out.isNew = false; // a planet forms once
      return out;
    }

    /** The bridge's own record of what the renderer was sent. */
    function track(ev) {
      if (ev.type === 'project-added' || ev.type === 'project-updated') projects.set(ev.project.id, ev.project);
      else if (ev.type === 'ship-spawned' || ev.type === 'ship-updated') ships.set(ev.ship.id, ev.ship);
      else if (ev.type === 'ship-departed') ships.delete(ev.shipId);
      else if (ev.type === 'build') {
        const p = projects.get(ev.project);
        if (p) projects.set(p.id, { ...p, totalBuilds: p.totalBuilds + 1, lastActivity: ev.ts });
        if (ev.key != null) bump(planetBuilds, planetKey(ev.project, ev.key));
      }
    }

    function send(events) {
      if (!events.length) return;
      for (const ev of events) track(ev);
      for (const cb of listeners.events) cb(events, meta);
    }

    /** At a loop's start the ships are the recording's first ones again: the missing come back, others leave. */
    function reconcileShips() {
      const at = startedAt + loop * cycleMs;
      const events = [];
      for (const [id, ship] of firstShips) {
        if (ships.has(id)) continue;
        const back = shiftTimes(ship, delta + loop * cycleMs);
        back.builds += loop * (cycleShipBuilds.get(id) || 0);
        events.push({ type: 'ship-spawned', ship: back, seq: ++seq });
      }
      for (const id of ships.keys()) {
        if (!firstShips.has(id)) events.push({ type: 'ship-departed', shipId: id, ts: at, seq: ++seq });
      }
      send(events);
    }

    function tick() {
      if (!running) return;
      if (next < feed.batches.length) {
        send(feed.batches[next].events.map(replayed));
        next++;
      } else { // the loop's end: the next starts
        next = 0;
        loop++;
        reconcileShips();
      }
      schedule();
    }

    function schedule() {
      const batch = feed.batches[next];
      const due = startedAt + loop * cycleMs + (batch ? batch.at : cycleMs);
      setTimer(tick, Math.max(0, due - now()));
    }

    function start() {
      if (running || !feed.batches.length) return;
      running = true;
      schedule();
    }

    function snapshot() {
      return {
        ...shiftTimes(feed.snapshot, delta),
        buildHistogram: shiftHistogram(feed.snapshot.buildHistogram, delta, startedAt),
      };
    }

    function system(projectId) {
      const recorded = feed.systems[projectId];
      if (!recorded) return null;
      const planets = recorded.planets.map((p) => ({
        ...p, builds: p.builds + (planetBuilds.get(planetKey(projectId, p.key)) || 0),
      }));
      return { ...recorded, project: projects.get(projectId) || recorded.project, planets };
    }

    function planet(projectId, name) {
      const recorded = feed.planets[projectId] || {};
      const found = recorded[name] || Object.values(recorded).find((p) =>
        p.key === name || String(p.name).toLowerCase() === String(name).toLowerCase());
      if (!found) return null;
      const extra = planetBuilds.get(planetKey(projectId, found.key)) || 0;
      return { ...found, builds: found.builds + extra, project: projects.get(projectId) || found.project };
    }

    return { snapshot, system, planet, start, listeners, meta, playback: () => feed.snapshot.playback };
  }

  const unavailable = (code) => async () => ({ ok: false, code });
  const ignore = () => {};

  /**
   * The `window.AU` object: answers wait for the feed, which loads beside this file.
   * @param {any} root the page's window
   * @param {{ feedUrl?: string, load?: (url: string) => Promise<any> }} [options]
   */
  function createWindowBridge(root, options = {}) {
    const feedUrl = options.feedUrl || 'demo/feed.json';
    const load = options.load || ((url) => root.fetch(url).then((r) => {
      if (!r.ok) throw new Error('demo feed ' + r.status);
      return r.json();
    }));
    let core = null;
    const pending = { events: [], debugView: [] };
    const ready = load(feedUrl).then((feed) => {
      core = createDemoBridge(feed, { setTimer: (fn, ms) => root.setTimeout(fn, ms) });
      core.listeners.events.push(...pending.events);
      return core;
    });
    const params = root.location ? new URLSearchParams(root.location.search) : new URLSearchParams();
    const debugView = params.get('view');

    return {
      snapshot: async () => {
        const c = await ready;
        const snap = c.snapshot();
        c.start();
        return snap;
      },
      getSystem: async (id) => (await ready).system(id),
      getPlanet: async (id, name) => (await ready).planet(id, name),
      openProject: async () => '',
      openExternal: unavailable('OPEN_FAILED'),
      openTerminal: unavailable('UNAVAILABLE'),
      tasksGet: async () => null,
      taskAdd: async () => ({ ok: false, items: [] }),
      taskSetDone: async () => ({ ok: false, items: [] }),
      taskRemove: async () => ({ ok: false, items: [] }),
      onTasksChanged: ignore,
      rootTasksGet: async () => ({ items: [] }),
      rootTaskCreate: unavailable('UNAVAILABLE'),
      rootTaskRemove: unavailable('UNAVAILABLE'),
      rootTaskAssign: unavailable('UNAVAILABLE'),
      rootTaskRetry: unavailable('UNAVAILABLE'),
      onRootTasksChanged: ignore,
      projectPathsScan: unavailable('FAILED'),
      projectPathLocate: unavailable('FAILED'),
      projectPathApply: unavailable('FAILED'),
      projectForget: unavailable('FAILED'),
      universeExport: unavailable('FAILED'),
      universeImport: unavailable('FAILED'),
      onProjectVcsStatusChanged: ignore,
      replay: async () => {
        const c = await ready;
        return { playback: c.playback(), streamEpoch: c.meta.streamEpoch };
      },
      onEvents: (cb) => { if (core) core.listeners.events.push(cb); else pending.events.push(cb); },
      onReplayState: ignore,
      // A link such as ?view=system opens that view once the universe is up, as shots mode does.
      onDebugView: (cb) => {
        if (debugView === 'universe' || debugView === 'system' || debugView === 'planet') {
          ready.then(() => root.setTimeout(() => cb(debugView), 1500));
        }
      },
      debugReady: () => { root.AU_DEMO_READY = true; },
    };
  }

  function install(root) {
    if (root.AU) return; // inside the app, the real bridge stays
    root.AU = createWindowBridge(root);
  }

  return { createDemoBridge, createWindowBridge, shiftTimes, shiftHistogram, install };
});
