// @ts-check
'use strict';

// When the app watched, as the day files keep it: the spans read back, and this run's span, cut at
// each UTC midnight. A day file written for its crumbs holds this run's span as far as it went; the
// span is written whole when the run stops, and where it began is kept in the lock (trail/lock.js),
// so the next run ends the span of a run that was killed where that run last saved. Saves come every
// 30 s, so a longer silence is the computer asleep: the span ends at the save before it, is written,
// and a new one starts.

const { DAY_MS, dayOf, dayStart } = require('./crumbs');

/** @import { Span } from './format' */

const SLEEP_GAP_MS = 2 * 60 * 1000;

/**
 * The span from `start` to `end`, cut at each UTC midnight.
 * @param {number} start
 * @param {number} end
 * @returns {[string, Span][]}
 */
function parts(start, end) {
  /** @type {[string, Span][]} */
  const out = [];
  for (let from = dayStart(dayOf(start)); from <= end; from += DAY_MS) {
    out.push([dayOf(from), [Math.max(start, from), Math.min(end, from + DAY_MS - 1)]]);
  }
  return out;
}

function createWatched() {
  /** @type {Map<string, Span[]>} the spans no longer open, by day, by start */
  const closed = new Map();
  /** @type {Map<string, number[]>} for each day's spans in order, the latest end up to that one */
  const reach = new Map();
  /** @type {Map<string, number>} where this run's span ended when its day was last written */
  const written = new Map();
  /** @type {{ start: number, last: number } | null} */
  let open = null;
  /** @type {Map<string, number>} for a day entered at its midnight, where the spans that follow on end */
  const onward = new Map();

  /**
   * Spans of one start are one: a run's span read back as far as it was written, and as far as it went.
   * @param {string} day @param {Span[]} spans
   */
  function add(day, spans) {
    /** @type {Map<number, number>} */
    const ends = new Map();
    for (const [from, to] of [...(closed.get(day) || []), ...spans]) ends.set(from, Math.max(ends.get(from) ?? to, to));
    closed.set(day, [...ends].sort((a, b) => a[0] - b[0]));
    reach.delete(day);
    onward.clear();
  }

  /**
   * Security: the latest end of the day's spans that start at or before `ts`, or -Infinity: one binary
   * search, so a day of many spans and many open waits loads in linear time.
   * @param {string} day @param {number} ts
   */
  function reachAt(day, ts) {
    const spans = closed.get(day) || [];
    if (!reach.has(day)) {
      let latest = -Infinity;
      reach.set(day, spans.map(([, to]) => (latest = Math.max(latest, to))));
    }
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (spans[mid][0] <= ts) low = mid + 1;
      else high = mid;
    }
    return low ? reach.get(day)[low - 1] : -Infinity;
  }

  return {
    add,
    /** @param {number} now */
    begin(now) {
      if (!open) open = { start: now, last: now };
    },
    /** Where this run's span began. */
    start: () => (open ? open.start : null),
    /**
     * A save at `now`: the days to write for their spans, those of a span that ended and, when the
     * run stops, those of its own.
     * @param {number} now
     * @param {boolean} final the run stops
     */
    tick(now, final) {
      const days = [];
      if (!open) open = { start: now, last: now };
      // A clock set back ends the span too, so no span ever ends before it starts.
      if (now - open.last > SLEEP_GAP_MS || now < open.last) {
        for (const [day, part] of parts(open.start, open.last)) {
          add(day, [part]);
          days.push(day);
        }
        open = { start: now, last: now };
      }
      open.last = now;
      if (final) for (const [day, [, end]] of parts(open.start, now)) if (end !== written.get(day)) days.push(day);
      return days;
    },
    /**
     * The span of a run that was killed, from `start` to where it last saved, from `from` on: the days it is on.
     * @param {number} start @param {number} last @param {number} from
     */
    close(start, last, from) {
      const days = [];
      if (Math.max(start, from) > last) return days;
      for (const [day, part] of parts(Math.max(start, from), last)) {
        add(day, [part]);
        days.push(day);
      }
      return days;
    },
    /**
     * A day's spans to write, and where this run's span ends in it.
     * @param {string} day
     * @returns {{ spans: Span[], end: number | undefined }}
     */
    of(day) {
      const own = open ? parts(open.start, open.last).find(([each]) => each === day) : undefined;
      return { spans: [...(closed.get(day) || []), ...(own ? [own[1]] : [])], end: own ? own[1][1] : undefined };
    },
    /** @param {string} day @param {number | undefined} end */
    wrote(day, end) {
      if (end !== undefined) written.set(day, end);
    },
    /**
     * Where a wait a run left open ended at the latest: the end of the span that watched it begin,
     * followed across midnight while that run went on.
     * Security: each day is followed across its midnight once, however many waits ask (`onward`), so
     * a long chain of whole-day spans under many open waits cannot stall the load.
     * @param {number} ts
     */
    closeAt(ts) {
      let day = dayOf(ts);
      let end = Math.max(ts, reachAt(day, ts));
      const walked = [];
      while (end === dayStart(day) + DAY_MS - 1) {
        day = dayOf(end + 1);
        const known = onward.get(day);
        if (known !== undefined) {
          end = known;
          break;
        }
        // A day's spans start no earlier than its midnight, and the first is sorted first.
        const next = (closed.get(day) || [])[0];
        if (!next || next[0] !== end + 1) break;
        walked.push(day);
        end = next[1];
      }
      for (const each of walked) onward.set(each, end);
      return end;
    },
  };
}

module.exports = { createWatched };
