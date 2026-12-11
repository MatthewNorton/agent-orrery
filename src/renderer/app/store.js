// @ts-check
// Renderer store: snapshot seeding, event reducer, attention alerts, hull promotions.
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

  /** @param {Snapshot} snap */
  A.seedStore = function seedStore(snap) {
    const h = snap && snap.buildHistogram;
    S.store.buildHistogram = h && Array.isArray(h.bins) && h.bins.length === 48 && h.bins.every(Number.isFinite)
      ? { day: h.day, bins: h.bins.slice() } : null;
    S.store.projects.clear();
    S.store.ships.clear();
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
    // Live carries the run's provider warnings; a replay snapshot carries none and leaves them be.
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
        S.store.ships.set(ev.ship.id, ev.ship);
        break;
      case 'ship-updated': {
        const previous = S.store.ships.get(ev.ship.id);
        maybeNotifyAttention(previous ? previous.attention : null, ev.ship);
        S.store.ships.set(ev.ship.id, ev.ship);
        break;
      }
      case 'ship-departed':
        S.store.ships.delete(ev.shipId);
        S.notificationByShip.delete(ev.shipId);
        break;
      case 'feed':
        S.store.feed.push(ev.entry);
        if (S.store.feed.length > C.FEED_CAP) S.store.feed = S.store.feed.slice(-C.FEED_CAP);
        if (ev.entry.kind === 'warning' && !S.store.warnings.includes(ev.entry.text)) S.store.warnings.push(ev.entry.text);
        break;
      case 'build': {
        const p = S.store.projects.get(ev.project);
        if (p) p.totalBuilds = oneMore(p.totalBuilds);
        // The open planet's count keeps pace with main's, which is one count per key: two folders that
        // share a key share it, whichever of them the build flies to (AUR.planetOfBuild).
        const pd = A.activePlanetData();
        if (pd && ev.project === S.current.projectId && AUR.planetOfBuild([pd], ev)) pd.builds = oneMore(pd.builds);
        if (ev.isNew) A.refreshPlanetSystem(ev.project);
        // A ship-updated can precede the build it reports (and Codex patches
        // send none), so the stored count follows build events too.
        const ship = S.store.ships.get(ev.shipId);
        if (ship) S.store.ships.set(ship.id, { ...ship, builds: oneMore(ship.builds) });
        // Same binning as src/main/shared/build-histogram.js: half hours of the snapshot's day.
        const h = S.store.buildHistogram;
        if (h && Number.isFinite(ev.ts) && ev.ts >= h.day && ev.ts < h.day + 86400000) {
          h.bins[Math.min(47, Math.floor((ev.ts - h.day) / 1800000))] += 1;
        }
        break;
      }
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

  function maybeNotifyAttention(previousAttention, ship) {
    const entered = ship && AUR.needsYou(ship.attention);
    if (S.playback.mode !== 'live' || previousAttention != null || !entered ||
        typeof window.Notification !== 'function' || window.Notification.permission !== 'granted') return;

    const now = Date.now();
    const lastForShip = S.notificationByShip.get(ship.id) ?? -Infinity;
    if (now - lastForShip < C.NOTIFICATION_SHIP_THROTTLE_MS ||
        now - S.lastNotificationAt < C.NOTIFICATION_GLOBAL_THROTTLE_MS) return;

    const meta = AUR.attentionMeta(ship.attention);
    if (!meta) return;
    try {
      const notification = new window.Notification(ship.name + ' needs you', {
        body: meta.label + ' · ' + A.projectName(ship.project),
      });
      // A click asks for the window and for that agent's terminal (app/chrome-hud.js).
      const shown = { id: ship.id, name: ship.name };
      AUR.listen(notification, 'click', () => A.answerNeedsYouNotification(shown));
      S.notificationShown.delete(ship.id);
      S.notificationShown.set(ship.id, notification);
      if (S.notificationShown.size > C.NOTIFICATIONS_KEPT) S.notificationShown.delete(S.notificationShown.keys().next().value);
      S.notificationByShip.set(ship.id, now);
      S.lastNotificationAt = now;
    } catch (e) { /* notifications are best-effort */ }
  }
})();
