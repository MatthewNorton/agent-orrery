// @ts-check
'use strict';

// The ship's log in memory: each Claude Code and Codex session's crumbs in time order
// (src/types/trail.d.ts). Every crumb passes trail/crumbs.js first. The limits are applied by
// `retain`, which the log runs on the Tracker's 30-second tick, never by comparing a crumb to
// the clock.

const { modelName } = require('../transcripts/model');
const { ACTIVE_WINDOW_MS, MIN_TIMESTAMP_MS, MAX_CLOCK_SKEW_MS } = require('../shared/values');
const { DAY_MS, time, dayOf, dayStart, kindOf, parentOf, aliasOf, titleOf, readCrumb, readHeader } = require('./crumbs');

/**
 * @import { ShipKind, ShipStatus } from '../../types/contract'
 * @import { Crumb, DroneCrumb, TrailEndOutcome, TrailSession, TrailWaitReason } from '../../types/trail'
 * @typedef {{ provider: string, project: string, session: string, kind: ShipKind, parent: string | null }} SessionRef
 */

// The newest 180 days that have crumbs and at most 40,000 crumbs; past either, the oldest day goes
// whole, but the newest day only loses its oldest crumbs, down to `slack` under the total. A
// session past 2,000 crumbs drops its oldest, down to `slack` under its cap.
const LIMITS = Object.freeze({ days: 180, total: 40_000, perSession: 2000, slack: 100 });

/** The key the log keeps a session by. @param {{ provider: string, project: string, session: string }} ref */
const keyOf = (ref) => JSON.stringify([ref.provider, ref.project, ref.session]);

/**
 * Whether the ship warped out since it last came into view: the newest enter or quiet end is the end.
 * @param {TrailSession} session
 */
function leftSince(session) {
  for (let i = session.crumbs.length - 1; i >= 0; i--) {
    const crumb = session.crumbs[i];
    if (crumb.kind === 'enter') return false;
    if (crumb.kind === 'end' && crumb.outcome === 'quiet') return true;
  }
  return false;
}

/**
 * The newest time a session's crumbs reach: a merged build can end after the work after it.
 * @param {TrailSession} session
 */
function lastSeen(session) {
  let seen = -Infinity;
  for (let i = session.crumbs.length - 1; i >= 0; i--) {
    const crumb = session.crumbs[i];
    seen = Math.max(seen, crumb.ts, 'until' in crumb && crumb.until !== null ? crumb.until : crumb.ts);
    if (crumb.kind !== 'work') break;
  }
  return seen;
}

/**
 * How many of the crumbs, in time order, are older than `ts`.
 * @param {Crumb[]} crumbs
 * @param {number} ts
 */
