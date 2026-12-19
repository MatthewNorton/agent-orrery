// @ts-check
'use strict';

// The ship's log as a person reads it: the one wording for the system view's SHIP'S LOG panel (a
// getSystem answer's `trail`, and the `trail` events that keep it current) and for the Markdown
// export. A session's crumbs become rows. A run of edits and other tool calls, up to the next
// arrival, wait, drone or end, is one row for its tool calls and one per planet it edited, with that
// planet's files; every other crumb is a row of its own. Above the rows, what the session did
// (trail/did.js). Times are this machine's local time.
// Security: only what the crumbs hold, and they passed the log's gate (trail/crumbs.js). No
// project or session id is worded (a Claude Code project id spells the project's path; a session is
// named by a hash), and a ship, model, file or folder name leaves as one plain line with a cap
// (`plainLine`, shared/values.js).

const crypto = require('node:crypto');
const { isBucketName } = require('../build-buckets');
const { plainLine } = require('../shared/values');
const { TITLE_CHARS } = require('../transcripts/claude');
const { didOf } = require('./did');
const { NAME_CHARS, addCounts, callWords, capital, clock, commonest, dayLabel, duration, fileName, isoDay, planetName, plural } = require('./plain');
const { readToday } = require('./reread');
const { keyOf } = require('./store');

/**
 * @import { PlanetKey } from '../../types/contract'
 * @import { BuildCrumb, Crumb, TrailEnding, TrailLeftOff, TrailProvider, TrailRoute, TrailRowKind, TrailSession,
 *   TrailSessionView, TrailView, TrailWaitReason, WorkCrumb } from '../../types/trail'
 * @typedef {(session: TrailSession) => boolean} Running whether a ship in view flies the session now
 * @typedef {{ ts: number, kind: TrailRowKind, words: string, object: string, planet: string | null,
 *   key: PlanetKey | null, files: string[] }} Row a row with all of its files
 * @typedef {{ ts: number, bucket: string, key: PlanetKey | null, files: string[], seen: Set<string>,
 *   edits: number, isNew: boolean, named: boolean }} EditGroup one planet's edits in a run
 * @typedef {{ running: boolean, parent: string | null, rows: number, files: number, planets: number, to?: number,
 *   root?: string | null }} WordOptions
 *   `files`: a row's and a DID planet's first files; `planets`: the DID's first planets; `parent`:
 *   the ship name of a drone's parent session, when the log holds it; `to`: the newest time the
 *   session reaches, when the caller has it; `root`: the project's path, which reads its crumbs by
 *   today's rule (trail/reread.js), null when it has none
 */

// What the panel gets: the newest 20 sessions, each one's newest 30 rows and a row's first 6 files,
// and its summary (trail/did.js): its first 12 planets with their first 6 files, then up to two
// entries for the edits no planet holds. The rail shows two or three sessions at a time, 20 cover
// more than a busy day in one project, and 30 rows hold the last hour or so of a long session. At
// worst, in UTF-8: a name plainLine caps counts code points, at most 4 bytes each (a file 120, so
// 480; a ship, model, drone or folder 64, so 256; a title 120), and a planet key the gate's 256
// UTF-16 units, at most 3 bytes each (768). A session's rows are then 30 × (6 × 480 + an object 256
// + a planet 256 + a key 768) = 124,800 bytes, its route 30 stops × (768 + 256) = 30,720, its
// summary 12 × (768 + 256 + 6 × 480) and 6 × 480 off the map = 49,728, and its ship, parent,
// model, title and left-off file 1,728: 206,976 bytes of names, under 215 KB with the fixed words
// and the JSON around them (208 KB measured). That is the worst `trail` event, and an answer of 20
// sessions under 4.3 MB, however long the log is. The export words every session, row and planet,
// with a row's and a planet's first 50 files: the log's own limits (trail/store.js, 40,000 crumbs
// in all) bound it.
const PANEL = Object.freeze({ sessions: 20, rows: 30, files: 6, planets: 12 });
const EXPORT = Object.freeze({ sessions: Infinity, rows: Infinity, files: 50, planets: Infinity });
const ROUTE_STOPS = 30;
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

