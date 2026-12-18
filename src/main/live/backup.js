// @ts-check
'use strict';

// Universe backups: one JSON file holding universe-state.json as the model stands and the
// IDEAS queue's ideas. Importing one merges it into the live model and never removes anything.
// The file may come from anywhere, so every field is checked before it reaches the model.

const { canonicalProjectPath } = require('../provider-adapters');
const { localAbsolutePath } = require('../path-safety');
const { keyedProjectPath } = require('../path-rule');
const { mergeBuckets } = require('../build-buckets');
const { validProjectId } = require('../shared/ids');
const { ownString } = require('../shared/values');
const { plainObject } = require('../transcripts/fields');
const { liftForgotten } = require('./forgotten');
const {
  announceProjectUpdated, indexProjectPath, preferredProjectPath, projectIdAtPath, restoreProject, takeProjectPath,
} = require('./projects');
const { savedProject, validKey } = require('./saved-project');
const { serializeState } = require('./state-file');

/**
 * @import { RootTaskItem } from '../../types/contract'
 * @import { LiveModel, SavedProject } from '../../types/live-model'
 * @typedef {{ projects: [string, ImportedProject][], pathIds: [string, string][], ideas: string[] }} ParsedBackup
 * @typedef {SavedProject & { override: string | null }} ImportedProject
 */

const BACKUP_FORMAT = 'agent-orrery-backup';
const BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 10_000;

/**
 * Security: a project id as validProjectId takes it, and well formed, as every id the app makes is
 * (a folder's name as Node reads it, a hash), so a file from anywhere brings no id the app could not.
 * validProjectId stays as it is: it also checks transcripts' session ids and ids already saved.
 * @param {unknown} id @returns {id is string}
 */
const importedId = (id) => typeof id === 'string' && validProjectId(id) && id.isWellFormed();

/**
 * @param {LiveModel} model
 * @param {RootTaskItem[]} ideas
 * @param {number} [now]
 */
function createBackup(model, ideas, now = Date.now()) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now,
    universe: serializeState(model),
    ideas: ideas.map((item) => ({ text: item.text, createdAt: item.createdAt })),
  };
}

/**
 * The parts of a backup file the import uses, or null when it is not one.
 * @param {string} text
 * @returns {ParsedBackup | null}
 */
function parseBackup(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!plainObject(raw) || raw.format !== BACKUP_FORMAT || raw.version !== BACKUP_VERSION ||
      !plainObject(raw.universe) || !plainObject(raw.universe.projects)) return null;
  const overrides = plainObject(raw.universe.pathOverrides) ? raw.universe.pathOverrides : {};
  /** @type {[string, ImportedProject][]} */
  const projects = [];
  for (const [id, entry] of Object.entries(raw.universe.projects).slice(0, MAX_ENTRIES)) {
    // The fields are read as the state file's are (saved-project.js).
    const saved = savedProject(entry);
    // Security: an id may be '__proto__' (a folder of transcripts); every map it keys has no prototype.
    if (!importedId(id) || !saved) continue;
    // Security: a backup's path is later stat'd and opened; only a local absolute one may be.
    projects.push([id, {
      ...saved,
      path: localAbsolutePath(saved.path),
      override: localAbsolutePath(Object.hasOwn(overrides, id) ? overrides[id] : null),
    }]);
  }
  const pathIds = Object.entries(plainObject(raw.universe.pathIds) ? raw.universe.pathIds : {})
    .slice(0, MAX_ENTRIES)
    // Security: a key leads only to an id the projects themselves may have (importedId).
    .filter(([key, id]) => validKey(key) && importedId(id));
  const ideas = (Array.isArray(raw.ideas) ? raw.ideas : []).slice(0, MAX_ENTRIES)
    .map((idea) => ownString(idea, 'text'))
    .filter(Boolean);
  return { projects, pathIds, ideas };
}

