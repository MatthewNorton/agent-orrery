// @ts-check
// Boot, event routing, view switching. The routes that switch views are app/route.js.
'use strict';

/** @import { AUEvent, BatchMeta, ProjectVcsStatus, ProjectVcsStatusEvent } from '../../types/contract' */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/boot.js');
  const S = A.state, C = A.const;

  // ---------- boot ----------
  async function boot() {
    S.canvas = document.getElementById('renderCanvas');
    S.engine = new BABYLON.Engine(S.canvas, true, {
      preserveDrawingBuffer: true, stencil: true, antialias: true,
    }, true);
    A.wireRenderQuality();
    A.wireScenery();
    A.wireTravel();
    A.wirePanels();
    S.engine.runRenderLoop(A.drawFrame);
    const onChromeResize = () => {
      A.refitRails();
      A.applyRenderScale();
      S.engine.resize();
      if (S.activeView) S.activeView.resize();
    };
    window.addEventListener('resize', onChromeResize);
    const chromeObserver = new ResizeObserver(onChromeResize);
    for (const id of ['topbar', 'rail-left', 'sidebar', 'history-bar']) {
      const el = document.getElementById(id);
      if (el) chromeObserver.observe(el);
    }
    A.wireHistoryBar();
    A.wireOrbit();
    A.wireModules();
    A.wireTasksPanel();
    A.wireIdeasPanel();
    A.wireShipLog();
    A.wireCommandRail();
    A.wireAgentFocus();
    A.wireNeedsYou();
    A.startClock();
    A.wireProjectSearch();
    A.wireProjectDirectory();
    A.wireProjectSettings();
    A.wireLogLevel();
    A.wireKeys();

    // Subscribe before taking the snapshot. Every tracker event has a
    // monotonic sequence within its stream epoch, so batches racing the
    // snapshot can be reconciled without duplication or loss.
    AU.onEvents(routeEvents);
    AU.onReplayState(A.handleReplayState);
    AU.onTasksChanged(A.handleTasksChanged);
    AU.onRootTasksChanged(A.handleRootTasksChanged);
    AU.onProjectVcsStatusChanged(routeProjectVcsStatus);
    const snap = await AU.snapshot();
    A.seedStore(snap);
    S.streamEpoch = A.epochOf(snap);
    A.applyPlayback(snap && snap.playback, false);
    A.wireAway();
    const cutoff = Number.isFinite(snap && snap.eventSequence) ? snap.eventSequence : -Infinity;
    S.lastEventSequence = cutoff;
    const queued = S.bootEventQueue;
    S.bootEventQueue = [];
    S.booting = false;
    for (const packet of queued) A.handleSequencedEvents(packet.batch, packet.meta);
    const queuedVcs = S.bootVcsQueue;
    S.bootVcsQueue = [];
    for (const packet of queuedVcs) routeProjectVcsStatus(packet.status, packet.meta);

    await AUR.loadLabelFonts();
    A.wireBackButton();
    A.showUniverse();
    A.refreshIdeas();
    S.ideaPanel.interval = setInterval(A.refreshIdeas, 5_000);
    A.renderChrome();

    AU.onDebugView(A.handleDebugView);
  }

  /**
   * @param {AUEvent[]} batch
   * @param {BatchMeta} meta
   */
  function routeEvents(batch, meta) {
    if (S.booting) S.bootEventQueue.push({ batch, meta });
    else if (S.replayTransitionPending) S.transitionEventQueue.push({ batch, meta });
    else A.handleSequencedEvents(batch, meta);
  }

  function vcsFreshness(status) {
    if (!status || typeof status !== 'object') return -Infinity;
    return Math.max(
      Number.isFinite(status.checkedAt) ? status.checkedAt : -Infinity,
      status.github && Number.isFinite(status.github.checkedAt)
        ? status.github.checkedAt : -Infinity
    );
  }

  /**
   * @param {ProjectVcsStatus} status
   * @param {BatchMeta} meta
   */
  function routeProjectVcsStatus(status, meta) {
    if (!status || typeof status.projectId !== 'string' ||
        (meta && meta.mode && meta.mode !== 'live')) return;
    if (S.booting) {
      S.bootVcsQueue.push({ status, meta });
      return;
    }
    const incomingEpoch = A.epochOf(meta);
    if (S.playback.mode !== 'live' ||
        (incomingEpoch != null && S.streamEpoch != null && !A.sameEpoch(incomingEpoch, S.streamEpoch))) return;
    const project = S.store.projects.get(status.projectId);
    if (!project || vcsFreshness(project.vcs) > vcsFreshness(status)) return;
    S.store.projects.set(status.projectId, { ...project, vcs: status });
    /** @type {ProjectVcsStatusEvent} */
    const event = { type: 'project-vcs-status', projectId: status.projectId, status };
    if (S.activeView) {
      try { S.activeView.update([event]); } catch (error) { AUR.log('VCS view update failed'); }
    }
    A.scheduleChrome(C.CHROME.PROJECT | C.CHROME.SEARCH | C.CHROME.DIRECTORY);
  }

  /**
   * @param {AUEvent[]} batch
   * @param {BatchMeta} meta
   */
  A.handleSequencedEvents = function handleSequencedEvents(batch, meta) {
    if (!Array.isArray(batch)) return;
    const incomingEpoch = A.epochOf(meta);
    if (incomingEpoch != null && S.streamEpoch != null && !A.sameEpoch(incomingEpoch, S.streamEpoch)) {
      if (!A.isRetiredEpoch(incomingEpoch)) {
        S.deferredEpochBatches.push({ batch, meta });
      }
      return;
    }
    if (S.streamEpoch == null && incomingEpoch != null) S.streamEpoch = incomingEpoch;
    const unseen = [];
    for (const ev of batch) {
      if (Number.isFinite(ev.seq)) {
        if (ev.seq <= S.lastEventSequence) continue;
        S.lastEventSequence = ev.seq;
      }
      unseen.push(ev);
    }
    if (unseen.length) handleEvents(unseen, meta?.mode !== 'replay');
  };

  /**
   * One frame of the render loop. Until a camera travel's swap (app/travel.js) the view it leaves
   * is drawn, and the one it goes to is drawn under it until that is ready to draw.
   */
  A.drawFrame = function drawFrame() {
    if (A.orbit?.scene) return draw(A.orbit.scene);
    const trip = S.travel.trip;
    const next = trip && trip.next;
    if (next && !next.ready) draw(next.scene);
    draw(next ? trip.leg.scene : S.activeScene);
    if (S.agentFocus.shipId) {
      const now = performance.now();
      if (now - S.agentFocus.lastFlightUpdate >= 250) {
        S.agentFocus.lastFlightUpdate = now;
        A.renderAgentFocusFlightTarget();
      }
    }
  };

  // Where a message starts to name a file or an address: a URL, a drive or network path, a POSIX path.
  const PATH = /[a-z][\w+.-]*:\/\/|(?<!\w)[a-z]:[\\/]|\\\\|(?<![\w.-])\/(?=[^\s/])/i;

  /**
   * A frame that throws is dropped and the next one drawn. The log is a sample to find the fault by,
   * not a record of each error: a scene's first error, then each whose text differs from the last
   * logged, FRAME_ERRORS at most. The text is the error's name and message, cut where it names a path
   * and at FRAME_ERROR_CHARS. @param {BABYLON.Scene} scene
   */
  function draw(scene) {
    if (!scene || scene.isDisposed) return;
    try {
      scene.render();
    } catch (error) {
      const full = AUR.errorText(error);
      const at = full.search(PATH);
      const text = (at < 0 ? full : full.slice(0, at).trimEnd() + ' (path)').slice(0, C.FRAME_ERROR_CHARS);
      const logged = S.frameErrors.get(scene);
      if (logged && (logged.text === text || logged.count >= C.FRAME_ERRORS)) return;
      S.frameErrors.set(scene, { text, count: logged ? logged.count + 1 : 1 });
      AUR.log('frame failed:', text);
    }
  }

  // ---------- event routing ----------
  /** @param {AUEvent[]} batch @param {boolean} liveBatch */
  function handleEvents(batch, liveBatch) {
    const away = liveBatch ? A.away?.collector : null;
    let chromeMask = 0;
    let recoveredRoute = null;
    for (const ev of batch) {
      // The seeded snapshot already contains every boot-time project before
      // queued events are reconciled. Checking store membership therefore
      // distinguishes a genuinely new live project even if its event arrives
      // around the end of renderer boot.
      if (ev.type === 'project-added' && ev.project && S.playback.mode === 'live' &&
          !S.store.projects.has(ev.project.id)) {
        S.liveProjectEvents.set(ev.project.id, Number.isFinite(ev.project.firstSeen)
          ? ev.project.firstSeen : Date.now());
        while (S.liveProjectEvents.size > C.HISTORY_MARKER_LIMIT) {
          S.liveProjectEvents.delete(S.liveProjectEvents.keys().next().value);
        }
      }
      const previous = ev.type === 'project-updated' && ev.project
        ? S.store.projects.get(ev.project.id) : null;
      away?.observe(ev);
      A.applyEvent(ev);
      chromeMask |= A.chromeMaskFor(ev);
      if (previous && ev.type === 'project-updated' && previous.exists === false &&
          ev.project.exists === true &&
          S.current.view !== 'universe' && S.current.projectId === ev.project.id) {
        recoveredRoute = { ...S.current };
      }
    }
    if (S.activeView) {
      try { S.activeView.update(batch); } catch (e) { AUR.log('view update err', e && e.message); }
    }
    A.refreshShipHulls(A.workedShipIds(batch));
    if (S.agentFocus.shipId && !S.store.ships.has(S.agentFocus.shipId)) {
      A.exitAgentFocus(false);
    }
    // Project creation is rare and its live-region announcement should not
    // wait behind a busy scene/chrome animation frame.
    if (chromeMask & C.CHROME.HISTORY) A.renderHistory();
    A.scheduleChrome(chromeMask);
    // What waited on a rebuild on its way (a Fleet row's click) goes on to this one.
    if (recoveredRoute) {
      queueMicrotask(() => {
        const waiting = A.rebuildOnItsWay();
        A.rebuildRoute(recoveredRoute, waiting && waiting.after);
      });
    }
    // A click on main's desktop notification, answered with the whole batch applied.
    for (const ev of batch) {
      if (ev.type !== 'attention-answer') continue;
      A.answerNeedsYouNotification({ id: ev.shipId, name: ev.name }).then(undefined,
        (error) => AUR.log('attention-answer handler failed:', AUR.errorText(error)));
    }
  }

  // ---------- view switching ----------
  // The extras a view may leave out, as no-ops; the view contract in kit/SPEC.md §2 says what each does.
  const VIEW_DEFAULTS = {
    resize() {}, setQuality() {}, setSkyLook() {}, setOrbitRings() {}, setSearchMatches() {}, setShipFocus() {},
    focusShip: () => false, shipFocusState: () => null, travelAnchor: () => null, setTravelFade() {}, setTravelPose() {},
    markPlanet: () => false, markShip: () => false, showRoute: () => 0, clearRoute() {},
  };

  function makeCtx() {
    return {
      store: S.store, galaxyFields: S.galaxyFields, worldMaps: S.worldMaps, quality: S.renderQuality,
      skyLook: S.skyLook, orbitRings: S.orbitRings,
      openSystem: A.goSystem, openPlanet: A.goPlanet, defaultPanelRoom: A.defaultPanelRoom,
      buildingFolders: A.buildingFolders, folderBuilds: A.folderBuilds, landOnBuild: A.landOnBuild,
      // The stream a view's scene is shown in, null once another view has its place (kit/SPEC.md view contract).
      shown: (scene) => (S.activeScene === scene ? String(S.streamEpoch) : null),
    };
  }

  /**
   * View `name` built from `data` takes the place of the one shown, with its route, or falls back (kit/SPEC.md view contract).
   * With the route's camera travel, `trip` (app/travel.js), the old view goes once that travel is over.
   * @param {string} name @param {object} data @param {object} [trip]
   */
  A.setView = function setView(name, data, trip) {
    A.orbit?.close();
    const factory = AUR.views[name];
    if (typeof factory !== 'function') {
      AUR.log('view factory missing:', name);
      if (name !== 'universe') return A.fallBack(() => A.showUniverse());
      return;
    }
    let next;
    try {
      next = AUR.buildView(factory, S.engine, data, makeCtx());
    } catch (e) {
      AUR.log('view build failed:', name, e && e.message);
      A.endTravel();
      if (name !== 'universe') return A.fallBack(() => A.showUniverse());
      return;
    }
    for (const [key, fallback] of Object.entries(VIEW_DEFAULTS)) {
      if (typeof next[key] !== 'function') next[key] = fallback;
    }
    const old = S.activeView;
    A.clearProjectSearch();
    if (S.agentFocus.shipId) A.exitAgentFocus(false);
    let handed = false;
    try {
      handed = Boolean(trip) && A.travelBook(trip, next, () => { if (old) disposeSettled(old); });
    } catch (error) {
      AUR.log('camera travel failed:', AUR.errorText(error)); // the view still opens, as a cut
    }
    if (!handed) A.endTravel();
    S.activeView = next;
    S.activeScene = next.scene;
    Object.assign(S.current, A.viewRoute(name, data));
    document.body.dataset.view = name;
    A.stopTasksView();
    if (old && !handed) disposeSettled(old);
    A.renderChrome();
    if (name === 'system' && S.current.projectId) A.startTasksView(S.current.projectId);
    A.showShipLog(name === 'system' && S.current.projectId ? data : null);
    A.refreshProjectSearchFromStore();
  };

  function disposeSettled(view) {
    const scene = view.scene;
    const finish = () => { try { view.dispose(); } catch (e) { /* ignore */ } };
    const pending = scene && scene.environmentBRDFTexture;
    const settled = () => !pending || typeof pending.isReady !== 'function' || pending.isReady();
    if (settled()) return finish();
    try { if (typeof scene.detachControl === 'function') scene.detachControl(); } catch (e) { /* ignore */ }
    // Kit 13 (2026-09-28): keep this bounded poll. Babylon 9.28's onLoadObservable fires
    // when the RGBD image loads, BEFORE the async BRDF decode; the internal texture's
    // isReady() is the only completion signal, and an addOnce registered after the load
    // event never fires. Disposing during the decode throws inside Babylon (fast --shots
    // view switches reproduce it). Poll: 50 ms steps, 4 s bound, then dispose regardless.
    let waited = 0;
    const tick = () => {
      if (settled() || waited >= 4000) return finish();
      waited += 50;
      setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  }

  // ---------- go ----------
  boot().catch((e) => {
    console.error('[boot-failure]', e && e.message ? e.message : e);
  });
})();
