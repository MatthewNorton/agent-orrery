// @ts-check
// Stream epochs, playback state, and replay commands (live/history switching).
'use strict';

/**
 * @import { PlaybackStatus, ReplayCommand, ReplayResult, ReplayStatePush } from '../../types/contract'
 */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/replay.js');
  const S = A.state, CHROME = A.const.CHROME;
  // What a replay command in flight disables, and what its settling re-enables.
  const REPLAY_BUSY_CHROME = CHROME.HISTORY | CHROME.PROJECT | CHROME.FOCUS | CHROME.SETTINGS | CHROME.IDEAS |
    CHROME.NEEDS_YOU;

  // ---------- epoch / playback / replay helpers ----------
  A.epochOf = function epochOf(value) {
    return value && value.streamEpoch != null ? value.streamEpoch : null;
  };

  A.sameEpoch = function sameEpoch(a, b) {
    return a != null && b != null && String(a) === String(b);
  };

  A.isRetiredEpoch = function isRetiredEpoch(value) {
    if (S.retiredEpochs.has(String(value))) return true;
    return Number.isInteger(value) && Number.isInteger(S.streamEpoch) && value < S.streamEpoch;
  };

  function retireEpoch(value) {
    if (value == null) return;
    S.retiredEpochs.add(String(value));
    while (S.retiredEpochs.size > 64) S.retiredEpochs.delete(S.retiredEpochs.values().next().value);
  }

  // Main's PlaybackStatus is complete (replay-control.js boundedReplayStatus), but a time it
  // has not indexed is null, and the bar keeps the last known one.
  /** @param {PlaybackStatus} value */
  function normalizePlayback(value) {
    /** @param {'minTs' | 'maxTs' | 'cursorTs'} name */
    const known = (name) => (Number.isFinite(value[name]) ? value[name] : S.playback[name]);
    const { mode } = value;
    const maxTs = known('maxTs');
    return {
      mode,
      available: value.available,
      indexing: value.indexing,
      minTs: known('minTs'),
      maxTs,
      cursorTs: mode === 'live' && Number.isFinite(maxTs) ? maxTs : known('cursorTs'),
      playing: value.playing,
      speed: value.speed,
      truncated: value.truncated,
    };
  }

  A.applyPlayback = function applyPlayback(value, updateChrome = true) {
    if (value && typeof value === 'object') S.playback = normalizePlayback(value);
    if (updateChrome) {
      A.renderChromeNow(CHROME.HISTORY | CHROME.FEED | CHROME.PROJECT | CHROME.SETTINGS | CHROME.IDEAS |
        CHROME.NEEDS_YOU);
    }
  };

  /** @param {ReplayStatePush} next */
  A.handleReplayState = function handleReplayState(next) {
    if (S.replayTransitionPending) return;
    const nextEpoch = A.epochOf(next);
    if (nextEpoch != null && S.streamEpoch != null && !A.sameEpoch(nextEpoch, S.streamEpoch)) return;
    A.applyPlayback(next);
  };

  A.playbackReferenceTs = function playbackReferenceTs() {
    return S.playback.mode === 'replay' && Number.isFinite(S.playback.cursorTs)
      ? S.playback.cursorTs : Date.now();
  };

  /** @param {ReplayResult} result */
  function adoptReplayResult(result, forceReset) {
    if (!result || typeof result !== 'object') return;
    const snap = result.snapshot && typeof result.snapshot === 'object' ? result.snapshot : null;
    // The playback mode first: what the seeded snapshot and the events held back for it render,
    // and whether a project counts as new, depend on it.
    A.applyPlayback(result.playback, false);

    const nextEpoch = result.streamEpoch != null
      ? result.streamEpoch : A.epochOf(snap);
    const changedEpoch = nextEpoch != null && !A.sameEpoch(nextEpoch, S.streamEpoch);
    if (snap && (forceReset || changedEpoch || S.streamEpoch == null)) {
      const previousRoute = { ...S.current };
      // A seek is no route the viewer picked: what waited on a rebuild goes on to the next one.
      const waiting = A.rebuildOnItsWay();
      S.routeRequestGeneration++;
      if (S.streamEpoch != null && changedEpoch) retireEpoch(S.streamEpoch);
      if (nextEpoch != null) S.streamEpoch = nextEpoch;
      A.seedStore(snap);
      S.lastEventSequence = Number.isFinite(snap.eventSequence) ? snap.eventSequence : -Infinity;
      S.historyPreviewTs = null;
      // A complete route rebuild is the safe reconciliation point: it removes
      // projects, galaxies, and ships that do not exist at the new cursor
      // without adding reset branches to each scene.
      if (!S.booting && S.activeView) A.rebuildRoute(previousRoute, waiting && waiting.after);
      else if (!S.booting) A.renderChrome();
      drainDeferredEpochEvents();
      return;
    }
    // issueReplay re-renders the history bar and the project card as it settles.
    A.renderChromeNow(CHROME.FEED);
  }

  /** @param {ReplayResult} result */
  A.adoptLiveRestart = function adoptLiveRestart(result) {
    adoptReplayResult(result, true);
  };

  /**
   * Builds `route`'s view again. Returns the opening, which its callers leave unhandled: a rebuild
   * that fails is said as an uncaught rejection (the console, the test runs' RENDERER_ERRORS).
   * `after` is what waited on a rebuild this one replaces: it waits on this one, or runs once the
   * universe is shown when this opens none.
   * @param {{ view: string, projectId: string | null, planetName: string | null } | null} route
   * @param {(() => void) | null} [after]
   */
  A.rebuildRoute = function rebuildRoute(route, after = null) {
    if (!route || route.view === 'universe' || !route.projectId ||
        !S.store.projects.has(route.projectId)) {
      A.showUniverse();
      // In a task of its own, as after a rebuild that lands: the caller finishes first, and a route
      // begun meanwhile drops it.
      const request = S.routeRequestGeneration;
      if (after) queueMicrotask(() => { if (request === S.routeRequestGeneration) after(); });
      return;
    }
    const opening = route.view === 'planet' && route.planetName
      ? A.openPlanet(route.projectId, route.planetName) : A.openSystem(route.projectId);
    // What is asked while this is on its way leaves it to land and sets `after` (the last ask wins),
    // which runs once it has, wherever its own fallbacks took it (A.fallBack), unless another route
    // began meanwhile.
    const rebuild = S.rebuild = { request: S.routeRequestGeneration, after };
    const landed = () => {
      const live = A.rebuildOnItsWay() === rebuild;
      if (S.rebuild === rebuild) S.rebuild = null;
      if (live && rebuild.after) rebuild.after();
    };
    // In a task of its own, so a throw there cannot take the place of the opening's own rejection.
    return opening.finally(() => queueMicrotask(landed));
  };

  // The rebuild of the view shown on its way (rebuildRoute), still the latest route, or null.
  A.rebuildOnItsWay = () => (S.rebuild && S.rebuild.request === S.routeRequestGeneration ? S.rebuild : null);

  /**
   * The latest route falling back to another view (`open`, which begins a route): a rebuild on its
   * way goes on with the route it falls back to, which no viewer asked for.
   * @template T @param {() => T} open @returns {T}
   */
  A.fallBack = function fallBack(open) {
    const rebuild = A.rebuildOnItsWay();
    const next = open();
    if (rebuild) rebuild.request = S.routeRequestGeneration;
    return next;
  };

  function drainDeferredEpochEvents() {
    if (S.deferredEpochBatches.length === 0) return;
    const queued = S.deferredEpochBatches;
    S.deferredEpochBatches = [];
    for (const packet of queued) {
      const incomingEpoch = A.epochOf(packet.meta);
      if (incomingEpoch == null || A.sameEpoch(incomingEpoch, S.streamEpoch)) {
        A.handleSequencedEvents(packet.batch, packet.meta);
      } else if (!A.isRetiredEpoch(incomingEpoch)) {
        S.deferredEpochBatches.push(packet);
      }
    }
  }

  /** @param {ReplayCommand} command */
  A.issueReplay = async function issueReplay(command) {
    const request = ++S.replayRequest;
    const isCurrent = () => request === S.replayRequest;
    const modeBoundary = command.action === 'seek' || command.action === 'live';
    await AUR.settleBusy({
      raise() {
        if (modeBoundary) S.replayTransitionPending = true;
        S.replayBusy = true;
        A.renderChromeNow(REPLAY_BUSY_CHROME);
      },
      // The events that waited for the answer go after it, into the stream it brought. After a
      // raise() that threw, the bar is drawn in a frame: a second throw here would replace its error.
      lower(raised) {
        S.replayTransitionPending = false;
        S.replayBusy = false;
        S.historyPreviewTs = null;
        const queued = S.transitionEventQueue;
        S.transitionEventQueue = [];
        for (const packet of queued) A.handleSequencedEvents(packet.batch, packet.meta);
        if (raised) A.renderChromeNow(REPLAY_BUSY_CHROME);
        else A.scheduleChrome(REPLAY_BUSY_CHROME);
      },
      isCurrent,
    }, async () => {
      const result = await AU.replay(command);
      if (isCurrent()) adoptReplayResult(result, modeBoundary);
      return result;
    }, (error) => { if (isCurrent()) AUR.log('replay command failed', error && error.message); });
  };
})();