/** @param {TrailSession} session @returns {string} the id the chrome keeps a session by: a hash, no id of it */
const panelId = (session) => crypto.createHash('sha256').update(keyOf(session)).digest('hex').slice(0, 16);

/** @param {Crumb} crumb @returns {number} the newest time a crumb reaches */
const reach = (crumb) => ('until' in crumb && crumb.until !== null ? Math.max(crumb.ts, crumb.until) : crumb.ts);
/** @param {TrailSession} session with at least one crumb @returns {number} the newest time its crumbs reach */
const lastReach = (session) => session.crumbs.reduce((max, crumb) => Math.max(max, reach(crumb)), session.crumbs[0].ts);

/**
 * The tool calls of a run as one row: the two commonest kinds by name (plain.js callWords, as the
 * summary words them), and how many in all.
 * @param {number} ts @param {Map<string, number>} counts @param {TrailProvider} provider
 * @returns {Row}
 */
function workRow(ts, counts, provider) {
  const kinds = commonest(counts).map(([status]) => callWords(status, provider));
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const named = kinds.length > 2 ? `${kinds[0]}, ${kinds[1]} and more` : kinds.join(' and ');
  return { ts, kind: 'work', words: capital(named), object: `×${total}`, planet: null, key: null, files: [] };
}

/**
 * One planet's edits in a run. Edits that keep no file (the home-folder rule) are counted, not named.
 * @param {EditGroup} group
 * @returns {Row}
 */
