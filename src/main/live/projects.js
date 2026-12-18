// @ts-check
'use strict';

// The live project registry: which id a project path maps to, which path a project shows, and
// whether that folder still exists. What the owner does to a project by hand is project-edits.js.

const path = require('path');
const { setProjectPath } = require('../build-buckets');
const { canonicalProjectPath } = require('../provider-adapters');
const { isLocalDirectory, localAbsolutePath } = require('../path-safety');
const { keyedProjectPath } = require('../path-rule');
const { hex8 } = require('../shared/hash');
const { liveProject } = require('../universe/public-shape');
const { queue } = require('./events');
const { stillForgotten } = require('./forgotten');
const { savedProject } = require('./saved-project');

/** @import { LiveModel, LiveProject, SavedProject } from '../../types/live-model' */
/** @import { RootFolders } from '../path-safety' */

/**
 * A new project record, announced. Build counts and first sight come from `fields` when an
 * earlier run saved them, and whether those were counted under a path (build-buckets.js
 * foldBuckets); a project the app makes counts under its own. `fields.name` is its name only
 * while it has no folder to be named for.
 * @param {LiveModel} model
 * @param {string} id
 * @param {string | null} projPath
 * @param {Partial<LiveProject>} fields
 * @param {RootFolders} [folders] the folders this pass has looked at (path-safety.js followRoot)
 * @returns {LiveProject}
 */
function createProject(model, id, projPath, fields, folders) {
  /** @type {LiveProject} */
  const project = {
    id,
    path: null,
    name: fields.name || id,
    exists: false,
    lastActivity: fields.lastActivity || 0,
    totalBytes: fields.totalBytes || 0,
    claudeBytes: fields.claudeBytes || 0,
    codexBytes: fields.codexBytes || 0,
    buckets: fields.buckets || {},
    bucketsCounted: fields.bucketsCounted ?? true,
    totalBuilds: fields.totalBuilds || 0,
    firstSeen: fields.firstSeen || Date.now(),
  };
  takeProjectPath(model, project, projPath, folders);
  model.projects.set(id, project);
  queue(model, { type: 'project-added', project: liveProject(project) });
  return project;
}

/**
 * A project that had no folder learns one, and the change is announced.
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {string} projPath
 */
function adoptProjectPath(model, project, projPath) {
  takeProjectPath(model, project, projPath);
  announceProjectUpdated(model, project);
}

/**
 * The one way a project takes a path (or none, at its creation), with what follows from it: one
 * bucket per folder by the rule of that path, every count a whole one (setProjectPath), the
 * folder's name, whether the folder is there, and the path index. The caller announces it.
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {string | null} projPath
 * @param {RootFolders} [folders] the folders this pass has looked at
 * @returns {() => void} gives the path back: each of those as it was before
 */
function takeProjectPath(model, project, projPath, folders) {
  // Security: a project's path is the one its key names (keyedProjectPath), whichever flow gives it.
  projPath = keyedProjectPath(projPath);
  const key = canonicalProjectPath(projPath);
  const was = {
    path: project.path, buckets: project.buckets, bucketsCounted: project.bucketsCounted, name: project.name, exists: project.exists,
  };
  setProjectPath(project, projPath);
  project.name = (projPath && path.basename(projPath)) || project.name;
  // Security: transcript-derived paths reach the disk here; isLocalDirectory is the one check.
  // A folder a backup gave and nothing has confirmed is not looked at (unconfirmedPath).
  project.exists = !unconfirmedPath(model, project) && isLocalDirectory(projPath, { folders });
  const giveKeyBack = key ? leadPathKey(model, key, project.id) : null;
  return () => {
    setProjectPath(project, was.path);
    // The buckets as the very object they were: once joined by the new path's rule they cannot
    // be told apart again, and a fold of them would be a copy.
    Object.assign(project, { buckets: was.buckets, bucketsCounted: was.bucketsCounted, name: was.name, exists: was.exists });
    if (giveKeyBack) giveKeyBack();
  };
}

/**
 * Leads the canonical path `key` to `projectId`, in the path index and in the path ids the state
 * file keeps.
 * @param {LiveModel} model
 * @param {string} key
 * @param {string} projectId
 * @returns {() => void} puts both back as they were
 */
