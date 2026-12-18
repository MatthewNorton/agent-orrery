// @ts-check
'use strict';

// The live Tracker's event batches as crumbs (trail/store.js). It reads only the events and the
// ship records the Tracker keeps. A crumb goes to the trail of the project its event names (a
// build's or a tool call's project, the ship's as an update shows it; a departure, the visit's),
// so a ship that moves ends its visit in the old project's trail and enters the new project's at
// the first event that names it, however many moves one batch holds. A ship's session, kind and
// parent come from its record, and its session's title too: the store keeps that only while the
// log records words (trail/settings.js). A ship's `detail` is never read.

const { keptKey } = require('./crumbs');

/**
 * @import { Attention, Ship } from '../../types/contract'
 * @import { LiveEvent, LiveShip } from '../../types/live-model'
 * @import { TrailSession } from '../../types/trail'
 * @import { SessionRef, TrailStore } from './store'
 * @typedef {{ record: LiveShip, parent: LiveShip | null, attention: Attention | null, outcome: string | null,
 *   project: string, since: number, trail: TrailSession | null, ref: SessionRef | null }} Followed
 *   `project` and `since`: the project this visit is in and when it entered; no end of it is dated
 *   before. `trail`: that project's trail as last looked up, and `ref` what it was looked up by.
 */

/** @param {Attention | null} attention @returns {attention is 'question' | 'permission' | 'stalled'} */
const isWait = (attention) => attention !== null && attention !== 'done';

/**
 * @param {TrailStore} store
 * @param {(shipId: string) => LiveShip | undefined} shipRecord
 * @param {(projectId: string) => boolean} keepsNoFiles a project under the home-folder rule (src/types/trail.d.ts)
 */