function countBefore(crumbs, ts) {
  let lo = 0;
  let hi = crumbs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (crumbs[mid].ts < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * @param {{ limits?: Partial<typeof LIMITS>, onChange?: (ts: number, session: TrailSession) => void, now?: () => number,
 *   keepsTitles?: () => boolean }} [options]
 *   `onChange` hears the time of every crumb added, changed or dropped, and its session;
 *   `keepsTitles`: whether the log records words (trail/settings.js level 2), so keeps a session's title.
 */
function createTrailStore({ limits = {}, onChange = () => {}, now = Date.now, keepsTitles = () => false } = {}) {
  const max = { ...LIMITS, ...limits };
  /** @type {Map<string, TrailSession>} */
  const sessions = new Map();
  /** @type {Map<string, number>} crumbs per UTC day */
  const perDay = new Map();
  let total = 0;
  /** @type {number | null} the oldest day's first millisecond; null once a day comes or goes */
  let oldest = null;

  // A crumb older than the oldest day kept, once the log holds its days, would go at once.
  function bounds() {
    const latest = now() + MAX_CLOCK_SKEW_MS;
    if (perDay.size < max.days) return { from: MIN_TIMESTAMP_MS, latest };
    if (oldest === null) {
      let first = '';
      for (const day of perDay.keys()) if (!first || day < first) first = day;
      oldest = dayStart(first);
    }
    return { from: oldest, latest };
  }

  /** @param {unknown} candidate */
  function check(candidate) {
    const { from, latest } = bounds();
    return readCrumb(candidate, from, latest, latest);
  }

  /** @param {Crumb} crumb @param {number} by */
  function count(crumb, by) {
    const day = dayOf(crumb.ts);
    if (!day) return;
    const before = perDay.get(day) || 0;
    const left = before + by;
    if (left > 0) perDay.set(day, left);
    else perDay.delete(day);
    if (!before || left <= 0) oldest = null;
    total += by;
  }

  /**
   * The session's trail, or null for one the log does not keep. A new one joins with its first crumb.
   * @param {SessionRef} ref
   * @returns {TrailSession | null}
   */
  function session(ref) {
    const header = readHeader(ref);
    // A title comes in through describe and restore alone, which ask whether the log keeps one.
    if (header) delete header.title;
    return header && (sessions.get(keyOf(header)) || header);
  }

  /**
   * A title is kept only while the log records words, and only on a session the log holds, so
   * `clearTitles` reaches every one.
   * @param {TrailSession} target
   * @param {{ model?: unknown, alias?: unknown, kind?: unknown, parent?: unknown, title?: unknown }} header
   */
  function describe(target, { model, alias, kind, parent, title }) {
    let changed = false;
    const name = modelName(model);
    if (name && name !== target.model) { target.model = name; changed = true; }
    const label = aliasOf(alias);
    if (label && label !== target.alias) { target.alias = label; changed = true; }
    const shipKind = kindOf(kind);
    if (shipKind && shipKind !== target.kind) { target.kind = shipKind; changed = true; }
    const parentSession = parentOf(parent);
    if (parentSession && parentSession !== target.parent) { target.parent = parentSession; changed = true; }
    // The title held has been through the gate already.
    const named = title !== target.title && target.crumbs.length && keepsTitles() ? titleOf(title) : null;
    if (named) { target.title = named; changed = true; }
    if (named) titleChanged(target);
    else if (changed && target.crumbs.length) onChange(target.crumbs[target.crumbs.length - 1].ts, target);
  }

  /** A title is in the file of every day its session has a crumb on: each of those days changed. @param {TrailSession} target */
  function titleChanged(target) {
    for (const ts of new Map(target.crumbs.map((crumb) => [Math.floor(crumb.ts / DAY_MS), crumb.ts])).values()) onChange(ts, target);
  }

  /** @param {TrailSession} target @param {Crumb} crumb */
  function insert(target, crumb) {
    if (target.crumbs.length === 0) sessions.set(keyOf(target), target);
    let at = target.crumbs.length;
    while (at > 0 && target.crumbs[at - 1].ts > crumb.ts) at--;
    target.crumbs.splice(at, 0, crumb);
    count(crumb, 1);
    onChange(crumb.ts, target);
  }

  /** @param {TrailSession} target @param {number} at @param {number} n @param {boolean} capped */
  function drop(target, at, n, capped) {
    for (const crumb of target.crumbs.splice(at, n)) {
      count(crumb, -1);
      onChange(crumb.ts, target);
    }
    if (capped) target.dropped += n;
    if (target.crumbs.length === 0) sessions.delete(keyOf(target));
  }

  /**
   * The ship came into view. One seen again within the live window (5 minutes) of its last crumb,
   * and not after it warped out, never left (the app restarted): no crumb. The window is the one
   * after which an idle ship warps out, so the two rules move together.
   * @param {TrailSession} target
   * @param {number} at
   */
  function enter(target, at) {
    const crumb = check({ ts: at, kind: 'enter', resumed: target.crumbs.length > 0 || target.dropped > 0 });
    if (!crumb) return;
    if (target.crumbs.length && !leftSince(target) && crumb.ts - lastSeen(target) < ACTIVE_WINDOW_MS) return;
    insert(target, crumb);
  }

  /**
   * An edit merges into the newest crumb other than work when that has the same file and bucket.
   * @param {TrailSession} target
   * @param {{ ts: number, file: string | null, bucket: string, key: string | null, isNew: boolean }} edit
   */
  function build(target, { ts, file, bucket, key, isNew }) {
    const crumb = check({ ts, kind: 'build', file, bucket, key, isNew, count: 1, until: ts });
    if (!crumb || crumb.kind !== 'build') return;
    for (let i = target.crumbs.length - 1; i >= 0; i--) {
      const merged = target.crumbs[i];
      if (merged.kind === 'work') continue;
      if (merged.kind === 'build' && merged.file === crumb.file && merged.bucket === crumb.bucket && crumb.ts >= merged.ts) {
        merged.count++;
        merged.until = Math.max(merged.until, crumb.ts);
        merged.isNew = merged.isNew || crumb.isNew;
        onChange(merged.ts, target);
        return;
      }
      break;
    }
    insert(target, crumb);
  }

  /**
   * A tool call that is not an edit counts in the newest crumb when that is work.
   * @param {TrailSession} target
   * @param {number} ts
   * @param {ShipStatus} status
   */
  function work(target, ts, status) {
    const crumb = check({ ts, kind: 'work', until: ts, counts: { [status]: 1 } });
    if (!crumb || crumb.kind !== 'work') return;
    const last = target.crumbs[target.crumbs.length - 1];
    if (last && last.kind === 'work' && crumb.ts >= last.ts) {
      last.counts[status] = (last.counts[status] || 0) + 1;
      last.until = Math.max(last.until, crumb.ts);
      onChange(last.ts, target);
      return;
    }
    insert(target, crumb);
  }

  /** @param {TrailSession} target @param {number} ts @param {DroneCrumb['state']} state @param {string} name */
  function drone(target, ts, state, name) {
    const crumb = check({ ts, kind: 'drone', state, name });
    if (crumb) insert(target, crumb);
  }

  /**
   * A new wait ends the open one where it begins.
   * @param {TrailSession} target
   * @param {number} ts
   * @param {TrailWaitReason} reason
   */
  function openWait(target, ts, reason) {
    const crumb = check({ ts, kind: 'wait', reason, until: null });
    if (!crumb) return;
    closeWait(target, crumb.ts);
    insert(target, crumb);
  }

  /**
   * Ends the newest wait if it is open, no earlier than it began.
   * @param {TrailSession} target
   * @param {number} until
   */
  function closeWait(target, until) {
    for (let i = target.crumbs.length - 1; i >= 0; i--) {
      const crumb = target.crumbs[i];
      if (crumb.kind !== 'wait') continue;
      if (crumb.until !== null) return;
      crumb.until = Math.max(crumb.ts, time(until, MIN_TIMESTAMP_MS, bounds().latest) ?? crumb.ts);
      onChange(crumb.ts, target);
      return;
    }
  }

  /** @param {TrailSession} target @param {number} ts @param {TrailEndOutcome} outcome */
  function end(target, ts, outcome) {
    const crumb = check({ ts, kind: 'end', outcome });
    if (crumb) insert(target, crumb);
  }

  /**
   * Puts back a session read from a day file. Not a change, but for a title it sets, which changes
   * the days read before; no limit applies until the next `retain`. The header of whichever has the
   * newer crumb wins; a title, while the log keeps them, also fills a session that has none.
   * @param {TrailSession} saved its crumbs already through the day file's reader
   * @returns {boolean} whether the file must be written again: for a session with a crumb left in it, its title, or its lack of one, is not what the log keeps for the session now (none at all, while it keeps none); for one with none left, it holds a title while the log keeps none
   */
  function restore(saved) {
    const unkept = Boolean(saved.title) && !keepsTitles();
    const target = session(saved);
    if (!target || !saved.crumbs.length) return unkept;
    const newest = saved.crumbs.reduce((max, crumb) => Math.max(max, crumb.ts), -Infinity);
    const wins = !target.crumbs.length || newest >= target.crumbs[target.crumbs.length - 1].ts;
    if (wins) {
      Object.assign(target, { kind: saved.kind, parent: saved.parent ?? target.parent, model: saved.model ?? target.model });
      target.alias = saved.alias || target.alias;
    }
    const titled = saved.title && !unkept && (wins || !target.title) && saved.title !== target.title;
    if (titled) titleChanged(Object.assign(target, { title: saved.title })); // the days read before hold another title, or none
    target.dropped = Math.max(target.dropped, saved.dropped);
    if (target.crumbs.length === 0) sessions.set(keyOf(target), target);
    // One stable sort, not an insert each: a day file need not list its crumbs in order. A crumb
    // read back goes after one of the same time already held, as insert puts it.
    for (const crumb of saved.crumbs) {
      target.crumbs.push(crumb);
      count(crumb, 1);
    }
    target.crumbs.sort((a, b) => a.ts - b.ts);
    return (saved.title || undefined) !== (keepsTitles() ? target.title : undefined);
  }

  /** Drops every title, as the log records signals only again. @returns {TrailSession[]} the sessions that had one, each changed on every day it has a crumb */
  function clearTitles() {
    const cleared = [...sessions.values()].filter((target) => Object.hasOwn(target, 'title') && delete target.title);
    cleared.forEach(titleChanged);
    return cleared;
  }

  /** @param {string} projectId */
  function forgetProject(projectId) {
    for (const target of [...sessions.values()]) {
      if (target.project === projectId) drop(target, 0, target.crumbs.length, false);
    }
  }

  /**
   * Drops every crumb from `from` to before `to`, counted as the cap's: a day file over its size cap
   * loses its oldest.
   * @param {number} from
   * @param {number} to
   */
  function dropBetween(from, to) {
    for (const target of [...sessions.values()]) {
      let start = 0;
      while (start < target.crumbs.length && !(target.crumbs[start].ts >= from)) start++;
      let end = start;
      while (end < target.crumbs.length && target.crumbs[end].ts < to) end++;
      if (end > start) drop(target, start, end - start, true);
    }
  }

  /** @param {number} before drops every session's crumbs older than this @param {boolean} capped */
  function dropBefore(before, capped) {
    for (const target of [...sessions.values()]) {
      let n = 0;
      while (n < target.crumbs.length && target.crumbs[n].ts < before) n++;
      if (n) drop(target, 0, n, capped);
    }
  }

  /**
   * Drops the oldest `excess` crumbs of all sessions, counted as the cap's: every crumb before the
   * time the excess reaches, then as many of those at that time as are still over.
   * @param {number} excess at most the log's size
   */
  function dropOldest(excess) {
    const all = [...sessions.values()];
    /** @param {number} ts @returns {number} the crumbs older than ts */
    const olderThan = (ts) => all.reduce((sum, target) => sum + countBefore(target.crumbs, ts), 0);
    // The oldest time with `excess` crumbs at or before it: each session's crumbs are in time order.
    let lo = Infinity;
    let hi = -Infinity;
    for (const target of all) {
      lo = Math.min(lo, target.crumbs[0].ts);
      hi = Math.max(hi, target.crumbs[target.crumbs.length - 1].ts);
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (olderThan(mid + 1) >= excess) hi = mid;
      else lo = mid + 1;
    }
    let tied = excess - olderThan(lo);
    for (const target of all) {
      let n = countBefore(target.crumbs, lo);
      while (tied > 0 && n < target.crumbs.length && target.crumbs[n].ts === lo) { n++; tied--; }
      if (n) drop(target, 0, n, true);
    }
  }

  /** @returns {string | null} the newest day it dropped whole */
  function retain() {
    for (const target of [...sessions.values()]) {
      const over = target.crumbs.length - max.perSession;
      if (over > 0) drop(target, 0, over + max.slack, true);
    }
    const days = [...perDay.keys()].sort();
    let cut = 0;
    let kept = total;
    // The newest day never goes whole: past the total on its own, it loses its oldest crumbs.
    for (; cut < days.length - 1 && (days.length - cut > max.days || kept > max.total); cut++) kept -= perDay.get(days[cut]);
    if (cut) dropBefore(dayStart(days[cut]), false);
    if (total > max.total) dropOldest(total - Math.max(0, max.total - max.slack));
    return cut ? days[cut - 1] : null;
  }

  return {
    session, describe, enter, build, work, drone, openWait, closeWait, end, restore, clearTitles, forgetProject, dropBetween, retain,
    limits: Object.freeze(max),
    /** @returns {TrailSession[]} */
    list: () => [...sessions.values()],
    get size() { return total; },
  };
}

/** @typedef {ReturnType<typeof createTrailStore>} TrailStore */

module.exports = { createTrailStore, keyOf };
