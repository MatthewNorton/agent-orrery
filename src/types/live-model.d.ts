// The live Tracker's own records (src/main/tracker.js, src/main/live/); contract.d.ts has the
// public shapes.

import type { AUEvent, Attention, FeedEntry, ShipUpdatedEvent, SystemData } from './contract';

/**
 * A `ship-updated` a Codex rollout read from its start (catch-up) queued says so: state the
 * rollout already held, no change the app saw happen. The ship's log reads the mark; the Tracker
 * takes it off before the batch goes out, so the page never sees it.
 */
export interface LiveShipUpdatedEvent extends ShipUpdatedEvent {
  catchup?: true;
}

/** An event as the live model queues it. */
export type LiveEvent = Exclude<AUEvent, ShipUpdatedEvent> | LiveShipUpdatedEvent;

export interface LiveProject {
  id: string;
  path: string | null;
  name: string;
  exists: boolean;
  lastActivity: number;
  totalBytes: number;
  claudeBytes?: number;
  codexBytes?: number;
  /** Build count per top-level folder; '(root)' counts files at the top level. */
  buckets: Record<string, number>;
  /** Whether the buckets were counted under a path, so how a folder's casings join (build-buckets.js foldBuckets). */
  bucketsCounted: boolean;
  totalBuilds: number;
  firstSeen: number;
}

export interface LiveShip {
  id: string;
  name: string;
  provider: string;
  /** Project id. */
  project: string;
  kind: 'main' | 'drone';
  parentName?: string | null;
  status: string;
  detail: string | null;
  lastEvent: number;
  /** Open tool calls by call id. */
  pending: Map<any, { tool: any; ts: number }>;
  turnDone: boolean;
  attention: Attention | null;
  attentionSince: number | null;
  /** Build events attributed to this ship, counted during catch-up too. */
  builds: number;
  /** Learned from the transcript (Codex session_meta.model_provider, Claude message.model). */
  local: boolean;
  /** The model name the transcript last reported; null until known. */
  model: string | null;
  /** Live: its session (a Claude transcript's file name, a provider's session id); null for a Claude Task drone and in history. */
  session: string | null;
  /** Live: the parent's session of a provider subagent or a Claude Task drone; null otherwise. */
  parentSession: string | null;
  /** Live: a Claude Task drone whose call's result came back (it departs at once). */
  returned?: boolean;
  /**
   * Live: a Claude ship made from a transcript found while the app runs and read from its start
   * (catch-up): the app's clock when it came into view. Its records, `lastEvent` among them, can
   * be far older (a resumed or forked session opens with the records it copied).
   */
  seenAt?: number;
  /**
   * Live, a Claude ship: the newest edit its session's helpers made after its turn ended, which keeps
   * it from departing as idle (departIdleShips) without undoing 'done' (it is not `lastEvent`).
   */
  helperEditAt?: number;
  taskId?: string;
  turnOutcome?: string;
  /**
   * Live, a Claude transcript's ship: the session's newest title, the name the person gave it
   * before Claude's own, as one plain line (transcripts/claude.js claudeTitle). Never in the public
   * shape; the ship's log keeps it only while it records words (trail/settings.js).
   */
  title?: string | null;
}

/** One project as universe-state.json keeps it; files before version 2 lack path, name and lastActivity. */
export interface PersistedProject {
  path?: string | null;
  name?: string;
  lastActivity?: number;
  buckets?: Record<string, number>;
  /** Missing from files written before it (live/saved-project.js). */
  bucketsCounted?: boolean;
  totalBuilds?: number;
  firstSeen?: number;
}

/** A saved project as the one reader gives it (live/saved-project.js), every field checked. */
export interface SavedProject {
  path: string | null;
  /** As LiveProject's. */
  bucketsCounted: boolean;
  name: string | undefined;
  lastActivity: number;
  buckets: Record<string, number>;
  totalBuilds: number;
  firstSeen: number;
}

/** A project the user forgot: when, and the folder it showed then. */
export interface ForgottenProject {
  at: number;
  path: string | null;
}

/** universe-state.json as an earlier run left it. */
export interface PersistedState {
  version?: number;
  projects: Record<string, PersistedProject>;
  pathIds?: Record<string, string>;
  pathOverrides?: Record<string, string>;
  unconfirmedPaths?: Record<string, unknown>;
  forgotten?: Record<string, ForgottenProject>;
}