function createTrailRecorder(store, shipRecord, keepsNoFiles) {
  /** @type {Map<string, Followed>} by ship id */
  const followed = new Map();

  /**
   * The trail of the visit's project for the ship's own session; a Claude Task drone's is its
   * parent's. It is looked up again only when what it was found by changes, or when it has no
   * crumb: such a trail may have left the store (dropped, forgotten) or not joined it yet.
   * @param {Followed} entry
   * @returns {TrailSession | null}
   */
  function resolve(entry) {
    const owner = entry.record.session ? entry.record : entry.parent;
    if (!owner || !owner.session) return null;
    const { trail, ref } = entry;
    if (trail && trail.crumbs.length && ref && ref.project === entry.project && ref.session === owner.session &&
      ref.kind === owner.kind && ref.parent === owner.parentSession) return trail;
    entry.ref = { provider: owner.provider, project: entry.project, session: owner.session, kind: owner.kind, parent: owner.parentSession };
    entry.trail = store.session(entry.ref);
    if (entry.trail) store.describe(entry.trail, { kind: owner.kind, parent: owner.parentSession });
    return entry.trail;
  }

  /**
   * The ship comes into view in the trail: named, entered, then titled, as a title is kept only on
   * a trail that has a crumb.
   * @param {TrailSession} trail @param {{ model: string | null, name: string }} ship @param {number} at
   * @param {LiveShip} record
   */
  function arrive(trail, ship, at, record) {
    store.describe(trail, { model: ship.model, alias: ship.name });
    store.enter(trail, at);
    store.describe(trail, { title: record.title });
  }

  /**
   * The trail of the project an event names. A ship (not a Claude Task drone) whose event names
   * another project ends its visit in the old project's trail, open wait and all, and enters the
   * new one; a wait goes on there only through the update that shows it.
   * @param {Followed} entry @param {string} project @param {number} at the event's time
   * @param {{ model: string | null, name: string }} ship
   */
  function trailIn(entry, project, at, ship) {
    if (entry.parent || project === entry.project) return resolve(entry);
    const when = Math.max(at, entry.since);
    const left = resolve(entry);
    // One forgotten meanwhile is not made again.
    if (left && left.crumbs.length) {
      if (isWait(entry.attention)) store.closeWait(left, when);
      store.end(left, when, 'quiet');
    }
    Object.assign(entry, { project, since: when, attention: null });
    const trail = resolve(entry);
    if (trail) arrive(trail, ship, when, entry.record);
    return trail;
  }

  /**
   * @param {Ship} ship
   * @param {number | undefined} firstWork its earliest build or tool call in the same batch
   */
  function spawned(ship, firstWork) {
    const record = shipRecord(ship.id);
    if (!record) return;
    let parent = null;
    if (!record.session) {
      for (const entry of followed.values()) {
        if (entry.record.provider === record.provider && entry.record.session === record.parentSession) {
          parent = entry.record;
          break;
        }
      }
      if (!parent) return;
    }
    // A transcript read from its start enters when the app saw it, not at the records it copied; a
    // ship made at a rollout's change time enters no later than the records the batch applied.
    const since = record.seenAt ?? Math.min(ship.lastEvent, firstWork ?? Infinity);
    /** @type {Followed} */
    const entry = {
      record, parent, attention: ship.attention, outcome: ship.turnOutcome || null, project: ship.project, since, trail: null, ref: null,
    };
    const trail = resolve(entry);
    if (!trail) return;
    followed.set(ship.id, entry);
    if (parent) store.drone(trail, ship.lastEvent, 'launched', ship.name);
    else arrive(trail, ship, since, record);
  }

  /** @param {Ship} ship @param {boolean} catchup */
  function updated(ship, catchup) {
    const entry = followed.get(ship.id);
    if (!entry || entry.parent) return;
    const trail = trailIn(entry, ship.project, ship.lastEvent, ship);
    if (!trail) return;
    store.describe(trail, { model: ship.model, title: entry.record.title });
    const outcome = ship.turnOutcome || null;
    if (catchup) {
      // A rollout read from its start replays turns that ended before the app saw it: a stopped
      // turn leaves no end. A finished one ends once, through the attention the app gives it after,
      // dated no earlier than the visit's enter.
      entry.outcome = outcome;
      return;
    }
    const at = Math.max(ship.lastEvent, entry.since);
    if (ship.attention !== entry.attention) {
      if (isWait(ship.attention)) {
        store.openWait(trail, Math.max(ship.attentionSince ?? ship.lastEvent, entry.since), ship.attention);
      } else {
        if (isWait(entry.attention)) store.closeWait(trail, ship.lastEvent);
        if (ship.attention === 'done') store.end(trail, at, 'done');
      }
      entry.attention = ship.attention;
    }
    if (outcome === 'aborted' && entry.outcome !== 'aborted') store.end(trail, at, 'aborted');
    entry.outcome = outcome;
  }

  /** @param {string} shipId @param {number} ts */
  function departed(shipId, ts) {
    const entry = followed.get(shipId);
    if (!entry) return;
    followed.delete(shipId);
    const trail = resolve(entry);
    // One forgotten or emptied meanwhile is not made again.
    if (!trail || !trail.crumbs.length) return;
    if (entry.parent) {
      store.drone(trail, ts, entry.record.returned ? 'returned' : 'timed-out', entry.record.name);
      return;
    }
    store.describe(trail, { title: entry.record.title });
    if (isWait(entry.attention)) {
      // It waited until the app stopped watching it.
      store.closeWait(trail, ts);
      store.end(trail, Math.max(ts, entry.since), 'quiet');
    } else {
      store.end(trail, Math.max(entry.record.lastEvent, entry.since), 'quiet');
    }
  }

  /**
   * @param {LiveEvent[]} batch
   * @param {(error: unknown) => void} [failed] hears an event that threw: that event is skipped and
   *   the rest go on. With none, the error is thrown.
   */
  function observe(batch, failed = (error) => { throw error; }) {
    /** @type {Map<string, number>} */
    const firstWork = new Map();
    for (const event of batch) {
      if ((event.type === 'build' || event.type === 'activity') && !(firstWork.get(event.shipId) <= event.ts)) {
        firstWork.set(event.shipId, event.ts);
      }
    }
    for (const event of batch) {
      try {
        take(event, firstWork);
      } catch (error) {
        failed(error);
      }
    }
  }

  /** @param {LiveEvent} event @param {Map<string, number>} firstWork */
  function take(event, firstWork) {
    if (event.type === 'ship-spawned') spawned(event.ship, firstWork.get(event.ship.id));
    else if (event.type === 'ship-updated') updated(event.ship, event.catchup === true);
    else if (event.type === 'ship-departed') departed(event.shipId, event.ts);
    else if (event.type === 'build' || event.type === 'activity') {
      const entry = followed.get(event.shipId);
      const trail = entry ? trailIn(entry, event.project, event.ts, entry.record) : null;
      if (!trail) return;
      if (event.type === 'activity') {
        store.work(trail, event.ts, event.status);
      } else if (keepsNoFiles(event.project)) {
        // Security: the home-folder rule (src/types/trail.d.ts): nothing of where the edit is.
        store.build(trail, { ts: event.ts, file: null, bucket: '.', key: null, isNew: event.isNew });
      } else {
        // An edit with no planet to point at formed none the log can name (as trail/reread.js reads one).
        const key = keptKey(event.key);
        store.build(trail, { ts: event.ts, file: event.file, bucket: event.bucket, key, isNew: key !== null && event.isNew });
      }
    }
  }

  /** Titles the trails of the ships in view, when the log starts recording words. */
  function retitle() {
    for (const entry of followed.values()) {
      const trail = entry.parent ? null : resolve(entry);
      if (trail) store.describe(trail, { title: entry.record.title });
    }
  }

  return { observe, retitle };
}

module.exports = { createTrailRecorder };
