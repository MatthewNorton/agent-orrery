// @ts-check
'use strict';

// A day file of the ship's log, <state folder>/trail/YYYY-MM-DD.json: what one UTC day holds of
// each session's trail, and the spans the app watched that day. Its format and version are read by
// trail/versioned.js; the rest through the log's own gate (trail/crumbs.js), so the log reads back
// whatever it wrote, and anything else is skipped.

const { plainObject } = require('../transcripts/fields');
const { DAY_MS, dayOf, dayStart, time, readCrumb, readHeader } = require('./crumbs');
const { MAX_FILE_BYTES, megabytes } = require('./versioned');

/**
 * @import { Crumb, TrailSession } from '../../types/trail'
 * @typedef {[number, number]} Span when the app watched: from, to
 * @typedef {{ state: 'ok', watched: Span[], sessions: TrailSession[], refused: boolean } | { state: 'unreadable' }} ReadDay
 *   `refused`: the file holds a title that was not kept
 */

const FORMAT = 'agent-orrery-trail';
const VERSION = 1;
// The newest spans of a day; a day the app watched in more pieces keeps these.
const MAX_SPANS = 10_000;

/**
 * A day file of this format and version, or an older one (trail/versioned.js).
 * @param {Record<string, unknown>} value
 * @param {string} day the day its name gives
 * @param {number} latest no time after this is read
 * @returns {ReadDay}
 */
function readDay(value, day, latest) {
  if (value.day !== day) return { state: 'unreadable' };
  const from = dayStart(day);
  const to = Math.min(from + DAY_MS - 1, latest);
  /** @type {Span[]} */
  const watched = [];
  for (const span of Array.isArray(value.watched) ? value.watched.slice(-MAX_SPANS) : []) {
    const start = Array.isArray(span) ? time(span[0], from, to) : null;
    const end = start === null ? null : time(span[1], start, to);
    if (end !== null && span.length === 2) watched.push([start, end]);
  }
  // Security: a session listed more than once is read as one: the store sorts a session's crumbs each time
  // it restores one, so a file repeating a session must not cost a sort per entry.
  /** @type {Map<string, TrailSession>} */
  const sessions = new Map();
  let refused = false;
  for (const item of Array.isArray(value.sessions) ? value.sessions : []) {
    if (!plainObject(item)) continue;
    const header = Array.isArray(item.crumbs) ? readHeader(item) : null;
    const key = header ? JSON.stringify([header.provider, header.project, header.session]) : '';
    const session = header ? sessions.get(key) || header : null;
    // Security: a title that is not the one kept for its session (the gate refused it, its entry
    // is not read, or the session is listed again) is words all the same.
    if (Object.hasOwn(item, 'title') && (!session || session.title !== item.title)) refused = true;
    if (!header || !session) continue;
    session.dropped = Math.max(session.dropped, header.dropped);
    for (const raw of item.crumbs) {
      const crumb = readCrumb(raw, from, to, latest);
      if (crumb) session.crumbs.push(crumb);
    }
    sessions.set(key, session);
  }
  return { state: 'ok', watched, sessions: [...sessions.values()], refused };
}

/**
 * @param {string} day
 * @param {Span[]} watched
 * @param {TrailSession[]} sessions each with only its crumbs of that day
 */
const dayText = (day, watched, sessions) =>
  JSON.stringify({ format: FORMAT, version: VERSION, day, watched: watched.slice(-MAX_SPANS), sessions });

/**
 * A day's text within MAX_FILE_BYTES: past it, the store drops the oldest tenth of the day's
 * crumbs until it fits.
 * @param {{ list: () => TrailSession[], dropBetween: (from: number, to: number) => void }} store
 * @param {string} day @param {Span[]} spans @param {TrailSession[]} sessions
 * @param {(message: string) => void} log
 */
function fitDay(store, day, spans, sessions, log) {
  let text = dayText(day, spans, sessions);
  while (Buffer.byteLength(text) > MAX_FILE_BYTES && sessions.length) {
    const times = sessions.flatMap((each) => each.crumbs.map((crumb) => crumb.ts)).sort((a, b) => a - b);
    store.dropBetween(dayStart(day), times[Math.floor(times.length / 10)] + 1);
    log(`a day past ${megabytes(MAX_FILE_BYTES)} dropped its oldest crumbs to fit`);
    sessions = sessionsByDay(store, new Set([day])).get(day) || [];
    text = dayText(day, spans, sessions);
  }
  return { text, empty: !sessions.length && !spans.length };
}

/**
 * Each day's crumbs, as sessions holding only that day's crumbs. Crumbs are in time order,
 * so each session is read from its end back to the oldest of the days.
 * @param {{ list: () => TrailSession[] }} store
 * @param {Set<string>} days
 */
function sessionsByDay(store, days) {
  /** @type {Map<string, TrailSession[]>} */
  const out = new Map(Array.from(days, (day) => [day, []]));
  const from = Math.min(...Array.from(days, dayStart));
  for (const { crumbs, ...header } of store.list()) {
    /** @type {Map<string, Crumb[]>} */
    const pieces = new Map();
    for (let i = crumbs.length - 1; i >= 0; i--) {
      const { ts } = crumbs[i];
      if (Number.isSafeInteger(ts) && ts < from) break;
      const day = dayOf(ts);
      if (!day || !out.has(day)) continue;
      if (!pieces.has(day)) pieces.set(day, []);
      pieces.get(day).push(crumbs[i]);
    }
    for (const [day, list] of pieces) out.get(day).push({ ...header, crumbs: list.reverse() });
  }
  return out;
}

module.exports = { FORMAT, VERSION, MAX_SPANS, readDay, dayText, fitDay, sessionsByDay };
