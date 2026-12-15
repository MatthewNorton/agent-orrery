// The ship's log (src/main/trail/): what each Claude Code or Codex session did in the live view, as
// crumbs the Tracker's events leave. Signals only: times, kinds, the project-relative files the
// Tracker already reads, counts, and session and project ids; never a prompt, a reply or a tool's
// own text.
//
// A project id is kept as the live model has it: a Claude Code id is Claude's folder name for the
// project, which spells the project's path. The home-folder rule: a project whose folder is the
// home folder or one above it, or is not known in canonical form, keeps nothing of where its edits
// are, since a path relative to it would spell the home folder's name; so does every project while
// the home folder itself is not in canonical form (normalized in its own path syntax). The home
// folder counts both as spelled and at its real path (one reached through a link); the project's
// folder is compared as the transcript spells it. Its build crumbs keep no file, bucket '.' and no
// key, so they all merge (trail/log.js, `keepsNoFiles`).

import type { Attention, ShipKind, ShipStatus } from './contract';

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
  /** The planet's key; null when no bucket holds the edit, and under the home-folder rule. */
  key: string | null;
  /** One of the edits started a planet. */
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
  /** Crumbs the per-session cap dropped. */
  dropped: number;
  /** In time order. */
  crumbs: Crumb[];
}
