// The ship's log (src/main/trail/): what each Claude Code or Codex session did in the live view, as
// crumbs the Tracker's events leave. At recording level 1, the default (trail/settings.js), signals
// only: times, kinds, the project-relative files the Tracker already reads, counts, and session and
// project ids. Level 2 adds one thing: a Claude Code session's title, words the person may have
// typed. Never a prompt, a reply or a tool's own text.
//
// A project id is kept as the live model has it: a Claude Code id is Claude's folder name for the
// project, which spells the project's path. The home-folder rule: a project whose folder is the
// home folder or one above it, or is not known in canonical form, keeps nothing of where its edits
// are, since a path relative to it would spell the home folder's name; so does every project while
// the home folder itself is not in canonical form (normalized in its own path syntax). The home
// folder counts both as spelled and at its real path (one reached through a link); the project's
// folder is compared as the transcript spells it. Its build crumbs keep no file, bucket '.' and no
// key, so they all merge (trail/log.js, `keepsNoFiles`).

import type { Attention, PlanetKey, ShipKind, ShipStatus } from './contract';

export type TrailProvider = 'claude' | 'codex';
export type TrailWaitReason = Exclude<Attention, 'done'>;
/** done: a turn finished and stayed quiet; aborted: the user stopped a Codex turn; quiet: the ship warped out. */
export type TrailEndOutcome = 'done' | 'aborted' | 'quiet';

interface CrumbBase {
  /** Milliseconds since the epoch, a whole number. */
  ts: number;
}

/**
 * The ship came into view: a new session, one back after it warped out, or one seen again 5
 * minutes or more after its last crumb. `ts`: its last record (a file's change time for one
 * docked at startup; the app's clock for a transcript read from its start), or the event that
 * moved it to this project.
 */
export interface EnterCrumb extends CrumbBase {
  kind: 'enter';
  /** The session already had crumbs. */
  resumed: boolean;
}

/** Edits of one file, merged while only work came between them; `ts` is the first edit's time. */
export interface BuildCrumb extends CrumbBase {
  kind: 'build';
  /** Relative to the project, as the build event names it; at most 512 characters. Null under the home-folder rule. */
  file: string | null;
  /** The edit's top-level folder, as the build event names it; '.' under the home-folder rule. */
  bucket: string;
  /**
   * The planet's key; null when no bucket holds the edit, when its key is one the gate does not keep
   * (crumbs.js keptKey), and under the home-folder rule.
   */
  key: string | null;
  /**
   * One of the edits started a planet; false when no bucket holds the edit or keptKey drops its key
   * (the home-folder rule keeps the event's value, with no key), and on a crumb trail/reread.js
   * rewords: whether its folder's planet was new then is not known.
   */
  isNew: boolean;
  count: number;
  /** The last edit's time. */
  until: number;
}

/** Tool calls that are not edits, counted per status, from `ts` to `until`. Edits merged into an earlier build crumb can fall in that time. */
export interface WorkCrumb extends CrumbBase {
  kind: 'work';
  until: number;
  counts: Partial<Record<ShipStatus, number>>;
}

/**
 * A Claude Task or Agent drone, on its parent's trail. `ts`: the call's or its result's time;
 * timed-out: no result came within 15 minutes of its last record, and `ts` is the app's clock then.
 */
export interface DroneCrumb extends CrumbBase {
  kind: 'drone';
  state: 'launched' | 'returned' | 'timed-out';
  /** The drone's ship name in that run. */
  name: string;
}

/**
 * The ship waited, from when the app saw it. `until` is null while it waits; then the newest
 * record's time when the app saw the wait end, the start of the wait that replaced it (a change
 * of reason), or the app's clock when the ship warped out still waiting.
 */
export interface WaitCrumb extends CrumbBase {
  kind: 'wait';
  reason: TrailWaitReason;
  until: number | null;
}

/** `ts`: the session's last record; the app's clock for a ship that warped out still waiting. */
export interface EndCrumb extends CrumbBase {
  kind: 'end';
  outcome: TrailEndOutcome;
}

export type Crumb = EnterCrumb | BuildCrumb | WorkCrumb | DroneCrumb | WaitCrumb | EndCrumb;

/**
 * One session's trail, keyed by provider, `project` and `session`. `project` is the LIVE Tracker's
 * project id (see the top of this file), which history can number differently (a recovered path,
 * a project forgotten and back, history's own collision suffix): history finds a trail by the
 * project's path, never by its id. A ship that moves to another project ends its visit in the old
 * trail and enters that project's, at the first event that names the new project.
 */
export interface TrailSession {
  provider: TrailProvider;
  project: string;
  /** Claude: the transcript's file name; Codex: the rollout's session id. */
  session: string;
  kind: ShipKind;
  /** Codex: the parent session of a subagent; null otherwise. */
  parent: string | null;
  /** The model the session last reported; null until known. */
  model: string | null;
  /** The ship name it last flew under; names are renumbered each run. */
  alias: string;
  /**
   * Level 2 only, a Claude Code session's newest title (the name the person gave it before
   * Claude's own): one plain line of at most 120 characters. No field when there is none, and none
   * is kept at level 1, in memory or in a day file.
   */
  title?: string;
  /** Crumbs the per-session cap dropped. */
  dropped: number;
  /** In time order. */
  crumbs: Crumb[];
}

// ---- the log as the chrome shows it (src/main/trail/words.js) ----
// Words only: every outside string (a ship, model, file or folder name) is one plain line with a
// cap, and no project or session id is in them. Times of day are the machine's local time.

