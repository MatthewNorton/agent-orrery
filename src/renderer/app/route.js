// @ts-check
// Routes: the universe, a project's system and one of its planets, the back button, and the
// views main asks for in shots mode (kit/SPEC.md §8). Each builds its view through A.setView.
'use strict';

/** @import { DebugView, PlanetData, SystemData } from '../../types/contract' */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/route.js');
  const S = A.state;

  // ---------- routes ----------
  /**
   * Where view `name` built from `data` is: its route, which A.setView makes the app's (kit/SPEC.md view contract).
   * @param {string} name @param {{ projectId?: string, name?: string }} data
   */
  A.viewRoute = function viewRoute(name, data) {
    return { view: name, projectId: data.projectId ?? null, planetName: name === 'planet' ? data.name : null };
  };

  /**
   * Every route starts here: an older route's answer will be dropped, and a camera travel ends at
   * once unless it is `trip`, this route's own (app/travel.js). Returns this route's request.
   * @param {object | null} [trip]
   */
  A.beginRoute = function beginRoute(trip) {
    if (!trip || S.travel.trip !== trip) A.endTravel(true);
    return ++S.routeRequestGeneration;
  };

  /** @param {object | null} [trip] a camera travel (app/travel.js) the view is handed to */
  A.showUniverse = function showUniverse(trip) {
    A.beginRoute(trip);
    A.setView('universe', { store: S.store }, trip);
  };

  /** @param {string} projectId @param {object | null} [trip] */
  A.openSystem = async function openSystem(projectId, trip) {
    const request = A.beginRoute(trip);
    const requestedEpoch = S.streamEpoch;
    const focused = S.agentFocus?.shipId;
    A.expectShipLog(projectId);
    const data = await AUR.fetchSystem(projectId);
    if (request !== S.routeRequestGeneration || !A.sameEpoch(requestedEpoch, S.streamEpoch)) return;
    // A newer glyph click can take the current system's camera without starting a route.
    // Keep that focus unless a history snapshot needs to replace the view.
    if (S.agentFocus?.shipId && S.agentFocus.shipId !== focused && !A.rebuildOnItsWay()) return;
    // None: main has no such system, its answer lists no planets, or the call failed (logged there).
    if (!data) { AUR.log('no system data for', projectId); return A.fallBack(() => A.showUniverse()); }
    A.setView('system', { system: data, projectId, store: S.store }, trip);
  };

  /**
   * @param {string} projectId @param {string} name @param {SystemData} [system] from a caller that holds it current (the system view)
   * @param {object | null} [trip]
   */
  A.openPlanet = async function openPlanet(projectId, name, system, trip) {
    const request = A.beginRoute(trip);
    const requestedEpoch = S.streamEpoch;
    // The system rides along for the planet card's solar-system totals; without it they show dashes.
    const systemRequest = A.requestPlanetSystem(projectId, system);
    /** @type {PlanetData} */
    let data = null;
    try { data = await AU.getPlanet(projectId, name); } catch (e) { AUR.log('getPlanet err', e && e.message); }
    const held = await systemRequest;
    if (request !== S.routeRequestGeneration || !A.sameEpoch(requestedEpoch, S.streamEpoch)) return;
    if (!data) { AUR.log('no planet data for', projectId, name); return A.fallBack(() => A.openSystem(projectId)); }
    S.planetSystem.data = held;
    // Main answers with the name the system view draws the planet under; its casing can differ.
    A.setView('planet', { planet: data, projectId, name: data.name, store: S.store }, trip);
    A.planetSystemOpened(projectId);
  };

  function back() {
    if (S.current.view === 'planet' && S.current.projectId) A.goSystem(S.current.projectId);
    else A.goUniverse();
  }

  const inSystem = projectId => S.current.view === 'system' && S.current.projectId === projectId;

  // Direct project links (feed, recent, task views) jump to the system.
  A.jumpToProject = function jumpToProject(projectId) {
    if (!projectId || !S.store.projects.has(projectId)) return;
    if (inSystem(projectId)) return;
    A.goSystem(projectId);
  };

  function leaveShipView() {
    if (S.agentFocus.shipId || S.agentFocus.pendingShipId) A.exitAgentFocus(false);
  }

  /** Fleet opens the selected ship's project even when another map already draws it.
   * @param {string} id */
  A.openFleetSystem = async function openFleetSystem(id, had = document.activeElement) {
    const key = String(id);
    const project = S.store.ships.get(key)?.project;
    if (!project || !S.store.projects.has(project)) return;
    leaveShipView();
    const rebuild = A.rebuildOnItsWay();
    if (rebuild) {
      // A seek can replace both the ship and its project. Resolve them again on arrival.
      rebuild.after = () => A.openFleetSystem(key, had);
      return;
    }
    if (inSystem(project)) A.beginRoute(); // cancel a pending departure without reloading
    else {
      const opening = A.goSystem(project);
      const request = S.routeRequestGeneration;
      await opening;
      if (request !== S.routeRequestGeneration || !inSystem(project)) return;
    }
    const ship = S.store.ships.get(key);
    if (ship?.project !== project) return;
    finishMark(key, ship.name, S.activeView.markShip(key, ship.name), had);
  };

  /** Locate a ship on the current map, falling back to the universe if necessary.
   * @param {string} id */
  A.showShipOnMap = function showShipOnMap(id) {
    const key = String(id);
    const ship = S.store.ships.get(key);
    if (!ship) return false;
    const had = document.activeElement;
    leaveShipView();
    const rebuild = A.rebuildOnItsWay();
    if (rebuild) rebuild.after = () => A.showShipOnMap(key);
    else A.beginRoute();
    /** @type {boolean | 'covered' | 'away'} true once marked; else why not (a view's markShip) */
    let marked = S.activeView ? S.activeView.markShip(key, ship.name) : false;
    const waits = marked !== true && Boolean(rebuild); // the view rebuilt answers, through `after`
    if (marked !== true && !waits && S.current.view !== 'universe') {
      A.goUniverse();
      marked = S.current.view === 'universe' ? S.activeView.markShip(key, ship.name) : false;
    }
    return finishMark(key, ship.name, marked, had, waits);
  };

  function finishMark(key, name, marked, had, waits = false) {
    // Restore a replaced button without taking focus from another control during travel.
    if (had && !had.isConnected && document.activeElement === document.body) {
      const body = A.fleetRowButton(key, 'agent-body');
      if (body) body.focus({ preventScroll: true });
    }
    if (waits) return false;
    if (marked === false) A.showToast(`${name} is not on the map.`);
    else if (marked === 'covered') A.showToast(`${name} is behind a panel.`);
    else if (marked !== true) A.showToast(`${name} could not be brought into view.`);
    return marked === true;
  }

  A.wireBackButton = function wireBackButton() {
    const btn = document.getElementById('back-btn');
    btn.addEventListener('click', back);
  };

  // ---------- debug / shots ----------
  function pickDemoProject() {
    let best = null;
    for (const p of S.store.projects.values()) {
      if (!p.exists) continue;
      if (!best || p.lastActivity > best.lastActivity) best = p;
    }
    if (best) return best;
    // fallback: any project at all
    for (const p of S.store.projects.values()) return p;
    return null;
  }

  function largestPlanet(planets) {
    if (!planets || !planets.length) return null;
    let best = planets[0];
    let bestScore = AUR.planetWeight(best);
    for (const p of planets) {
      const s = AUR.planetWeight(p);
      if (s > bestScore) { best = p; bestScore = s; }
    }
    return best;
  }

  /** @param {DebugView} view */
  A.handleDebugView = async function handleDebugView(view) {
    try {
      if (view === 'system') {
        const p = pickDemoProject();
        if (p) await A.openSystem(p.id);
      } else if (view === 'planet') {
        const p = pickDemoProject();
        if (p) {
          const sys = await AUR.fetchSystem(p.id);
          const planet = sys ? largestPlanet(sys.planets) : null;
          if (planet) await A.openPlanet(p.id, planet.name);
        }
      } else {
        if (S.current.view !== 'universe') A.showUniverse();
      }
    } catch (e) {
      AUR.log('debug-view handling issue:', view, e && e.message);
    }
    signalReadyOnce();
  };

  // Fire AU.debugReady() exactly once, after the active scene is ready and has
  // rendered one frame. Never from a recurring observable.
  function signalReadyOnce() {
    const scene = S.activeScene;
    if (!scene || scene.isDisposed) { AU.debugReady(); return; }
    scene.executeWhenReady(() => {
      if (scene.isDisposed) { AU.debugReady(); return; }
      scene.onAfterRenderObservable.addOnce(() => AU.debugReady());
    });
  }
})();