function leadPathKey(model, key, projectId) {
  const index = { had: model.projectPathIndex.has(key), id: model.projectPathIndex.get(key) };
  const pathId = { had: Object.hasOwn(model.pathIds, key), id: model.pathIds[key] };
  model.projectPathIndex.set(key, projectId);
  model.pathIds[key] = projectId;
  return () => {
    if (index.had) model.projectPathIndex.set(key, index.id);
    else model.projectPathIndex.delete(key);
    if (pathId.had) model.pathIds[key] = pathId.id;
    else delete model.pathIds[key];
  };
}

/**
 * Leads the project's own path to it (leadPathKey), for good.
 * @param {LiveModel} model
 * @param {LiveProject} project
 */
function indexProjectPath(model, project) {
  const key = canonicalProjectPath(project && project.path);
  if (key) leadPathKey(model, key, project.id);
}

/**
 * Tells the renderer a project changed and drops its cached system view.
 * @param {LiveModel} model
 * @param {LiveProject} project
 */
function announceProjectUpdated(model, project) {
  model.systemCache.delete(project.id);
  queue(model, { type: 'project-updated', project: liveProject(project) });
}

/**
 * Brings back every project an earlier run saved, before the first scan: a project outlives
 * the transcripts it was found in.
 * @param {LiveModel} model
 */
function restoreRememberedProjects(model) {
  const folders = new Map(); // each folder along the roots is looked at once in this pass
  for (const [id, entry] of Object.entries(model.persisted.projects)) {
    // A state file is read as it is: an entry that is not a project record is passed over.
    const saved = savedProject(entry);
    if (saved && !model.projects.has(id)) restoreProject(model, id, saved, folders);
  }
}

/**
 * A project as the state file, or a backup, keeps it: `saved` is from the one reader
 * (saved-project.js), so its fields are taken as they are.
 * @param {LiveModel} model
 * @param {string} id
 * @param {SavedProject} saved
 * @param {RootFolders} [folders] the folders this pass has looked at
 * @returns {LiveProject}
 */
function restoreProject(model, id, saved, folders) {
  return createProject(model, id, preferredProjectPath(model, id, saved.path), {
    name: saved.name, lastActivity: saved.lastActivity || saved.firstSeen,
    buckets: saved.buckets, bucketsCounted: saved.bucketsCounted, totalBuilds: saved.totalBuilds, firstSeen: saved.firstSeen,
  }, folders);
}

/**
 * Re-checks every project folder, once a scan, and announces each change. Roots share their
 * parent folders, and each folder is looked at once in the pass (followRoot).
 * @param {LiveModel} model
 */
function refreshProjectExistence(model) {
  const folders = new Map();
  for (const project of model.projects.values()) {
    const exists = !unconfirmedPath(model, project) && isLocalDirectory(project.path, { folders });
    if (exists === project.exists) continue;
    project.exists = exists;
    announceProjectUpdated(model, project);
  }
}

/**
 * Security: whether the project's folder is one an imported backup gave it that nothing has
 * confirmed: no transcript has named that folder for the project, and the owner has not picked
 * it with Locate. Such a folder is shown and never looked at, so the project stays missing, and
 * no terminal, agent, git or Open Folder uses it, until a transcript or the owner confirms it.
 * A mark that names no usable folder holds whatever folder the project has.
 * @param {LiveModel} model
 * @param {LiveProject} project
 */
function unconfirmedPath(model, project) {
  if (!Object.hasOwn(model.unconfirmedPaths, project.id)) return false;
  const marked = canonicalProjectPath(model.unconfirmedPaths[project.id]);
  return marked === null || marked === canonicalProjectPath(project.path);
}

/**
 * A transcript names `discoveredPath` as the project's folder. When that is the unconfirmed
 * folder a backup gave the project, it is confirmed in the transcript's spelling, looked at, and
 * the change announced.
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {unknown} discoveredPath
 */
function confirmProjectPath(model, project, discoveredPath) {
  const spelled = keyedProjectPath(discoveredPath);
  // Security: a project with no folder has none to confirm; no path would equal its own.
  if (!project.path || !unconfirmedPath(model, project) || canonicalProjectPath(spelled) !== canonicalProjectPath(project.path)) return;
  // Security: a Windows key folds case, so the backup's spelling can name another folder than the
  // transcript's (a case-sensitive one): the project takes the transcript's, and an override that
  // names the marked folder, the backup's, goes too, as a restart would bring its spelling back.
  const mark = canonicalProjectPath(model.unconfirmedPaths[project.id]);
  delete model.unconfirmedPaths[project.id];
  if (mark && canonicalProjectPath(model.pathOverrides[project.id]) === mark) delete model.pathOverrides[project.id];
  takeProjectPath(model, project, spelled);
  announceProjectUpdated(model, project);
}

