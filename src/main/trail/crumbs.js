// @ts-check
'use strict';

// Security: the one gate for what the log keeps in its store: every crumb and session header passes
// it before the store takes it, the recorder's and a day file's alike, so the log never keeps what
// its reader would refuse. Times come from transcripts and file times: rounded, and kept only as
// safe integers within the bounds the caller gives.

const { hasControlChars, validProjectId } = require('../shared/ids');
const { boundedInteger, plainLine, wholeCount } = require('../shared/values');
const { TITLE_CHARS } = require('../transcripts/claude');
const { plainObject } = require('../transcripts/fields');
const { modelName } = require('../transcripts/model');

/**
 * @import { ShipKind } from '../../types/contract'
 * @import { Crumb, TrailSession } from '../../types/trail'
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const STATUSES = new Set(['Building', 'Exploring', 'Gathering Resources', 'Scanning', 'Delegating', 'Planning', 'Working']);
const REASONS = new Set(['question', 'permission', 'stalled']);
const OUTCOMES = new Set(['done', 'aborted', 'quiet']);
const DRONE_STATES = new Set(['launched', 'returned', 'timed-out']);
// A longer path is not recorded: it bounds what one build crumb holds, so one session's edits cannot
// push a day file past its size cap.
const FILE_LIMIT = 512;
const NAME_LIMIT = 64;
const KEY_LIMIT = 256;

/** @param {unknown} value @param {number} from @param {number} to @returns {number | null} */
const time = (value, from, to) => (typeof value === 'number' ? boundedInteger(Math.round(value), null, from, to) : null);

/** @param {number} ts @returns {string | null} its UTC day, YYYY-MM-DD; null past the year 9999 */
function dayOf(ts) {
  if (!Number.isSafeInteger(ts) || Math.abs(ts) > 8.64e15) return null;
  const day = new Date(ts).toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** @param {string} day @returns {number} its first millisecond, or NaN */
function dayStart(day) {
  const ts = Date.parse(`${day}T00:00:00.000Z`);
  return dayOf(ts) === day ? ts : NaN;
}

/** @param {unknown} value @param {number} max @returns {value is string} */
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !hasControlChars(value);

/**
 * A planet key the gate keeps, or none: a folder's name folded to lower case can be longer than the
 * name, so an edit there is one off the map, not one the log drops.
 * @param {unknown} key
 * @returns {string | null}
 */
const keptKey = (key) => (text(key, KEY_LIMIT) ? key : null);

// A session header's fields, as the store's `describe` and `readHeader` take them.
/** @param {unknown} value @returns {ShipKind | null} */
const kindOf = (value) => (value === 'main' || value === 'drone' ? value : null);
/** @param {unknown} value @returns {string | null} a Codex subagent's parent session */
const parentOf = (value) => (typeof value === 'string' && validProjectId(value) ? value : null);
/** @param {unknown} value @returns {string} '' for none */
const aliasOf = (value) => (text(value, NAME_LIMIT) ? value : '');
/**
 * Security: a session's title is words the person typed. It is kept only as the adapter makes it
 * (transcripts/claude.js claudeTitle): one plain line of at most TITLE_CHARS characters.
 * @param {unknown} value
 * @returns {string | null}
 */
const titleOf = (value) => (typeof value === 'string' && value.length <= 2 * TITLE_CHARS && value !== '' &&
  plainLine(value, TITLE_CHARS) === value ? value : null);

/**
 * Security: a file as the build event names it, relative to its project. A root, a drive or a `..`
 * name would make it a path outside the project, so no file is kept as a full path. What the
 * project id beside it spells: src/types/trail.d.ts.
 * @param {unknown} value
 * @returns {value is string}
 */
const projectFile = (value) => text(value, FILE_LIMIT) && !/^[\\/]|^[A-Za-z]:/.test(value) &&
  !value.split(/[\\/]/).includes('..');

/**
 * A crumb as the log keeps it, or null: `ts` within [from, to], an `until` within [ts, latest].
 * @param {unknown} value
 * @param {number} from
 * @param {number} to
 * @param {number} latest
 * @returns {Crumb | null}
 */
function readCrumb(value, from, to, latest) {
  if (!plainObject(value)) return null;
  const ts = time(value.ts, from, to);
  if (ts === null) return null;
  const until = time(value.until, ts, latest);
  switch (value.kind) {
    case 'enter':
      return typeof value.resumed === 'boolean' ? { ts, kind: 'enter', resumed: value.resumed } : null;
    case 'build': {
      const { file, bucket, key, isNew } = value;
      const count = wholeCount(value.count);
      if (!(file === null || projectFile(file)) || !text(bucket, KEY_LIMIT) || !(key === null || text(key, KEY_LIMIT)) ||
        typeof isNew !== 'boolean' || count < 1 || until === null) return null;
      return { ts, kind: 'build', file, bucket, key, isNew, count, until };
    }
    case 'work': {
      if (until === null || !plainObject(value.counts)) return null;
      /** @type {Record<string, number>} */
      const counts = {};
      for (const status of STATUSES) {
        const count = Object.hasOwn(value.counts, status) ? wholeCount(value.counts[status]) : 0;
        if (count > 0) counts[status] = count;
      }
      return Object.keys(counts).length ? { ts, kind: 'work', until, counts } : null;
    }
    case 'drone':
      return DRONE_STATES.has(value.state) && text(value.name, NAME_LIMIT)
        ? { ts, kind: 'drone', state: value.state, name: value.name } : null;
    case 'wait':
      return REASONS.has(value.reason) && (value.until === null || until !== null)
        ? { ts, kind: 'wait', reason: value.reason, until: value.until === null ? null : until } : null;
    case 'end':
      return OUTCOMES.has(value.outcome) ? { ts, kind: 'end', outcome: value.outcome } : null;
    default:
      return null;
  }
}

/**
 * A session's header as the log keeps it, with no crumbs, or null.
 * @param {unknown} value
 * @returns {TrailSession | null}
 */
function readHeader(value) {
  if (!plainObject(value)) return null;
  const { provider, project, session } = value;
  const kind = kindOf(value.kind);
  const parent = parentOf(value.parent);
  if ((provider !== 'claude' && provider !== 'codex') || !validProjectId(project) || !validProjectId(session) ||
    !kind || (value.parent !== null && !parent)) return null;
  const title = titleOf(value.title);
  return {
    provider, project, session, kind, parent,
    model: modelName(value.model),
    alias: aliasOf(value.alias),
    // None is no field, so a log that records no words writes its day files as before.
    ...(title ? { title } : {}),
    dropped: wholeCount(value.dropped),
    crumbs: [],
  };
}

module.exports = { DAY_MS, keptKey, time, dayOf, dayStart, kindOf, parentOf, aliasOf, titleOf, readCrumb, readHeader };