/**
 * The builds a Codex session has counted (universe/builds.js), each list ordered from the build
 * named longest ago.
 */
export interface CountedBuilds {
  /** Every counted build's key. */
  keys: Set<string>;
  /** The counted builds that still keep their files' names, with those names. */
  kept: Map<string, Set<string>>;
  /** How many names `kept` holds in all. */
  files: number;
}

/** Lines read, records of a kind the adapter reads, and the provider version named: the format canary's count. */
export interface DriftCount {
  lines: number;
  recognised: number;
  version: string | null;
}

/** A Codex rollout's own session_meta, as codexOwnMeta reads it (src/main/transcripts/codex.js). */
export type CodexOwnMeta = NonNullable<ReturnType<typeof import('../main/transcripts/codex').codexOwnMeta>>;

/**
 * Where a transcript is being read. Claude tails keep a string remainder, provider tails a
 * Buffer plus their adapter state.
 */
export interface LiveTail {
  provider: string;
  /** Project id. */
  project: string;
  session: string;
  offset: number;
  /** Reading a file found mid-run from zero: count builds, announce nothing. */
  catchup: boolean;
  remainder: any;
  discardOversized?: boolean;
  path?: string;
  adapterState?: any;
  kind?: 'main' | 'drone';
  parentSessionId?: string | null;
  local?: boolean;
  model?: string | null;
  /** The builds the session has counted; the tails of a Codex session's rollouts share them. */
  countedBuilds?: CountedBuilds;
  missingScans?: number;
  /** What the format canary has seen of the file (live/drift.js). */
  drift?: DriftCount;
  /** Bytes of a startup Claude tail's head the canary has still to count, on a poll (live/claude-records.js). */
  headBytes?: number;
  /** Claude: the newest title of each kind the transcript gave (live/claude-records.js). */
  titles?: { ai: string | null; custom: string | null };
  /** Claude: where a tail begun past its file's start began, until its title has been looked for behind it; 0 after. */
  titleSeek?: number;
  /** Claude: on a helper's (subagent's) transcript, its session's own; only its edits are applied (live/claude-records.js). */
  helperOf?: string;
  /**
   * Claude: on a helper's tail, when (Date.now()) a scan last handed it to the poller or a poll last
   * read bytes from it; its session's `subagents` is looked in by each scan that finds the session
   * for 4 hours after (HELPER_WAIT_MS, live/claude-source.js).
   */
  polledAt?: number;
}

/** One model the local server lists as loaded. */
export interface OllamaModel {
  name: string;
  size: number;
  sizeVram: number;
  /** When the server will unload it: set again, from the request's keep_alive, each time it completes a request, and left as it was while one runs. 0 when unknown. */
  expiresAt: number;
}

export type OllamaStatus = { reachable: true; models: OllamaModel[] } | { reachable: false };

/** A fetch: the real one, or a fixture's. The body is read as a stream, under a byte cap. */
export type OllamaFetch = (url: string, init: { signal: AbortSignal; redirect: 'error' }) => Promise<Pick<Response, 'ok' | 'body'>>;

/** The Ollama adapter's state (live/ollama-source.js): where it asks, the poll, and the loaded models' ships. */
export interface OllamaState {
  /** The Tracker option host; providers.json and OLLAMA_HOST are read per poll. */
  host: string | null;
  /** The server's system, its home folder: the Tracker option or ~/.ollama. */
  home: string;
  /** providers.json's ollama.home, read again every poll; null when it names none. */
  configHome: string | null;
  fetch: OllamaFetch;
  inFlight: AbortController | null;
  /** Consecutive failed polls; 0 after a success. */
  failures: number;
  /** No poll before this time (backoff); 0 after a success. */
  nextPollAt: number;
  /** Null until the first verdict. */
  reachable: boolean | null;
  /** Model name -> the expires_at last seen; the ship id follows from the name. */
  loaded: Map<string, number>;
}

export interface LiveModelOptions {
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  codexSessionDir?: string;
  codexSessionDirs?: string[];
  providerConfigPath?: string;
  /** Poll the local Ollama server; absent means never. */
  ollama?: { host?: string; home?: string; fetch?: OllamaFetch };
  /** Save the ship's log in day files in `trail/` beside the state file; absent keeps it in memory. */
  trail?: boolean;
  /** Whether the window shows LIVE: the ship's log words its changes only then. Absent means always. */
  trailShown?: () => boolean;
}

