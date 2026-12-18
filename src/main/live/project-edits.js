// @ts-check
'use strict';

// What the owner does to projects by hand: point a missing project at the folder it moved to,
// put folders on the map, or forget projects. Each is saved to the state file before it shows,
// and refuses with an error that carries a code for the IPC layer.

const path = require('path');
const { canonicalProjectPath } = require('../provider-adapters');
const { lookUpRealFolder, realLocalFolder } = require('../path-safety');
const { keyedProjectPath, normalizedSpelling } = require('../path-rule');
const { liveProject } = require('../universe/public-shape');
const { queue, pushFeed, flush } = require('./events');
const { liftForgotten } = require('./forgotten');
const { saveState, serializeState, writeState } = require('./state-file');
const { projectHasShips } = require('./ships');
const {
  announceProjectUpdated, createProject, leadPathKey, pathlessClaudeId, projectIdAtPath, projectIdForPath,
  takeProjectPath, unconfirmedPath,
} = require('./projects');

/**
 * @import { Project, ProjectAddJoin, ProjectAddSkip, ProjectPathFailureCode } from '../../types/contract'
 * @import { LiveModel, LiveProject } from '../../types/live-model'
 */

// The codes an edit answers the IPC layer with (ProjectPathFailureCode); any other is FAILED.
const PATH_CODES = new Set([
  'INVALID', 'REPLAY', 'BUSY', 'NOT_FOUND', 'NOT_MISSING', 'IN_USE', 'EXPIRED', 'ACTIVE', 'TOO_MANY', 'FAILED',
]);

/**
 * @param {unknown} code
 * @returns {ProjectPathFailureCode}
 */
function projectPathCode(code) {
  return typeof code === 'string' && PATH_CODES.has(code) ? /** @type {ProjectPathFailureCode} */ (code) : 'FAILED';
}

function trackerPathError(code, message) {
  const error = /** @type {NodeJS.ErrnoException} */ (new Error(message));
  error.code = code;
  return error;
}

/**
 * The folder the owner chose, as it is on disk: absolute, a local directory, links resolved.
 * Refused with INVALID or NOT_FOUND.
 * @typedef {{ real: string, key: string, pickedKey: string | null, picked: string }} ChosenFolder
 *   its real path and canonical key, and the key of the path it was chosen through when a link
 *   makes that another path (agents working through the link report that one), and that path
 * @param {unknown} chosen
 * @returns {ChosenFolder}
 */
function chosenFolder(chosen) {
  if (typeof chosen !== 'string' || !path.isAbsolute(chosen)) {
    throw trackerPathError('INVALID', 'project path must be absolute');
  }
  // Security: realpath opens the chosen folder only once the links along it are read and their
  // targets checked, and the folder it answers must be local too (realLocalFolder).
  // A folder that is missing or cannot be read is not found, as realpath's failure was before.
  const { real, why } = lookUpRealFolder(chosen);
  if (!real) {
    if (why === 'absent' || why === 'unreadable') throw trackerPathError('NOT_FOUND', 'project directory is unavailable');
    throw trackerPathError('INVALID', 'project path must be a local directory');
  }
  // Security: a folder is taken only by the path its key names; one whose real name ends in a
  // space would be taken as its sibling (keyedProjectPath).
  const key = canonicalProjectPath(real);
  if (!key || keyedProjectPath(real) !== real) throw trackerPathError('INVALID', 'project path is invalid');
  const picked = normalizedSpelling(chosen);
  const pickedKey = canonicalProjectPath(picked);
  return { real, key, pickedKey: pickedKey && pickedKey !== key ? pickedKey : null, picked };
}

/**
 * @typedef {{ real: Set<string>, unconfirmed: Set<string> }} MapFolders the canonical keys of
 *   the folders projects on the map have: `real`, links resolved, and `unconfirmed`, a folder a
 *   backup gave and nothing has confirmed, as spelled and with letter case folded
 */

/**
 * The folders that projects on the map other than `exceptId` have: a walk and a realpath per
 * project, so a batch builds it once.
 * @param {LiveModel} model
 * @param {string | null} exceptId
 * @returns {MapFolders}
 */
function foldersOnMap(model, exceptId) {
  /** @type {MapFolders} */
  const onMap = { real: new Set(), unconfirmed: new Set() };
  const folders = new Map(); // each folder along the roots is looked at once in this pass
  for (const other of model.projects.values()) {
    if (!other || other.id === exceptId) continue;
    // Security: a folder a backup gave another project and nothing has confirmed is not looked at;
    // it is in use as its path is spelled, in any letter case, as a volume on any host may fold it.
    const unconfirmed = unconfirmedPath(model, other);
    const otherKey = canonicalProjectPath(unconfirmed ? other.path : realLocalFolder(other.path, { folders }));
    if (!otherKey) continue;
    if (unconfirmed) onMap.unconfirmed.add(otherKey.toLowerCase());
    else onMap.real.add(otherKey);
  }
  return onMap;
}