/** edit: a planet's edits in a run of work; work: the run's other tool calls. */
export type TrailRowKind = 'enter' | 'edit' | 'work' | 'drone' | 'wait' | 'end';

/** done, aborted, quiet: the session's last ends; running, waiting, stuck: a ship flies it now; unknown: neither. */
export type TrailEnding = 'done' | 'aborted' | 'quiet' | 'running' | 'waiting' | 'stuck' | 'unknown';

export interface TrailRowView {
  ts: number;
  /** 14:02 */
  time: string;
  kind: TrailRowKind;
  /** The sentence, up to its object: "Edited 3 files in". */
  words: string;
  /** What it is about, shown apart: "docs", "×9", "4 min"; '' for none. */
  object: string;
  /** An edit's planet as the edits named it; null for none (and under the home-folder rule). */
  planet: string | null;
  /** That planet's key (contract.d.ts PlanetKey), to find it in the view; null when no bucket holds the edits. */
  key: PlanetKey | null;
  /** An edit's files, relative to the project, the first few. */
  files: string[];
  /** The files past `files`. */
  more: number;
}

/**
 * One stop of a session's route on the system map: a run of its edits on one planet, the crumbs of
 * other kinds between them aside.
 */
export interface TrailRouteStop {
  /** The planet's key (contract.d.ts PlanetKey), as the log's gate passed it: one line, at most 256 characters. */
  key: PlanetKey;
  /** The planet as the rows word it (a row's `planet`). */
  planet: string;
}

/**
 * A session's route: its newest stops, oldest first, how many earlier ones are left out, and whether
 * it is cut: the log once held more of the session and let it go (a cap dropped crumbs, `dropped`
 * above 0, or the first time the log saw it is no longer kept). Nothing in it says whether the log
 * saw the session from its start: one already under way when the app first saw it is not cut.
 */
export interface TrailRoute {
  stops: TrailRouteStop[];
  earlier: number;
  cut: boolean;
}

/** A planet the session edited, in what it did (TrailDid). */
export interface TrailDidPlanet {
  /** The planet's key, as a row's; null for the edits no planet holds. */
  key: PlanetKey | null;
  /** The planet as a row names it; null with `key`. */
  planet: string | null;
  /**
   * Fixed words with counts, no name in them: "Formed it with 7 edits to 3 files"; with `key` null,
   * "4 edits to 2 files off the map", or "Made 3 edits" for those the home-folder rule kept no file for.
   */
  words: string;
  /** Its distinct files, relative to the project, newest edit first, the first few; none under the home-folder rule. */
  files: string[];
  /** The files past `files`. */
  more: number;
}

/** One line of what a session did, worded by main: a renderer shows `words` and classes it by `kind`. */
export interface TrailDidLine {
  /**
   * `tools`: its other tool calls, commonest first, counted by kind, delegations past its drones only:
   * "Read or searched files ×40, ran commands ×12". `waits`: its waits summed, closed ones timed:
   * "Waited on you twice, 5 min in all · seemed stuck once, 28 min"; an open one "waiting on you now" or
   * "seems stuck now" only while its ending is waiting or stuck, else "no end seen". `drones`:
   * "Drones: 3 sent, 2 came back, 1 timed out".
   */
  kind: 'tools' | 'waits' | 'drones';
  words: string;
}

/**
 * What a session did, across all its crumbs (src/main/trail/did.js): fixed words with counts and no
 * clock time, so a moved feed (web-demo/bridge.js) keeps it. Shown in order: the planets with a key,
 * then "+ N more planets" when `morePlanets`, then those with key null, then `lines`.
 */
export interface TrailDid {
  /** Its edits by planet, in the order it first edited each, its first 12 (the export: all); then at most two with key null, named files first. */
  planets: TrailDidPlanet[];
  /** The planets with a key past those listed. */
  morePlanets: number;
  /** Only the lines with something to say, in the order to show them. */
  lines: TrailDidLine[];
}

/** "Last edited" + "src/app.js" at "15:38". */
export interface TrailLeftOff {
  time: string;
  words: string;
  object: string;
}

export interface TrailSessionView {
  /** A key for the session, the same in every answer and event (a `trail` event's `id`): a hash of its provider, project and session, no id of it. */
  id: string;
  ship: string;
  provider: TrailProvider;
  kind: ShipKind;
  /** A drone session's parent's ship name, when the log holds the parent. */
  parent: string | null;
  model: string | null;
  /** What the session was asked, its title (TrailSession `title`); null at level 1 and when it has none. */
  title: string | null;
  /** Its first crumb's time and the newest time its crumbs reach. */
  from: number;
  to: number;
  /** "Dec 16 · 14:02–15:40" */
  span: string;
  ending: TrailEnding;
  /** "Finished", "Went quiet", "Still running", ... */
  endingText: string;
  /** "10 edits · 3 planets · 1 drone" */
  stats: string;
  /** Where a session that went quiet, was stopped or has no end seen left off; null otherwise. */
  leftOff: TrailLeftOff | null;
  /** The newest rows, newest first. */
  rows: TrailRowView[];
  /** How many rows the session has. */
  rowTotal: number;
  /** Where its edits went, across all its crumbs, for the system map (its newest 30 stops). */
  route: TrailRoute;
  /** What it did, across all its crumbs: the summary the panel and the export lead with. */
  did: TrailDid;
}

/** A project's log in a getSystem answer: the newest sessions, newest first. */
export interface TrailView {
  /** The log's revision when it was worded: a `trail` event with a higher one is newer. */
  rev: number;
  /** How many sessions the project's log holds. */
  total: number;
  sessions: TrailSessionView[];
}