/**
 * Adds the backup's projects the model lacks. One it already has, by id or by folder, keeps
 * its folder, the larger build count of each planet, the earlier first sight and the later
 * activity. An imported project is no longer forgotten.
 * @param {LiveModel} model
 * @param {ParsedBackup} backup
 * @returns {{ added: number, merged: number }}
 */
function importProjects(model, backup) {
  const targets = new Map();
  const added = new Set();
  // Security: the index can name a forgotten project at a folder a live one holds, so the live
  // projects are also found by the key of their path's spelling (no disk), read once: the import
  // moves none of them, and a folder it gives a project is indexed.
  const spelledAt = new Map();
  for (const project of model.projects.values()) {
    if (project.path) spelledAt.set(canonicalProjectPath(project.path), project.id);
  }
  for (const [id, saved] of backup.projects) {
    // Security: the project is looked for at the folder the entry would give, the override it
    // would hold before the file's path (as restoreProject takes it), so an entry whose folder a
    // project holds, one an earlier entry added too, merges into that project. A forgotten one
    // the index names there is not brought back by it.
    const folder = preferredProjectPath(model, id, (!model.pathOverrides[id] && keyedProjectPath(saved.override)) || saved.path);
    const key = canonicalProjectPath(folder);
    const indexed = projectIdAtPath(model, key);
    const owner = (indexed && model.projects.has(indexed) ? indexed : key && spelledAt.get(key)) || null;
    liftForgotten(model, id);
    const existing = model.projects.get(id) || (owner && model.projects.get(owner)) || null;
    if (existing && existing.id === owner) liftForgotten(model, owner);
    const target = existing ? existing.id : id;
    targets.set(id, target);
    // Security: a file from anywhere never moves a project that has a folder, missing or not: an
    // override is preferred to the transcripts' folder on every restore, and the terminal and the
    // IDEAS queue follow it. A folder comes only to a project the import adds, or to one with none,
    // and never one another project holds.
    const held = Boolean(owner && owner !== target && model.projects.has(owner));
    const ownOverride = preferredProjectPath(model, target, null);
    if (!held && saved.override && !(existing && existing.path) && !model.pathOverrides[target]) {
      model.pathOverrides[target] = saved.override;
    }
    // Security: a folder the file gives is shown, never used: it stays unconfirmed (no disk walk,
    // no host action) until a transcript names it for the project too, or the owner picks it with
    // Locate (projects.js unconfirmedPath). It is marked before the project takes it, so not even
    // the take looks at it, and the file has no say: parseBackup reads no such mark from it.
    const given = held || (existing && existing.path) ? null : preferredProjectPath(model, target, saved.path);
    if (given && given !== ownOverride) model.unconfirmedPaths[target] = given;
    if (!existing) {
      restoreProject(model, id, saved);
      added.add(id);
      continue;
    }
    // The project takes its folder first: both sides are then counted by that folder's rule
    // (mergeBuckets), and the larger count of each folder is kept.
    if (given) takeProjectPath(model, existing, given);
    else if (existing.id === owner && owner !== indexed) indexProjectPath(model, existing);
    mergeBuckets(existing, saved);
    existing.totalBuilds = Math.max(existing.totalBuilds, saved.totalBuilds);
    if (saved.firstSeen && saved.firstSeen < existing.firstSeen) existing.firstSeen = saved.firstSeen;
    existing.lastActivity = Math.max(existing.lastActivity, saved.lastActivity);
    announceProjectUpdated(model, existing);
  }
  for (const [key, id] of backup.pathIds) {
    // Security: a key goes only to a project this import added, so the file ties no folder's
    // sessions to a project the owner had. A key that leads to a forgotten project is free to take.
    if (added.has(targets.get(id)) && !model.projects.has(model.pathIds[key])) model.pathIds[key] = targets.get(id);
  }
  return { added: added.size, merged: targets.size - added.size };
}

module.exports = { MAX_BACKUP_BYTES, createBackup, parseBackup, importProjects };