/**
 * Refuses with IN_USE a folder that a project on the map other than `projectId` has: by its
 * key, by the path it was chosen through, or through a link.
 * @param {LiveModel} model
 * @param {ChosenFolder} folder
 * @param {string} projectId the project taking the folder
 * @param {MapFolders} [onMap] foldersOnMap(model, projectId), when a batch has it already
 */
function assertFolderFree(model, { key, pickedKey }, projectId, onMap = foldersOnMap(model, projectId)) {
  const taken = (k) => {
    const owner = k && projectIdAtPath(model, k);
    return Boolean(owner) && owner !== projectId && model.projects.has(owner);
  };
  // Security: the path it was chosen through counts as the folder does, against both sets.
  const held = (k) => Boolean(k) && (onMap.real.has(k) || onMap.unconfirmed.has(k.toLowerCase()));
  if (taken(key) || taken(pickedKey) || held(key) || held(pickedKey)) {
    throw trackerPathError('IN_USE', 'project path is already assigned');
  }
}

/**
 * Security: the owner's pick confirms the project's folder, the one a backup gave too
 * (unconfirmedPath). Done before the project takes the folder, so the take looks at it.
 * @param {LiveModel} model
 * @param {string} projectId
 * @returns {() => void} puts the mark back as it was
 */
function confirmPick(model, projectId) {
  if (!Object.hasOwn(model.unconfirmedPaths, projectId)) return () => {};
  const given = model.unconfirmedPaths[projectId];
  delete model.unconfirmedPaths[projectId];
  return () => { model.unconfirmedPaths[projectId] = given; };
}

/**
 * Leads the path a folder was chosen through to `projectId` too, when a link makes it another path.
 * @param {LiveModel} model
 * @param {ChosenFolder} folder
 * @param {string} projectId
 * @returns {() => void} puts it back as it was
 */
function leadPickedPath(model, { pickedKey }, projectId) {
  return pickedKey ? leadPathKey(model, pickedKey, projectId) : () => {};
}

/**
 * Points a missing project at the folder it moved to, and saves that choice.
 * @param {LiveModel} model
 * @param {string} projectId
 * @param {unknown} nextPath
 * @returns {Project}
 */
function remapProjectPath(model, projectId, nextPath) {
  const project = model.projects.get(projectId);
  if (!project) throw trackerPathError('NOT_FOUND', 'project was not found');
  if (project.exists === true) {
    throw trackerPathError('NOT_MISSING', 'only missing project paths can be recovered');
  }
  const folder = chosenFolder(nextPath);
  assertFolderFree(model, folder, projectId);

  const hadOverride = Object.prototype.hasOwnProperty.call(model.pathOverrides, projectId);
  const override = model.pathOverrides[projectId];
  const giveMarkBack = confirmPick(model, projectId);
  const giveBack = takeProjectPath(model, project, folder.real);
  const givePickedBack = leadPickedPath(model, folder, projectId);
  model.pathOverrides[projectId] = folder.real;
  model.systemCache.delete(projectId);
  try {
    saveState(model, true);
  } catch {
    givePickedBack();
    giveBack();
    if (hadOverride) model.pathOverrides[projectId] = override;
    else delete model.pathOverrides[projectId];
    giveMarkBack();
    throw trackerPathError('FAILED', 'project path could not be saved');
  }
  const visible = liveProject(project);
  queue(model, { type: 'project-updated', project: visible });
  pushFeed(model, 'discover', `Project path recovered: ${project.name}`, projectId);
  flush(model);
  return visible;
}

/**
 * Puts folders on the map, in one save, before any agent has worked there. Each takes the id
 * agents working there later resolve to (projectIdForPath), or the one the path it was chosen
 * through resolves to. That id may be:
 * - a new project's;
 * - a forgotten project's, which comes back as a new system under its old id, as newer work
 *   there would bring it (forgotten.js);
 * - that of a project on the map with no folder (an old Claude project named for the path by
 *   Claude Code's folder name, which other paths can share), which takes the folder: `joined`
 *   names it as it went by before.
 * A folder that a project on the map has already is passed over with IN_USE, one that is no
 * local directory with INVALID or NOT_FOUND, any other failure with FAILED.
 * @param {LiveModel} model
 * @param {unknown[]} folders
 * @param {number} [now]
 * @returns {{ added: Project[], skipped: ProjectAddSkip[], joined: ProjectAddJoin[] }}
 */