function editRow({ ts, bucket, key, files, edits, isNew, named }) {
  if (!named) return { ts, kind: 'edit', words: 'Made edits', object: `×${edits}`, planet: null, key: null, files: [] };
  const what = files.length === 1 ? 'a file' : `${files.length} files`;
  const root = bucket === '(root)';
  const words = `${isNew ? 'Formed a planet: edited' : 'Edited'} ${what} ${root ? 'at' : 'in'}`;
  const planet = planetName(bucket);
  return { ts, kind: 'edit', words, object: root ? 'the top level' : planet, planet, key, files };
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
  /** @type {Map<string, EditGroup>} */
  let edits = new Map();
  const closeRun = () => {
    const run = [...(work ? [workRow(work.ts, work.counts, session.provider)] : []), ...[...edits.values()].map(editRow)];
    rows.push(...run.sort((a, b) => a.ts - b.ts));
    work = null;
    edits = new Map();
  };
  for (const crumb of session.crumbs) {
    if (crumb.kind === 'work') {
      work = work || { ts: crumb.ts, counts: new Map() };
      addCounts(work.counts, crumb.counts);
    } else if (crumb.kind === 'build') {
      const named = crumb.file !== null;
      const id = named ? `/${crumb.bucket}` : '';
      const group = edits.get(id) || { ts: crumb.ts, bucket: crumb.bucket, key: crumb.key, files: [], seen: new Set(), edits: 0, isNew: false, named };
      if (named && !group.seen.has(crumb.file)) {
        group.seen.add(crumb.file);
        group.files.push(crumb.file);
      }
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
 * How the session ended: the ends at its tail (drones aside), else whether a ship flies it now and
 * waits. A wait does not stop tool calls (a permission asked for one while others run), so an open
 * wait is found past the work and edits after it; an end before that work is no longer the ending,
 * and a coming into view or a closed wait stops the search.
 * @param {TrailSession} session @param {boolean} running
 * @returns {TrailEnding}
 */
function endingOf(session, running) {
  const outcomes = new Set();
  /** @type {TrailWaitReason | null} */
  let waiting = null;
  let worked = false;
  for (let i = session.crumbs.length - 1; i >= 0; i--) {
    const crumb = session.crumbs[i];
    if (crumb.kind === 'drone') continue;
    if (crumb.kind === 'end' && !worked) { outcomes.add(crumb.outcome); continue; }
    if ((crumb.kind === 'work' || crumb.kind === 'build') && !outcomes.size) { worked = true; continue; }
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
    const named = crumb.file !== null;
    return { time: clock(crumb.until), words: named ? 'Last edited' : 'Last edited a file', object: named ? fileName(crumb.file) : '' };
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

/** @param {TrailSession} session whether the log lost part of it (see routeOf) */
const cutOf = (session) => session.dropped > 0 || !session.crumbs.some((crumb) => crumb.kind === 'enter' && !crumb.resumed);

/**
 * The session's route for the system map: its stops in time order across all its crumbs, the newest
 * ROUTE_STOPS kept. A stop is a run of edits on one planet (its key and folder, as a row groups
 * them: case-twin folders share a key); crumbs of other kinds, and edits no planet holds (no key),
 * come between them without splitting the run, and make no stop. `cut` says only what the log knows
 * it let go of this session: a cap dropped some of its crumbs (`dropped`), or the crumbs it keeps
 * lack the first time the log saw the session (an `enter` not `resumed`), which a day dropped for
 * age or for the total takes. It says nothing about what came before the log first saw a session:
 * one already under way then (tailed from its end at startup, or read as catch-up) is not `cut`.
 * @param {TrailSession} session @returns {TrailRoute}
 */
function routeOf(session) {
  /** @type {{ key: PlanetKey, bucket: string }[]} */
  const stops = [];
  for (const crumb of session.crumbs) {
    if (crumb.kind !== 'build' || crumb.key === null) continue;
    const last = stops[stops.length - 1];
    if (!last || last.key !== crumb.key || last.bucket !== crumb.bucket) stops.push({ key: crumb.key, bucket: crumb.bucket });
  }
  const kept = stops.slice(-ROUTE_STOPS);
  return {
    stops: kept.map(({ key, bucket }) => ({ key, planet: planetName(bucket) })),
    earlier: stops.length - kept.length,
    cut: cutOf(session),
  };
}

/** @param {number} from @param {number} to @returns {string} Dec 16 · 14:02–15:40 */
function spanOf(from, to) {
  if (isoDay(from) !== isoDay(to)) return `${dayLabel(from)} ${clock(from)} – ${dayLabel(to)} ${clock(to)}`;
  return clock(from) === clock(to) ? `${dayLabel(from)} · ${clock(from)}` : `${dayLabel(from)} · ${clock(from)}–${clock(to)}`;
}

/**
 * One session as the chrome and the export word it, with its newest `rows` rows (newest first) and
 * a row's first `files` files, and what it did across all its crumbs (trail/did.js), all from its
 * crumbs read by today's rule (trail/reread.js).
 * @param {TrailSession} stored with at least one crumb
 * @param {WordOptions} options
 * @returns {TrailSessionView}
 */
function sessionView(stored, { running, parent, rows: rowCap, files: fileCap, planets, to = lastReach(stored), root = null }) {
  const session = readToday(stored, root);
  const rows = rowsOf(session);
  const from = session.crumbs[0].ts;
  const ending = endingOf(session, running);
  return {
    id: panelId(session),
    ship: plainLine(session.alias, NAME_CHARS) || 'Unnamed ship',
    provider: session.provider,
    kind: session.kind,
    parent: parent === null ? null : plainLine(parent, NAME_CHARS) || null,
    model: session.model === null ? null : plainLine(session.model, NAME_CHARS) || null,
    // Kept only while the log records words (trail/settings.js).
    title: session.title ? plainLine(session.title, TITLE_CHARS) || null : null,
    from, to, span: spanOf(from, to), ending, endingText: ENDINGS[ending], stats: statsOf(session),
    leftOff: ending === 'quiet' || ending === 'aborted' || ending === 'unknown' ? leftOffOf(session, to) : null,
    rows: rows.slice(-rowCap).reverse().map(({ ts, files, ...row }) => ({
      ...row, ts, time: clock(ts), files: files.slice(0, fileCap).map(fileName), more: Math.max(0, files.length - fileCap),
    })),
    rowTotal: rows.length,
    route: routeOf(session),
    did: didOf(session, { files: fileCap, planets }, ending),
  };
}

/** @param {TrailSession[]} all @param {string | null} projectId */
function newestSessions(all, projectId) {
  return all.filter((session) => session.project === projectId && session.crumbs.length > 0)
    .map((session) => ({ session, to: lastReach(session) }))
    .sort((a, b) => b.to - a.to);
}

/**
 * A project's sessions that hold crumbs, newest first, each with the newest time it reaches; and
 * the parent's ship name of each drone session among them (a Codex subagent's parent session, in
 * the same project, when the log holds it).
 * @param {TrailSession[]} all every session the log holds
 * @param {string | null} projectId the live Tracker's; null for none
 * @returns {{ mine: { session: TrailSession, to: number }[], parentOf: (session: TrailSession) => string | null }}
 */
function projectSessions(all, projectId) {
  const mine = newestSessions(all, projectId);
  const names = new Map(mine.map(({ session }) => [JSON.stringify([session.provider, session.session]), session.alias]));
  const parentOf = (/** @type {TrailSession} */ session) =>
    (session.parent === null ? null : names.get(JSON.stringify([session.provider, session.parent])) ?? null);
  return { mine, parentOf };
}

/**
 * A project's log, newest sessions first: the panel's (PANEL caps), or with `options` the export's.
 * `word` words a session (sessionView unless given: the log keeps the panel's worded sessions);
 * `root` is the project's path (WordOptions).
 * @param {TrailSession[]} all every session the log holds
 * @param {string | null} projectId the live Tracker's; null for none
 * @param {{ running: Running, rev: number, root?: string | null, sessions?: number, rows?: number, files?: number,
 *   planets?: number, word?: (session: TrailSession, options: WordOptions) => TrailSessionView }} options
 * @returns {TrailView}
 */
function projectLog(all, projectId, {
  running, rev, root = null, sessions = PANEL.sessions, rows = PANEL.rows, files = PANEL.files, planets = PANEL.planets, word = sessionView,
}) {
  const { mine, parentOf } = projectSessions(all, projectId);
  return {
    rev,
    total: mine.length,
    sessions: mine.slice(0, sessions).map(({ session, to }) =>
      word(session, { running: running(session), parent: parentOf(session), rows, files, planets, to, root })),
  };
}

/**
 * Project only the selected session's builds. The store trims on a timer, so apply its cap here
 * too. A merged run keeps its two real times and count, never invented intermediate timestamps.
 * @param {TrailSession[]} all @param {string} projectId @param {string} sessionId
 * @param {string | null} root @param {number} limit
 * @returns {import('../../types/contract').OrbitalHistory | null}
 */
function orbitalHistory(all, projectId, sessionId, root, limit) {
  const panel = newestSessions(all, projectId).slice(0, PANEL.sessions);
  const selected = panel.find(({ session }) => panelId(session) === sessionId);
  if (!selected) return null;
  const stored = selected.session;
  const capped = stored.crumbs.length > limit;
  const session = readToday(capped ? { ...stored, crumbs: stored.crumbs.slice(-limit) } : stored, root);
  const edits = [];
  for (const crumb of session.crumbs) {
    if (crumb.kind !== 'build') continue;
    const { ts, until, count, file, key, bucket } = crumb;
    // Security: do not expose unplaced folder names or collapse shortened file names into one identity.
    const mapped = file !== null && isBucketName(key) && isBucketName(bucket);
    edits.push({
      ts, until, count, key: mapped ? key : null, bucket: mapped ? planetName(bucket) : 'Off the map',
      file: file !== null && fileName(file) === file ? file : null,
    });
  }
  return { edits, cut: capped || cutOf(session) };
}

module.exports = { PANEL, EXPORT, ROUTE_STOPS, panelId, rowsOf, sessionView, projectSessions, projectLog, orbitalHistory };
