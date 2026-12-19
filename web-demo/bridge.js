// @ts-check
// The browser demo's stand-in for the `window.AU` bridge (kit/SPEC.md §3; src/preload.js in the app).
// No main process: it replays web-demo/feed.json, recorded by scripts/capture-web-demo.mjs from the
// real Tracker over the synthetic universe. The snapshot and every system and planet answer as
// recorded; the recorded cycle of batches plays in a loop, its times moved to now and each loop's
// counts carried on, so ships keep building, planets keep growing and the ship's log keeps filling.
// Every call that would reach the user's machine answers as unavailable, and web-demo/demo.css
// hides its controls.
// Loaded before the app's scripts: every app module reads window.AU once, when it loads.
'use strict';

/**
 * @import { AUBridge, AUEvent, BatchMeta, PlanetData, Snapshot, SystemData } from '../src/types/contract'
 * @import { TrailSessionView } from '../src/types/trail'
 */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.install(root);
})(typeof self !== 'undefined' ? self : this, function () {
  /** The fields that hold a time, wherever they are in what main sends (the ship's log apart). */
  const TIME_KEYS = new Set(['ts', 'firstSeen', 'lastActivity', 'lastEvent', 'attentionSince']);
  const MINUTE = 60_000;
  const DAY = 1440 * MINUTE;
  // As src/main/shared/build-histogram.js has them.
  const HALF_HOUR = 30 * MINUTE;
  const BINS = 48;
  /** The sessions a log holds at most (PANEL.sessions in src/main/trail/words.js). */
  const LOG_SESSIONS = 20;

  /**
   * web-demo/feed.json, as scripts/capture-web-demo.mjs records it.
   * @typedef {object} DemoFeed
   * @property {number} capturedAt
   * @property {number} answersAt ms after `capturedAt` by which the systems and planets were read
   * @property {number} cycleMs a whole number of minutes
   * @property {Snapshot} snapshot
   * @property {Record<string, SystemData>} systems
   * @property {Record<string, Record<string, Omit<PlanetData, 'project'>>>} planets by project, then name
   * @property {{ at: number, events: AUEvent[] }[]} batches one cycle, each `at` ms after `capturedAt`;
   *   no planet forms in it (the capture refuses such a recording)
   */

  /**
   * What the bridge uses of the page's window.
   * @typedef {Pick<Window, 'fetch' | 'setTimeout' | 'document' | 'location'> & { console: Pick<Console, 'error'>, AU?: AUBridge }} DemoPage
   */

  /**
   * A deep copy of `value` with every timestamp field moved by `delta` ms.
   * @template T
   * @param {T} value
   * @param {number} delta
   * @returns {T}
   */
  function shiftTimes(value, delta) {
    /** @param {unknown} v @returns {unknown} */
    const moved = (v) => {
      if (Array.isArray(v)) return v.map(moved);
      if (!v || typeof v !== 'object') return v;
      return Object.fromEntries(Object.entries(v).map(([key, inner]) =>
        [key, TIME_KEYS.has(key) && typeof inner === 'number' && Number.isFinite(inner) ? inner + delta : moved(inner)]));
    };
    // The copy has the shape of what it copies.
    return /** @type {T} */ (moved(value));
  }

  /**
   * The recorded builds-per-half-hour moved onto today's bins. A bin's builds came before its end
   * and none after the recording's own moment, so each bin goes where the earlier of the two falls
   * now: the newest builds stay in the bar of the current half hour.
   * @param {Snapshot['buildHistogram']} histogram
   * @param {number} delta
   * @param {number} now
   */
  function shiftHistogram(histogram, delta, now) {
    if (!histogram || !Array.isArray(histogram.bins)) return histogram;
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const day = today.getTime();
    const bins = new Array(BINS).fill(0);
    histogram.bins.forEach((count, i) => {
      const end = Math.min(histogram.day + (i + 1) * HALF_HOUR - 1 + delta, now);
      const at = Math.floor((end - day) / HALF_HOUR);
      if (at >= 0 && at < BINS) bins[at] += count;
    });
    return { day, bins };
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  // Main sends the ship's log in words (src/main/trail/words.js). These word a moved time as it does.
  const clock = (ts) => { const d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const dayLabel = (ts) => { const d = new Date(ts); return MONTHS[d.getMonth()] + ' ' + d.getDate(); };
  function spanOf(from, to) {
    if (new Date(from).toDateString() !== new Date(to).toDateString()) {
      return dayLabel(from) + ' ' + clock(from) + ' – ' + dayLabel(to) + ' ' + clock(to);
    }
    return dayLabel(from) + ' · ' + clock(from) + (clock(from) === clock(to) ? '' : '–' + clock(to));
  }

  /**
   * One worded session of the ship's log moved by `shift` ms, a whole number of minutes: its times,
   * and the words made of them. The one clock time that comes with no timestamp (where the session
   * left off) was worded in UTC, as the capture records: it stands for the last such minute at or
   * before the session's end, and that minute is worded again where it moves to. What it did (`did`)
   * holds no time, and goes as it is.
   * @param {TrailSessionView} session
   * @param {number} shift
   * @returns {TrailSessionView}
   */
  function shiftSession(session, shift) {
    const from = session.from + shift, to = session.to + shift;
    const moved = (time) => {
      const [hours, minutes] = String(time).split(':').map(Number);
      let at = Math.floor(session.to / DAY) * DAY + (hours * 60 + minutes) * MINUTE;
      if (at > session.to) at -= DAY;
      return clock(at + shift);
    };
    return {
      ...session, from, to, span: spanOf(from, to),
      leftOff: session.leftOff ? { ...session.leftOff, time: moved(session.leftOff.time) } : session.leftOff,
      rows: session.rows.map((row) => ({ ...row, ts: row.ts + shift, time: clock(row.ts + shift) })),
    };
  }

  const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
  const planetKey = (projectId, key) => projectId + '\u0000' + key;

  /**
   * @param {DemoFeed} feed
   * @param {{ now?: () => number, setTimer?: (fn: () => void, ms: number) => unknown,
   *   listeners?: ((events: AUEvent[], meta: BatchMeta) => void)[] }} [page] the page's clock, timer and
   *   event listeners
   */
  function createDemoBridge(feed, page = {}) {
    const now = page.now || (() => Date.now());
    const setTimer = page.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const listeners = page.listeners || [];
    const cycleMs = feed.cycleMs;
    const startedAt = now();
    // Whole minutes, so the log's clock words and every other time stay the recording's distance apart.
    const delta = Math.floor((startedAt - feed.capturedAt) / MINUTE) * MINUTE;
    // The recording's own moment, moved: up to a minute before the page opened. The replay runs
    // from it, so each event is sent at its own moved time; what the recording had by the time
    // the page opened plays at once.
    const origin = feed.capturedAt + delta;
    const epoch = feed.snapshot.streamEpoch;
    /** @type {BatchMeta} */
    const meta = { streamEpoch: epoch, mode: 'live' };

    /** Each project's log as the page was last told it: the recorded one, then each replayed session. */
    const trails = new Map();
    let firstRev = 0;
    for (const [id, recorded] of Object.entries(feed.systems)) {
      if (!recorded || !recorded.trail) continue;
      firstRev = Math.max(firstRev, recorded.trail.rev);
      trails.set(id, { ...recorded.trail, sessions: recorded.trail.sessions.map((s) => shiftSession(s, delta)) });
    }
    // What one loop of the recording adds, so loop k's counts start where loop k-1's ended, and the
    // log's revisions go on from loop to loop: the page takes each replayed session as newer.
    const cycleProjectBuilds = new Map(), cycleShipBuilds = new Map();
    let lastRev = firstRev;
    for (const batch of feed.batches) {
      for (const ev of batch.events) {
        if (ev.type === 'trail') lastRev = Math.max(lastRev, ev.rev);
        if (ev.type !== 'build') continue;
        bump(cycleProjectBuilds, ev.project);
        if (ev.shipId) bump(cycleShipBuilds, ev.shipId);
      }
    }
    const loopRevs = lastRev - firstRev;
    const firstShips = new Map(feed.snapshot.ships.map((s) => [s.id, s]));
    /** The bridge's own view of the universe, kept as the replayed events change it. */
    const projects = new Map(feed.snapshot.projects.map((p) => [p.id, shiftTimes(p, delta)]));
    const ships = new Map([...firstShips].map(([id, s]) => [id, shiftTimes(s, delta)]));
    const planetBuilds = new Map();
    let seq = feed.snapshot.eventSequence;
    // `loop` counts the cycles since the page opened, for the times; `played` the ones replayed,
    // for the counts: a page that slept goes on from now, with the counts it had.
    let loop = 0, played = 0, next = 0, running = false;

    /** One recorded event as loop `loop` sends it: moved in time, renumbered, its counts carried on. */
    function replayed(ev) {
      if (ev.type === 'trail') { // no sequence number, as main sends it
        const session = ev.session && shiftSession(ev.session, delta + loop * cycleMs);
        return { ...ev, rev: ev.rev + loop * loopRevs, session };
      }
      const out = shiftTimes(ev, delta + loop * cycleMs);
      out.seq = ++seq;
      if (out.project && typeof out.project === 'object') {
        out.project = { ...out.project, totalBuilds: out.project.totalBuilds + played * (cycleProjectBuilds.get(out.project.id) || 0) };
      }
      if (out.ship) out.ship = { ...out.ship, builds: out.ship.builds + played * (cycleShipBuilds.get(out.ship.id) || 0) };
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
      } else if (ev.type === 'trail') {
        const sessions = (trails.get(ev.project) || { sessions: [] }).sessions.filter((s) => s.id !== ev.id);
        if (ev.session) sessions.push(ev.session);
        sessions.sort((a, b) => b.to - a.to);
        trails.set(ev.project, { rev: ev.rev, total: ev.total, sessions: sessions.slice(0, LOG_SESSIONS) });
      }
    }

    function send(events) {
      if (!events.length) return;
      for (const ev of events) track(ev);
      for (const cb of listeners) cb(events, meta);
    }

    /** At a loop's start the ships are the recording's first ones again: the missing come back, others leave. */
    function reconcileShips() {
      const at = origin + loop * cycleMs;
      const events = [];
      for (const [id, ship] of firstShips) {
        if (ships.has(id)) continue;
        const back = shiftTimes(ship, delta + loop * cycleMs);
        back.builds += played * (cycleShipBuilds.get(id) || 0);
        events.push({ type: 'ship-spawned', ship: back, seq: ++seq });
      }
      for (const id of ships.keys()) {
        if (!firstShips.has(id)) events.push({ type: 'ship-departed', shipId: id, ts: at, seq: ++seq });
      }
      send(events);
    }

    function tick() {
      if (!running) return;
      const late = now() - (origin + loop * cycleMs);
      if (late >= 2 * cycleMs) {
        // The page slept, or its timers were held back in a background tab: the loop of this
        // moment starts, and the ones missed are not replayed one after the other.
        startLoop(Math.floor((now() - origin) / cycleMs));
      } else if (next < feed.batches.length) {
        send(feed.batches[next].events.map(replayed));
        next++;
      } else {
        startLoop(loop + 1);
      }
      schedule();
    }

    function startLoop(at) {
      loop = at;
      played++;
      next = 0;
      reconcileShips();
    }

    function schedule() {
      const batch = feed.batches[next];
      const due = origin + loop * cycleMs + (batch ? batch.at : cycleMs);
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
      const answer = { ...recorded, project: projects.get(projectId) || recorded.project, planets };
      if (trails.has(projectId)) answer.trail = trails.get(projectId);
      return answer;
    }

    /** A planet as recorded (the capture leaves its project out), with the project as it stands. */
    function planet(projectId, name) {
      const recorded = feed.planets[projectId] || {};
      const found = recorded[name] || Object.values(recorded).find((p) =>
        p.key === name || String(p.name).toLowerCase() === String(name).toLowerCase());
      if (!found) return null;
      const extra = planetBuilds.get(planetKey(projectId, found.key)) || 0;
      return { ...found, builds: found.builds + extra, project: projects.get(projectId) };
    }

    return { snapshot, system, planet, start, listeners, meta, playback: () => feed.snapshot.playback };
  }

  /**
   * A call with nothing to answer it, refused with the code its contract has for that.
   * @template {string} C
   * @param {C} code
   * @returns {() => Promise<{ ok: false, code: C }>}
   */
  const unavailable = (code) => async () => ({ ok: false, code });
  const ignore = () => {};

  /**
   * The `window.AU` object: answers wait for the feed, which loads beside this file.
   * @param {DemoPage} root the page's window
   * @param {{ load?: (url: string) => Promise<DemoFeed> }} [options]
   */
  function createWindowBridge(root, options = {}) {
    const load = options.load || ((url) => root.fetch(url).then((r) => {
      if (!r.ok) throw new Error('demo feed ' + r.status);
      return r.json();
    }));
    const listeners = [];
    const ready = load('demo/feed.json').then((feed) =>
      createDemoBridge(feed, { setTimer: (fn, ms) => root.setTimeout(fn, ms), listeners }));
    // Without its feed the page stays empty: say why, once.
    ready.catch((error) => {
      root.console.error('demo feed: ' + (error && error.message ? error.message : error));
      const note = root.document.createElement('p');
      note.className = 'demo-failed';
      note.textContent = "The demo's data could not be loaded. Reload the page to try again.";
      root.document.body.appendChild(note);
    });
    const params = root.location ? new URLSearchParams(root.location.search) : new URLSearchParams();
    const debugView = params.get('view');

    // The recorded feed has system snapshots but no on-demand session history.
    /** @overload @param {string} id @returns {Promise<SystemData | null>} */
    /** @overload @param {{ projectId: string, sessionId: string }} id @returns {Promise<null>} */
    /** @param {unknown} id */
    async function getSystem(id) {
      return typeof id === 'string' ? (await ready).system(id) : null;
    }

    return /** @satisfies {import('../src/types/contract').AUBridge} */ ({
      snapshot: async () => {
        const c = await ready;
        const snap = c.snapshot();
        c.start();
        return snap;
      },
      getSystem,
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
      projectForgetMany: unavailable('FAILED'),
      projectAdd: unavailable('FAILED'),
      universeExport: unavailable('FAILED'),
      universeImport: unavailable('FAILED'),
      trailExport: unavailable('WRITE_FAILED'),
      // The demo's log records signals only, as the app's does by default; there is no file to change it in.
      trailSettings: async (change) => (change === undefined ? { ok: true, level: 1 } : { ok: false, code: 'UNAVAILABLE' }),
      onProjectVcsStatusChanged: ignore,
      replay: async () => {
        const c = await ready;
        return { playback: c.playback(), streamEpoch: c.meta.streamEpoch };
      },
      onEvents: (cb) => { listeners.push(cb); },
      onReplayState: ignore,
      // A link such as ?view=system opens that view once the universe is up, as shots mode does.
      onDebugView: (cb) => {
        if (debugView === 'universe' || debugView === 'system' || debugView === 'planet') {
          ready.then(() => root.setTimeout(() => cb(debugView), 1500), ignore);
        }
      },
      debugReady: ignore,
    });
  }

  /** @param {DemoPage} root */
  function install(root) {
    if (root.AU) return; // inside the app, the real bridge stays
    root.AU = createWindowBridge(root);
  }

  return {
    createDemoBridge, createWindowBridge, shiftTimes, shiftHistogram, shiftSession, install,
    TIME_KEYS, HALF_HOUR, BINS, LOG_SESSIONS,
  };
});