/** Everything the live modules share; src/main/live/model.js creates it. */
export interface LiveModel {
  statePath: string;
  claudeProjectsDir: string;
  codexSessionDirs: string[];
  providerConfigPath: string;
  /** Project id -> project record. */
  projects: Map<string, LiveProject>;
  /** Ship id -> ship record. */
  ships: Map<string, LiveShip>;
  /** Ship id -> the record of a ship that left, until the batch that says so has gone out. */
  departed: Map<string, LiveShip>;
  /** Absolute transcript path -> tail, for every file polled. */
  files: Map<string, LiveTail>;
  /**
   * Absolute Claude transcript path -> its tail, kept while the file is cold. A poll drops a
   * session's when it cannot stat the file; a helper's when its folder or file is gone or the file
   * is not a plain one (tracker.js), and a scan drops a helper's when its session's transcript is
   * gone (live/claude-source.js).
   */
  claudeTails: Map<string, LiveTail>;
  /**
   * Claude session transcripts beside which the startup scan could not note every helper's end (the
   * `subagents` folder not resolved or not listed just then, a helper not lstat'ed); each scan that
   * finds the session looks there until one notes them all, or the folder or the session's
   * transcript is gone (live/claude-source.js). A folder that resolves elsewhere is not in it. It
   * only shrinks after startup.
   */
  claudeHelpersUnnoted: Set<string>;
  /** When the Claude startup scan ran (Date.now()); 0 before it. */
  claudeStartedAt: number;
  persisted: PersistedState;
  /** Canonical project path -> project id, saved across runs. */
  pathIds: Record<string, string>;
  /** Project id -> a path the user recovered by hand, saved across runs. */
  pathOverrides: Record<string, string>;
  /** Project id -> the folder an imported backup gave it, until a transcript names that folder too or the user picks it (live/projects.js unconfirmedPath), saved across runs; a value that names no folder holds any. */
  unconfirmedPaths: Record<string, unknown>;
  /** Project id -> when the user forgot it, saved across runs (live/forgotten.js). */
  forgotten: Record<string, ForgottenProject>;
  /** Claude project folder -> the forgotten project id its transcripts belong to. */
  forgottenSlugs: Map<string, string>;
  projectPathIndex: Map<string, string>;
  /** One tail per rollout file, by its codexRolloutName key. */
  codexTailsByRollout: Map<string, LiveTail>;
  codexMetaCache: Map<string, { size: number; mtimeMs: number; meta: CodexOwnMeta | null; head: DriftCount }>;
  /**
   * Rollouts the startup scan could not read, by file name in lower case when the name carries an
   * id, else by path: the path a scan last found each at, whether that scan listed it (else it lay
   * under a folder that scan could not list), and its size then (null when it could not stat it),
   * until a scan reads it; one kept by path also goes once that path is gone.
   */
  codexUnreadAtStartup: Map<string, { file: string; listed: boolean; size: number | null }>;
  /**
   * Folders the startup scan could not list, until a scan lists them (the folders under one that
   * it could not list then take its place) or they are gone.
   */
  codexUnlistedAtStartup: Set<string>;
  /** When the startup scan ran (Date.now()); 0 before it. */
  codexStartedAt: number;
  signalFiles: Map<string, { size: number; mtimeMs: number; sessionId: string }>;
  providerWarnings: Set<string>;
  /** The local model server; null when the Tracker was not given options.ollama. */
  ollama: OllamaState | null;
  /** Names Claude ships and drones: Claude-1, Claude-2, ... */
  shipCounter: number;
  /** Names provider ships per label: Codex-1, Signal-1, Ollama-1, ... */
  providerCounters: Map<string, number>;
  systemCache: Map<string, { at: number; data: SystemData }>;
  /** Open tool call id -> id of the ship that issued it. */
  pendingIndex: Map<any, string>;
  /** Events queued since the last flush. */
  pending: LiveEvent[];
  feed: FeedEntry[];
  /** Builds per half hour of the current local day (src/main/shared/build-histogram.js). */
  buildHistogram: { day: number; bins: number[] };
  /** seq of the last queued event. */
  eventSequence: number;
  /** Hands a flushed batch to the Tracker's 'events' listeners. */
  publish: (batch: LiveEvent[]) => void;
}
