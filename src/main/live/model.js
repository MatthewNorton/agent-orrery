// @ts-check
'use strict';

const { createHistogram } = require('../shared/build-histogram');
const { ACTIVE_WINDOW_MS, bareCopy } = require('../shared/values');
const { plainObject } = require('../transcripts/fields');

// The live model: every map and counter the live modules share, with its time windows and read
// limits. The Tracker creates one and passes it to each live function.

const os = require('os');
const path = require('path');
const { normalizedSpelling } = require('../path-rule');
const { loadState } = require('./state-file');
const { loadForgotten } = require('./forgotten');

/**
 * @import { LiveEvent, LiveModel, LiveModelOptions } from '../../types/live-model'
 */

// ACTIVE_WINDOW_MS comes from shared/values.js and is passed on below.
const HOT_WINDOW_MS = 15 * 60 * 1000;     // only files this fresh get tailed
const HEAD_BYTES = 32 * 1024;             // a transcript's head: its cwd and first message
// How far before a startup tail a session's title is looked for. Claude Code writes the title again
// as a session goes on: in 48 transcripts measured (December 2026) the newest sat within 150 KB of the end.
const TITLE_SEEK_BYTES = 256 * 1024;
const READ_LIMIT_BYTES = 8 * 1024 * 1024; // most read from one file per poll
const LINE_LIMIT_BYTES = 1024 * 1024;     // longer lines are skipped, never parsed

const DEFAULT_CLAUDE_PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const DEFAULT_CODEX_SESSION_DIRS = [
  path.join(os.homedir(), '.codex', 'sessions'),
  path.join(os.homedir(), '.codex', 'archived_sessions'),
];
const DEFAULT_OLLAMA_HOME = path.join(os.homedir(), '.ollama');

/**
 * @param {string} statePath universe-state.json, read once here
 * @param {LiveModelOptions} options
 * @param {(batch: LiveEvent[]) => void} publish
 * @returns {LiveModel}
 */
function createLiveModel(statePath, options, publish) {
  const codexSessionDirs = options.codexSessionsDir
    ? [options.codexSessionsDir]
    : options.codexSessionDir
      ? [options.codexSessionDir]
      : Array.isArray(options.codexSessionDirs)
        ? options.codexSessionDirs.slice()
        : DEFAULT_CODEX_SESSION_DIRS.slice();
  const providerConfigPath = options.providerConfigPath ||
    process.env.AGENT_UNIVERSE_PROVIDER_CONFIG ||
    path.join(path.dirname(statePath), 'providers.json');
  const persisted = loadState(statePath);
  const pathOverrides = Object.create(null);
  for (const [projectId, projectPath] of Object.entries(persisted.pathOverrides || {})) {
    if (typeof projectId === 'string' && projectId && typeof projectPath === 'string' &&
        path.isAbsolute(projectPath)) {
      // Security: a share spelling stays as spelled, for the local-path rule to refuse (normalizedSpelling).
      pathOverrides[projectId] = normalizedSpelling(projectPath);
    }
  }
  return {
    statePath,
    claudeProjectsDir: options.claudeProjectsDir || DEFAULT_CLAUDE_PROJECTS_DIR,
    codexSessionDirs,
    providerConfigPath,
    projects: new Map(),
    ships: new Map(),
    departed: new Map(),
    files: new Map(),
    claudeTails: new Map(),
    claudeHelpersUnnoted: new Set(),
    claudeStartedAt: 0,
    persisted,
    pathIds: bareCopy(persisted.pathIds),
    pathOverrides,
    unconfirmedPaths: bareCopy(plainObject(persisted.unconfirmedPaths) ? persisted.unconfirmedPaths : {}),
    forgotten: loadForgotten(persisted),
    forgottenSlugs: new Map(),
    projectPathIndex: new Map(),
    codexTailsByRollout: new Map(),
    codexMetaCache: new Map(),
    codexUnreadAtStartup: new Map(),
    codexUnlistedAtStartup: new Set(),
    codexStartedAt: 0,
    signalFiles: new Map(),
    providerWarnings: new Set(),
    // The local model server (live/ollama-source.js); null means the source is off. The default
    // fetch is Node's, which sends no cookies and no Windows credentials; never Electron's net.fetch.
    ollama: options.ollama ? {
      host: options.ollama.host || null,
      home: options.ollama.home || DEFAULT_OLLAMA_HOME,
      fetch: options.ollama.fetch || ((url, init) => fetch(url, init)),
      configHome: null, inFlight: null, failures: 0, nextPollAt: 0, reachable: null, loaded: new Map(),
    } : null,
    shipCounter: 0,
    providerCounters: new Map(),
    systemCache: new Map(),
    pendingIndex: new Map(),
    pending: [],
    feed: [],
    buildHistogram: createHistogram(Date.now()),
    eventSequence: 0,
    publish,
  };
}

module.exports = {
  ACTIVE_WINDOW_MS,
  HOT_WINDOW_MS,
  HEAD_BYTES,
  TITLE_SEEK_BYTES,
  READ_LIMIT_BYTES,
  LINE_LIMIT_BYTES,
  createLiveModel,
};
