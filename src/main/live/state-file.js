// @ts-check
'use strict';

// universe-state.json: every project the app has ever seen, with its path, name, last activity
// and build counts per folder; which id each project path maps to; the paths the user
// recovered by hand; the folders an imported backup gave projects that nothing has confirmed
// yet (projects.js unconfirmedPath); and the projects the user forgot (forgotten.js). Ships and
// the feed are never saved. A project stays in the file after its transcripts are pruned: the
// providers keep those on their own schedule, the universe keeps the file.

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { pathFromKey } = require('../provider-adapters');
const { realLocalFolder } = require('../path-safety');
const { keyedProjectPath } = require('../path-rule');
const { bareCopy } = require('../shared/values');
const { savedProject } = require('./saved-project');
const { plainObject } = require('../transcripts/fields');

/** @import { LiveModel, PersistedState } from '../../types/live-model' */

const STATE_VERSION = 2;

/** @returns {PersistedState | null} */
function readState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state || typeof state !== 'object') return null;
    if (!state.projects || typeof state.projects !== 'object') state.projects = {};
    return state;
  } catch {
    return null;
  }
}

/**
 * Files before version 2 kept a project's path only as a key of pathIds, lower-cased on Windows;
 * the folder's own casing comes back through realpath while it still exists.
 * @param {PersistedState} state
 */
function migrate(state) {
  const pathsById = new Map();
  for (const [key, id] of Object.entries(state.pathIds || {})) {
    if (!pathsById.has(id)) pathsById.set(id, pathFromKey(key));
  }
  for (const [id, saved] of Object.entries(state.projects)) {
    // An entry that is not a project record has no path to bring back; the restore passes it over.
    if (!plainObject(saved) || (saved.path && typeof saved.path === 'string') || !pathsById.get(id)) continue;
    const p = pathsById.get(id);
    // Security: realpath opens the folder only once the links along it are read and their targets
    // checked, and a real path that is no local folder, or one the key rule would change
    // (keyedProjectPath), is not taken; the path then stays as the key spells it.
    const real = realLocalFolder(p);
    saved.path = real && keyedProjectPath(real) === real ? real : p;
  }
  state.version = STATE_VERSION;
}

/**
 * Reads the file, or its backup when the file is missing or unreadable, and keeps what it read as
 * universe-state.json.bak: the state this run started from, until the next run.
 * @param {string} statePath
 * @returns {PersistedState}
 */
function loadState(statePath) {
  let state = readState(statePath);
  if (state) {
    try { fs.copyFileSync(statePath, statePath + '.bak'); } catch { /* the backup is best effort */ }
  } else {
    state = readState(statePath + '.bak') || { projects: {} };
  }
  if (!(state.version >= STATE_VERSION)) migrate(state);
  return state;
}

/**
 * universe-state.json as the model stands; backups carry the same shape.
 * @param {LiveModel} model
 * @returns {PersistedState}
 */
function serializeState(model) {
  // Security: keyed by project ids and path keys, which come from folder names on disk (bareCopy).
  /** @type {PersistedState} */
  const out = {
    version: STATE_VERSION,
    projects: bareCopy(),
    pathIds: bareCopy(model.pathIds),
    pathOverrides: bareCopy(model.pathOverrides),
    unconfirmedPaths: bareCopy(model.unconfirmedPaths),
    forgotten: bareCopy(model.forgotten),
  };
  for (const [id, p] of model.projects) {
    out.projects[id] = {
      path: p.path || keptPath(model, id), name: p.name, lastActivity: p.lastActivity,
      buckets: p.buckets, bucketsCounted: p.bucketsCounted, totalBuilds: p.totalBuilds, firstSeen: p.firstSeen,
    };
  }
  return out;
}

/**
 * The path the loaded state file held for a project that has none now, when the local-path rule
 * refuses it (keyedProjectPath), so the restore gave the project none. Security: it is written
 * back so a later rule can still find it, and never used: the project keeps no path. Any other
 * path is not, and forgetting a project drops what the file held for it (forgetProjects), so a
 * project forgotten and back with no path is saved with none.
 * @param {LiveModel} model
 * @param {string} id
 * @returns {string | null}
 */
function keptPath(model, id) {
  const saved = Object.hasOwn(model.persisted.projects, id) ? savedProject(model.persisted.projects[id]) : null;
  return saved && keyedProjectPath(saved.path) === null ? saved.path : null;
}

/**
 * @param {string} statePath
 * @param {PersistedState} out
 */
function writeState(statePath, out) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileAtomic(statePath, JSON.stringify(out));
}

/**
 * @param {LiveModel} model
 * @param {boolean} [throwOnError]
 * @returns {boolean} whether the file was written
 */
function saveState(model, throwOnError = false) {
  try {
    writeState(model.statePath, serializeState(model));
    return true;
  } catch (e) {
    if (throwOnError) throw e;
    console.error('state save failed', e.message);
    return false;
  }
}

module.exports = { loadState, serializeState, writeState, saveState };
