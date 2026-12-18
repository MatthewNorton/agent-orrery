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
    A.expectShipLog(projectId);
    const data = await AUR.fetchSystem(projectId);
    if (request !== S.routeRequestGeneration || !A.sameEpoch(requestedEpoch, S.streamEpoch)) return;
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
    // The planet can return before its system. Keep its live edits current until the route takes it.
    if (data?.settlement && request === S.routeRequestGeneration) S.planetSystem.arriving = { request, data };
    const held = await systemRequest;
    if (S.planetSystem?.arriving?.request === request) S.planetSystem.arriving = null;
    if (request !== S.routeRequestGeneration || !A.sameEpoch(requestedEpoch, S.streamEpoch)) return;
    if (!data) { AUR.log('no planet data for', projectId, name); return A.fallBack(() => A.openSystem(projectId)); }
    S.planetSystem.data = held;
    // Main answers with the name the system view draws the planet under; its casing can differ.
    A.setView('planet', { planet: data, projectId, name: data.name, store: S.store }, trip);
    A.planetSystemOpened(projectId);
  };

  function back() {
    if (S.activeView?.leaveSurface) return S.activeView.leaveSurface();
    if (S.current.view === 'planet' && S.current.projectId) A.goSystem(S.current.projectId);
    else A.goUniverse();
  }

  // Direct project links (feed, recent, task views) jump to the system. A Fleet row's glyph uses the
  // agent-focus flow (app/agent-focus.js), the rest of the row showShipOnMap.
  A.jumpToProject = function jumpToProject(projectId) {
    if (!projectId || !S.store.projects.has(projectId)) return;
    if (S.current.view === 'system' && S.current.projectId === projectId) return;
    A.goSystem(projectId);
  };

  /**
   * A Fleet row's body: marks ship `id` where the view shown draws it (the universe, or its own
   * system, brought into view), else travels to the universe and marks it there. The ship view,
   * shown or on its way, is left first, and a route on its way is dropped, except a rebuild of the
   * view shown (A.rebuildRoute, after a history seek): that lands, and this runs again in the view it
   * built; until then the view shown marks the ship if it can, and nothing else is done. A ship the
   * map does not draw, or one no framing puts in view, is said in a toast: "behind a panel" only
   * where the universe drew it under the chrome. Whether a ship was marked.
   * @param {string} id
   */
  A.showShipOnMap = function showShipOnMap(id) {
    const key = String(id);
    const ship = S.store.ships.get(key);
    if (!ship) return false;
    const had = document.activeElement;
    if (S.agentFocus.shipId || S.agentFocus.pendingShipId) A.exitAgentFocus(false);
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
    // Drawing the Fleet again (a view switch, the ship view left) took focus off the body clicked.
    if (had && !had.isConnected) {
      const body = A.fleetRowButton(key, 'agent-body');
      if (body) body.focus({ preventScroll: true });
    }
    if (waits) return false;
    if (marked === false) A.showToast(`${ship.name} is not on the map.`);
    else if (marked === 'covered') A.showToast(`${ship.name} is behind a panel.`);
    else if (marked !== true) A.showToast(`${ship.name} could not be brought into view.`);
    return marked === true;
  };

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
