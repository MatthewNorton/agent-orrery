// @ts-check
// Renderer store: snapshot seeding, event reducer, hull promotions.
'use strict';

/** @import { AUEvent, Snapshot } from '../../types/contract' */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/store.js');
  const S = A.state, C = A.const;
  // One more build on a count, which stops where main's does (src/main/shared/values.js).
  /** @param {number} [count] */
  const oneMore = (count) => Math.min((count || 0) + 1, Number.MAX_SAFE_INTEGER);

  // A ship's last verified write identifies its active folder. Ship presence in a project,
  // tool-use intentions and historical plots alone never select a construction site.
  const writes = new Map();
  const finished = ship => ship.attention === 'done' || ship.turnOutcome === 'aborted';
  function activeWrite(id, write, projectId, key) {
    if (!write || key == null || S.playback?.mode !== 'live' || write.project !== projectId || write.key !== key) return null;
    const ship = S.store.ships.get(id);
    return ship?.project === projectId && !finished(ship) ? { ...write, ship } : null;
  }

  // Collect once per system update, independent of the number of planets.
  A.buildingFolders = function buildingFolders(projectId) {
    const keys = new Set();
    for (const [id, write] of writes) {
      if (activeWrite(id, write, projectId, write.key)) keys.add(write.key);
    }
    return keys;
  };

  A.folderBuilds = function folderBuilds(projectId, key) {
    const active = [];
    for (const [id, write] of writes) {
      const build = activeWrite(id, write, projectId, key);
      if (build) active.push(build);
    }
    return active;
  };

  A.folderBuild = function folderBuild(projectId, key, shipId = null) {
    if (shipId != null) return activeWrite(shipId, writes.get(shipId), projectId, key);
    let latest = null;
    for (const [id, write] of writes) {
      if (!latest || write.seq > latest.seq) latest = activeWrite(id, write, projectId, key) || latest;
    }
    return latest;
  };

  /** @param {Snapshot} snap */
  A.seedStore = function seedStore(snap) {
    A.away?.reset();
    const h = snap && snap.buildHistogram;
    S.store.buildHistogram = h && Array.isArray(h.bins) && h.bins.length === 48 && h.bins.every(Number.isFinite)
      ? { day: h.day, bins: h.bins.slice() } : null;
    S.store.projects.clear();
    S.store.ships.clear();
    writes.clear();
    S.store.feed = [];
    if (snap && Array.isArray(snap.projects)) {
      for (const p of snap.projects) S.store.projects.set(p.id, p);
    }
    if (snap && Array.isArray(snap.ships)) {
      for (const s of snap.ships) S.store.ships.set(s.id, s);
    }
    if (snap && Array.isArray(snap.feed)) {
      S.store.feed = snap.feed.slice(-C.FEED_CAP);
    }
    // Live carries the run's warnings; a replay snapshot carries none and leaves them be.
    if (snap && Array.isArray(snap.warnings)) S.store.warnings = snap.warnings.filter((text) => typeof text === 'string');
  };

  /** @param {AUEvent} ev */
  A.applyEvent = function applyEvent(ev) {
    switch (ev.type) {
      case 'project-added':
      case 'project-updated':
        S.store.projects.set(ev.project.id, ev.project);
        break;
      case 'ship-spawned':
        writes.delete(ev.ship.id);
        S.store.ships.set(ev.ship.id, ev.ship);
        break;
      case 'ship-updated':
        if (finished(ev.ship) || writes.get(ev.ship.id)?.project !== ev.ship.project) writes.delete(ev.ship.id);
        S.store.ships.set(ev.ship.id, ev.ship);
        break;
      case 'ship-departed':
        writes.delete(ev.shipId);
        S.store.ships.delete(ev.shipId);
        break;
      case 'feed':
        S.store.feed.push(ev.entry);
        if (S.store.feed.length > C.FEED_CAP) S.store.feed = S.store.feed.slice(-C.FEED_CAP);
        if (ev.entry.kind === 'warning' && !S.store.warnings.includes(ev.entry.text)) S.store.warnings.push(ev.entry.text);
        break;
      case 'build': {
        const ship = S.store.ships.get(ev.shipId);
        // Ignore an aborted turn's late marker, not its edit. Attention can still
        // say done during a new turn's first build until the poll ends.
        if (S.playback?.mode === 'live' && ship && ship.project === ev.project && ship.turnOutcome !== 'aborted') {
          if (AUR.living.validBuild(ev)) {
            writes.set(ev.shipId, { project: ev.project, key: ev.key, file: AUR.living.plotFile(ev.file), seq: ev.seq });
          } else writes.delete(ev.shipId);
        }
        const p = S.store.projects.get(ev.project);
        if (p) p.totalBuilds = oneMore(p.totalBuilds);
        // The open planet's count keeps pace with main's, which is one count per key: two folders that
        // share a key share it, whichever of them the build flies to (AUR.planetOfBuild).
        const pd = A.activePlanetData();
        if (pd && ev.project === S.current.projectId && AUR.planetOfBuild([pd], ev)) pd.builds = oneMore(pd.builds);
        // Security: a replay or live restart can leave the previous planet on screen
        // while the new snapshot loads. Keep its buildings confined to its own stream.
        if (pd?.settlement && S.playback.mode === 'live' && !A.rebuildOnItsWay()) AUR.living.recordBuild(pd, ev);
        const arriving = S.planetSystem?.arriving;
        if (arriving && S.playback.mode === 'live' && arriving.request === S.routeRequestGeneration) {
          const next = arriving.data;
          const before = next.settlement.through;
          AUR.living.recordBuild(next, ev);
          if (next.settlement.through !== before) next.builds = oneMore(next.builds);
        }
        if (ev.isNew) A.refreshPlanetSystem(ev.project);
        // A ship-updated can precede the build it reports (and Codex patches
        // send none), so the stored count follows build events too.
        if (ship) S.store.ships.set(ship.id, { ...ship, builds: oneMore(ship.builds) });
        // Same binning as src/main/shared/build-histogram.js: half hours of the snapshot's day.
        const h = S.store.buildHistogram;
        if (h && Number.isFinite(ev.ts) && ev.ts >= h.day && ev.ts < h.day + 86400000) {
          h.bins[Math.min(47, Math.floor((ev.ts - h.day) / 1800000))] += 1;
        }
        break;
      }
      case 'trail':
        A.takeShipLogEvent(ev);
        break;
      default: break;
    }
  };

  /**
   * @param {AUEvent[]} batch
   * @returns {Set<string>}
   */
  A.workedShipIds = function workedShipIds(batch) {
    const ids = new Set();
    for (const ev of batch) {
      if (ev.type === 'ship-updated') ids.add(ev.ship.id);
      else if (ev.type === 'build') ids.add(ev.shipId);
    }
    return ids;
  };

  /**
   * Promotes the hulls of these ships whose build count crossed a rank.
   * @param {Iterable<string>} ids
   */
  A.refreshShipHulls = function refreshShipHulls(ids) {
    const scene = S.activeScene;
    if (!scene || !AUR.ships || typeof AUR.ships.refresh !== 'function') return;
    for (const id of ids) {
      const ship = S.store.ships.get(id);
      if (ship) AUR.ships.refresh(scene, ship);
    }
  };
})();