function addProjectFolders(model, folders, now = Date.now()) {
  /** @type {MapFolders | null} walked once a folder passes chosenFolder */
  let onMap = null;
  const ids = new Set();
  /** @type {{ id: string, folder: ChosenFolder, pathless: LiveProject | undefined }[]} */
  const fresh = [];
  /** @type {ProjectAddSkip[]} */
  const skipped = [];
  for (const chosen of folders) {
    try {
      const folder = chosenFolder(chosen);
      const { real, key, pickedKey, picked } = folder;
      // Chosen through a link: where the link's path leads, as agents working through it are led.
      const throughLink = pickedKey && !projectIdAtPath(model, key) &&
        (projectIdAtPath(model, pickedKey) || pathlessClaudeId(model, picked));
      const id = throughLink || projectIdForPath(model, real, key);
      const pathless = model.projects.get(id);
      if ((pathless && pathless.path) || ids.has(id)) throw trackerPathError('IN_USE', 'the folder\'s project is on the map');
      onMap = onMap || foldersOnMap(model, null);
      assertFolderFree(model, folder, id, onMap);
      // Taken for the rest of the pick by both paths, so no two lead one path (Windows keys fold
      // case, and a case-sensitive folder can hold `Link` and `LINK` to two folders).
      onMap.real.add(key);
      if (pickedKey) onMap.real.add(pickedKey);
      ids.add(id);
      fresh.push({ id, folder, pathless });
    } catch (error) {
      const name = path.basename(String(chosen)) || String(chosen);
      skipped.push({ path: String(chosen), name, code: projectPathCode(error && error.code) });
    }
  }
  if (fresh.length === 0) return { added: [], skipped, joined: [] };
  /** @type {ProjectAddJoin[]} */
  const joined = fresh.flatMap(({ id, pathless }) => (pathless ? [{ projectId: id, name: pathless.name || id }] : []));

  // A project on the map takes its folder, and every chosen path is led to its project, before
  // the save, and they are given back if it fails. A new project is written first and made once
  // the file is saved: its record is known before createProject makes it, with no builds and
  // named for the folder.
  const giveBacks = fresh.flatMap(({ id, folder, pathless }) => [
    confirmPick(model, id),
    ...(pathless ? [takeProjectPath(model, pathless, folder.real)] : []), leadPickedPath(model, folder, id),
  ]);
  const fields = { lastActivity: now, firstSeen: now };
  const out = serializeState(model);
  for (const { id, folder, pathless } of fresh) {
    if (pathless) continue;
    out.projects[id] = {
      path: folder.real, name: path.basename(folder.real) || id, ...fields, buckets: {}, bucketsCounted: true, totalBuilds: 0,
    };
    out.pathIds[folder.key] = id;
    delete out.forgotten[id];
  }
  try {
    writeState(model.statePath, out);
  } catch {
    for (const giveBack of giveBacks) giveBack();
    throw trackerPathError('FAILED', 'the added projects could not be saved');
  }
  const added = fresh.map(({ id, folder, pathless }) => {
    if (pathless) announceProjectUpdated(model, pathless);
    else liftForgotten(model, id);
    const project = pathless || createProject(model, id, folder.real, fields);
    pushFeed(model, 'discover', `${pathless ? 'Project folder added' : 'Project added'}: ${project.name}`, id);
    return liveProject(project);
  });
  flush(model);
  return { added, skipped, joined };
}

/**
 * Drops projects and their build history from the map and the state file in one write, and
 * records each as forgotten so its old transcripts don't bring it back. All or none: refused
 * while an agent works in any of them.
 * @param {LiveModel} model
 * @param {string[]} projectIds
 * @param {number} [now]
 * @returns {Set<string>} the ids forgotten
 */
function forgetProjects(model, projectIds, now = Date.now()) {
  const projects = [...new Set(projectIds)].map((projectId) => {
    const project = model.projects.get(projectId);
    if (!project) throw trackerPathError('NOT_FOUND', 'project was not found');
    if (projectHasShips(model.ships, projectId)) {
      throw trackerPathError('ACTIVE', 'an agent is working in this project');
    }
    return project;
  });
  // The file is written first; memory changes only once the forgetting is saved. Path keys
  // stay, now leading to the record.
  const out = serializeState(model);
  for (const project of projects) {
    delete out.projects[project.id];
    delete out.pathOverrides[project.id];
    delete out.unconfirmedPaths[project.id];
    out.forgotten[project.id] = { at: now, path: project.path };
  }
  try {
    writeState(model.statePath, out);
  } catch {
    throw trackerPathError('FAILED', 'the forgotten projects could not be saved');
  }
  const gone = new Set(projects.map((project) => project.id));
  for (const project of projects) {
    model.projects.delete(project.id);
    delete model.pathOverrides[project.id];
    delete model.unconfirmedPaths[project.id];
    // Security: what the loaded file held goes too, or a save would write its path back (keptPath).
    delete model.persisted.projects[project.id];
    model.forgotten[project.id] = out.forgotten[project.id];
    model.systemCache.delete(project.id);
  }
  // Tails stop here but keep their offsets: a project that returns reads on from them.
  for (const [fp, tail] of model.files) if (gone.has(tail.project)) model.files.delete(fp);
  model.feed = model.feed.filter((entry) => !gone.has(entry.project));
  return gone;
}

module.exports = { projectPathCode, remapProjectPath, addProjectFolders, forgetProjects };
