// @ts-check
'use strict';

// The ship's log as a person reads it: the one wording for the system view's SHIP'S LOG panel (a
// getSystem answer's `trail`, and the `trail` events that keep it current) and for the Markdown
// export. A session's crumbs become rows. A run of edits and other tool calls, up to the next
// arrival, wait, drone or end, is one row for its tool calls and one per planet it edited, with that
// planet's files; every other crumb is a row of its own. Times are this machine's local time.
// Security: only what the crumbs hold, and they passed the log's gate (trail/crumbs.js). No
// project or session id is worded (a Claude Code project id spells the project's path), and a ship,
// model, file or folder name leaves as one plain line with a cap (shared/text.js).

const crypto = require('node:crypto');
const { plainLine } = require('../shared/text');

/**
 * @import { PlanetKey, ShipStatus } from '../../types/contract'
 * @import { BuildCrumb, Crumb, TrailEnding, TrailLeftOff, TrailRowKind, TrailSession, TrailSessionView,
 *   TrailView, TrailWaitReason, WorkCrumb } from '../../types/trail'
 * @typedef {(session: TrailSession) => boolean} Running whether a ship in view flies the session now
 * @typedef {{ ts: number, kind: TrailRowKind, words: string, object: string, planet: string | null,
 *   key: PlanetKey | null, files: string[] }} Row a row with all of its files
 */