/**
 * The project id a canonical path maps to. It can name a forgotten project (forgotten.js).
 * @param {LiveModel} model
 * @param {string | null} key
 * @returns {string | null}
 */
function projectIdAtPath(model, key) {
  return (key && (model.projectPathIndex.get(key) || model.pathIds[key])) || null;
}

/**
 * The id the project at `projectPath` (canonical key `key`) goes by, changing nothing: the one
 * its key leads to (which may be a forgotten project's), a pathless Claude project named for the
 * path (pathlessClaudeId), or a new one (newProjectId).
 * @param {LiveModel} model
 * @param {string} projectPath
 * @param {string} key
 * @param {string | null} [fallbackId]
 * @returns {string}
 */
function projectIdForPath(model, projectPath, key, fallbackId = null) {
  return projectIdAtPath(model, key) || pathlessClaudeId(model, projectPath) || newProjectId(model, key, fallbackId);
}

/**
 * A project on the map with no folder that Claude Code's folder name for `projectPath` (its
 * legacy slug: each character but a letter or digit made `-`) names, or null. Paths that differ
 * only in those characters share the name.
 * @param {LiveModel} model
 * @param {string} projectPath
 * @returns {string | null}
 */
function pathlessClaudeId(model, projectPath) {
  const slug = String(projectPath).replace(/[^A-Za-z0-9]/g, '-');
  const project = model.projects.get(slug);
  return project && !project.path ? slug : null;
}

/**
 * The id a project new at the canonical path `key` takes: `fallbackId`, else one made from the
 * key, with the key's hash added when a project at another path has it.
 * @param {LiveModel} model
 * @param {string} key
 * @param {string | null} [fallbackId]
 * @returns {string}
 */
function newProjectId(model, key, fallbackId = null) {
  const id = fallbackId || `project:${hex8(key)}`;
  const taken = model.projects.has(id) && canonicalProjectPath(model.projects.get(id).path) !== key;
  return taken ? `${id}:${hex8(key)}` : id;
}

/**
 * @param {LiveModel} model
 * @param {string} projectId
 * @param {string | null} discoveredPath
 */
function preferredProjectPath(model, projectId, discoveredPath) {
  // Security: held to the rule the take holds a path to (keyedProjectPath): a path the take would
  // refuse is none to adopt, so no project is adopted again and again and left with no path.
  return keyedProjectPath(localAbsolutePath(model.pathOverrides[projectId])) || keyedProjectPath(discoveredPath);
}

/**
 * The project a Codex or Signal path belongs to, created on first sight.
 * @param {LiveModel} model
 * @param {string} projectPath
 * @param {string | null} fallbackId
 * @param {number} activity
 * @param {number} [totalBytes]
 * @returns {LiveProject | null}
 */
function ensureProjectForPath(model, projectPath, fallbackId, activity, totalBytes = 0) {
  // Security follow-up: canonicalProjectPath trims; trim here too so every later check sees the same path.
  if (typeof projectPath === 'string') projectPath = projectPath.trim();
  const key = canonicalProjectPath(projectPath);
  if (!key) return null;
  const id = projectIdForPath(model, projectPath, key, fallbackId);
  let project = model.projects.get(id);
  if (!project && stillForgotten(model, id, activity)) return null;
  const preferredPath = preferredProjectPath(model, id, projectPath);
  if (!project) {
    project = createProject(model, id, preferredPath, { lastActivity: activity, totalBytes, codexBytes: totalBytes });
  } else {
    if (activity > project.lastActivity) project.lastActivity = activity;
    // Security follow-up: only adopt a path that survived preferredProjectPath (never null).
    if (!project.path && preferredPath) adoptProjectPath(model, project, preferredPath);
  }
  // Security: the transcript's own folder confirms the project's, one just created or adopted
  // too; never preferredPath, which may be the backup's.
  confirmProjectPath(model, project, projectPath);
  model.projectPathIndex.set(key, id);
  model.pathIds[key] = id;
  return project;
}

module.exports = {
  createProject,
  adoptProjectPath,
  takeProjectPath,
  leadPathKey,
  announceProjectUpdated,
  restoreRememberedProjects,
  restoreProject,
  refreshProjectExistence,
  unconfirmedPath,
  confirmProjectPath,
  indexProjectPath,
  projectIdAtPath,
  projectIdForPath,
  pathlessClaudeId,
  preferredProjectPath,
  ensureProjectForPath,
};