// What the panel gets: the newest 20 sessions, each one's newest 30 rows and a row's first 6 files.
// The rail shows two or three sessions at a time, 20 cover more than a busy day in one project, and
// 30 rows hold the last hour or so of a long session; so one answer stays near 100 KB however long
// the log is. The export words every session and row, with a row's first 50 files: the log's own
// limits (trail/store.js, 40,000 crumbs in all) bound it.
const PANEL = Object.freeze({ sessions: 20, rows: 30, files: 6 });
const EXPORT = Object.freeze({ sessions: Infinity, rows: Infinity, files: 50 });
const NAME_CHARS = 64;
const FILE_CHARS = 120;
const MIN = 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** @type {Record<ShipStatus, string>} a tool call that is not an edit, by its status */
const WORK = {
  Exploring: 'read files', 'Gathering Resources': 'ran commands', Scanning: 'searched the web',
  Delegating: 'delegated', Planning: 'planned', Working: 'used tools', Building: 'edited other files',
};
/** @type {Record<TrailWaitReason, [string, string]>} a wait over, and one still open */
const WAITS = {
  question: ['Waited on you: a question,', 'Waiting on you: a question'],
  permission: ['Waited on you: permission,', 'Waiting on you: permission'],
  stalled: ['Seemed stuck for', 'Seems stuck'],
};
/** @type {Record<TrailEnding, string>} */
const ENDINGS = {
  done: 'Finished', aborted: 'Stopped', quiet: 'Went quiet', running: 'Still running', waiting: 'Waiting on you',
  stuck: 'Maybe stuck', unknown: 'No end seen',
};

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
/** @param {number} ts @returns {string} the time of day, 14:02 */
const clock = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** @param {number} ts @returns {string} the day, Dec 16 */
const dayLabel = (ts) => { const d = new Date(ts); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
/** @param {number} ts @returns {string} the day, 2026-12-16 */
const isoDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const plural = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** @param {number} ms @returns {string} how long, as 4 min or 2 h 5 min */
function duration(ms) {
  const minutes = Math.floor(Math.max(0, ms) / MIN);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return hours % 24 ? `${Math.floor(hours / 24)} d ${hours % 24} h` : `${Math.floor(hours / 24)} d`;
}

/** @param {TrailSession} session @returns {string} the key the chrome keeps a session by: no id of it */
const keyOf = (session) => crypto.createHash('sha256')
  .update(JSON.stringify([session.provider, session.project, session.session])).digest('hex').slice(0, 16);
/** @param {string} name */
const fileName = (name) => plainLine(name, FILE_CHARS, true);

/** @param {Crumb} crumb @returns {number} the newest time a crumb reaches */
const reach = (crumb) => ('until' in crumb && crumb.until !== null ? Math.max(crumb.ts, crumb.until) : crumb.ts);

/**
 * The tool calls of a run as one row: the two commonest kinds by name, and how many in all.
 * @param {number} ts @param {Map<string, number>} counts
 * @returns {Row}
 */
function workRow(ts, counts) {
  const kinds = [...counts].sort((a, b) => b[1] - a[1]).map(([status]) => WORK[status] || WORK.Working);
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const named = kinds.length > 2 ? `${kinds[0]}, ${kinds[1]} and more` : kinds.join(' and ');
  return { ts, kind: 'work', words: named.charAt(0).toUpperCase() + named.slice(1), object: `×${total}`, planet: null, key: null, files: [] };
}

/**
 * One planet's edits in a run. Edits that keep no file (the home-folder rule) are counted, not named.
 * @param {{ ts: number, bucket: string, key: PlanetKey | null, files: string[], edits: number, isNew: boolean, named: boolean }} group
 * @returns {Row}
 */
function editRow({ ts, bucket, key, files, edits, isNew, named }) {
  if (!named) return { ts, kind: 'edit', words: 'Made edits', object: `×${edits}`, planet: null, key: null, files: [] };
  const what = files.length === 1 ? 'a file' : `${files.length} files`;
  const root = bucket === '(root)';
  const words = `${isNew ? 'Formed a planet: edited' : 'Edited'} ${what} ${root ? 'at' : 'in'}`;
  const planet = plainLine(bucket, NAME_CHARS);
  return { ts, kind: 'edit', words, object: root ? 'the top level' : planet, planet, key, files: files.map(fileName) };
}

/** @param {Exclude<Crumb, BuildCrumb | WorkCrumb>} crumb @returns {Row} */
function crumbRow(crumb) {
  const row = { ts: crumb.ts, words: '', object: '', planet: null, key: null, files: [] };
  switch (crumb.kind) {
    case 'enter':
      return { ...row, kind: 'enter', words: crumb.resumed ? 'Came back into view' : 'Came into view' };
    case 'drone': {
      const words = { launched: 'Launched drone', returned: 'Drone returned:', 'timed-out': 'Drone timed out:' }[crumb.state];
      return { ...row, kind: 'drone', words, object: plainLine(crumb.name, NAME_CHARS) };
    }
    case 'wait': {
      const [over, open] = WAITS[crumb.reason];
      return crumb.until === null
        ? { ...row, kind: 'wait', words: open }
        : { ...row, kind: 'wait', words: over, object: duration(crumb.until - crumb.ts) };
    }
    default:
      return { ...row, kind: 'end', words: { done: 'Finished its task', aborted: 'Stopped by you', quiet: 'Went quiet' }[crumb.outcome] };
  }
}

/**
 * A session's rows, oldest first.
 * @param {TrailSession} session
 * @returns {Row[]}
 */
function rowsOf(session) {
  /** @type {Row[]} */
  const rows = [];
  /** @type {{ ts: number, counts: Map<string, number> } | null} */
  let work = null;
  /** @type {Map<string, { ts: number, bucket: string, key: PlanetKey | null, files: string[], edits: number, isNew: boolean, named: boolean }>} */
  let edits = new Map();
  const closeRun = () => {
    const run = [...(work ? [workRow(work.ts, work.counts)] : []), ...[...edits.values()].map(editRow)];
    rows.push(...run.sort((a, b) => a.ts - b.ts));
    work = null;
    edits = new Map();
  };
  for (const crumb of session.crumbs) {
    if (crumb.kind === 'work') {
      work = work || { ts: crumb.ts, counts: new Map() };
      for (const [status, n] of Object.entries(crumb.counts)) work.counts.set(status, (work.counts.get(status) || 0) + n);
    } else if (crumb.kind === 'build') {
      const named = crumb.file !== null;
      const id = named ? `/${crumb.bucket}` : '';
      const group = edits.get(id) || { ts: crumb.ts, bucket: crumb.bucket, key: crumb.key, files: [], edits: 0, isNew: false, named };
      if (named && !group.files.includes(crumb.file)) group.files.push(crumb.file);
      group.edits += crumb.count;
      group.isNew = group.isNew || crumb.isNew;
      edits.set(id, group);
    } else {
      closeRun();
      rows.push(crumbRow(crumb));
    }
  }
  closeRun();
  return rows;
}

/**
 * How the session ended: the ends at its tail (drones aside), else whether a ship flies it now.
 * @param {TrailSession} session @param {boolean} running
 * @returns {TrailEnding}
 */
function endingOf(session, running) {
  const outcomes = new Set();
  /** @type {TrailWaitReason | null} */
  let waiting = null;
  for (let i = session.crumbs.length - 1; i >= 0; i--) {
    const crumb = session.crumbs[i];
    if (crumb.kind === 'drone') continue;
    if (crumb.kind === 'end') { outcomes.add(crumb.outcome); continue; }
    if (!outcomes.size && crumb.kind === 'wait' && crumb.until === null) waiting = crumb.reason;
    break;
  }
  for (const outcome of /** @type {const} */ (['done', 'aborted', 'quiet'])) if (outcomes.has(outcome)) return outcome;
  if (!running) return 'unknown';
  if (waiting === 'stalled') return 'stuck';
  return waiting ? 'waiting' : 'running';
}

/**
 * Where a session that did not finish left off: its last edit, or that it made none.
 * @param {TrailSession} session @param {number} to
 * @returns {TrailLeftOff}
 */
function leftOffOf(session, to) {
  for (let i = session.crumbs.length - 1; i >= 0; i--) {
    const crumb = session.crumbs[i];
    if (crumb.kind !== 'build') continue;
    return crumb.file === null
      ? { time: clock(crumb.until), words: 'Last edited a file', object: '' }
      : { time: clock(crumb.until), words: 'Last edited', object: fileName(crumb.file) };
  }
  return { time: clock(to), words: 'Made no edits; last seen', object: '' };
}

/** @param {TrailSession} session @returns {string} 10 edits · 3 planets · 1 drone */
function statsOf(session) {
  let edits = 0, drones = 0;
  const planets = new Set();
  for (const crumb of session.crumbs) {
    if (crumb.kind === 'build') {
      edits += crumb.count;
      if (crumb.key !== null) planets.add(crumb.key);
    } else if (crumb.kind === 'drone' && crumb.state === 'launched') drones++;
  }
  const parts = [edits ? plural(edits, 'edit') : 'No edits'];
  if (planets.size) parts.push(plural(planets.size, 'planet'));
  if (drones) parts.push(plural(drones, 'drone'));
  return parts.join(' · ');
}

/** @param {number} from @param {number} to @returns {string} Dec 16 · 14:02–15:40 */
function spanOf(from, to) {
  if (isoDay(from) !== isoDay(to)) return `${dayLabel(from)} ${clock(from)} – ${dayLabel(to)} ${clock(to)}`;
  return clock(from) === clock(to) ? `${dayLabel(from)} · ${clock(from)}` : `${dayLabel(from)} · ${clock(from)}–${clock(to)}`;
}

/**
 * One session as the chrome and the export word it, with its newest `rows` rows (newest first) and
 * a row's first `files` files.
 * @param {TrailSession} session with at least one crumb
 * @param {{ running: boolean, parent: string | null, rows: number, files: number }} options
 *   `parent`: the ship name of a drone's parent session, when the log holds it
 * @returns {TrailSessionView}
 */
function sessionView(session, { running, parent, rows: rowCap, files: fileCap }) {
  const rows = rowsOf(session);
  const from = session.crumbs[0].ts;
  const to = session.crumbs.reduce((max, crumb) => Math.max(max, reach(crumb)), from);
  const ending = endingOf(session, running);
  return {
    id: keyOf(session),
    ship: plainLine(session.alias, NAME_CHARS) || 'Unnamed ship',
    provider: session.provider,
    kind: session.kind,
    parent: parent === null ? null : plainLine(parent, NAME_CHARS) || null,
    model: plainLine(session.model, NAME_CHARS) || null,
    from, to, span: spanOf(from, to), ending, endingText: ENDINGS[ending], stats: statsOf(session),
    leftOff: ending === 'quiet' || ending === 'aborted' || ending === 'unknown' ? leftOffOf(session, to) : null,
    rows: rows.slice(-rowCap).reverse().map(({ ts, files, ...row }) => ({
      ...row, ts, time: clock(ts), files: files.slice(0, fileCap), more: Math.max(0, files.length - fileCap),
    })),
    rowTotal: rows.length,
  };
}

/**
 * The parent's ship name of each drone session among `sessions` that has its own trail: a Codex
 * subagent's parent session, in the same project, when the log holds it.
 * @param {TrailSession[]} sessions one project's
 * @returns {(session: TrailSession) => string | null}
 */
function parentNames(sessions) {
  const names = new Map(sessions.map((each) => [JSON.stringify([each.provider, each.session]), each.alias]));
  return (session) => (session.parent === null ? null : names.get(JSON.stringify([session.provider, session.parent])) ?? null);
}

/**
 * A project's log, newest sessions first: the panel's (PANEL caps), or with `options` the export's.
 * @param {TrailSession[]} all every session the log holds
 * @param {string | null} projectId the live Tracker's; null for none
 * @param {{ running: Running, rev: number, sessions?: number, rows?: number, files?: number }} options
 * @returns {TrailView}
 */
function projectLog(all, projectId, { running, rev, sessions = PANEL.sessions, rows = PANEL.rows, files = PANEL.files }) {
  const mine = all.filter((session) => session.project === projectId && session.crumbs.length > 0)
    .map((session) => ({ session, to: session.crumbs.reduce((max, crumb) => Math.max(max, reach(crumb)), 0) }))
    .sort((a, b) => b.to - a.to)
    .map(({ session }) => session);
  const parentOf = parentNames(mine);
  return {
    rev,
    total: mine.length,
    sessions: mine.slice(0, sessions).map((session) => sessionView(session, { running: running(session), parent: parentOf(session), rows, files })),
  };
}

/**
 * The `trail` event for a session the last batch changed: the session as the panel words it, and
 * how many sessions its project's log holds.
 * @param {TrailSession[]} all @param {TrailSession} session @param {Running} running @param {number} rev
 */
function sessionUpdate(all, session, running, rev) {
  const mine = all.filter((each) => each.project === session.project && each.crumbs.length > 0);
  return {
    type: /** @type {const} */ ('trail'),
    project: session.project,
    rev,
    total: mine.length,
    session: sessionView(session, { running: running(session), parent: parentNames(mine)(session), rows: PANEL.rows, files: PANEL.files }),
  };
}

module.exports = { PANEL, EXPORT, NAME_CHARS, clock, dayLabel, isoDay, duration, keyOf, rowsOf, sessionView, projectLog, sessionUpdate };
