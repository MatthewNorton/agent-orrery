// @ts-check
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { scanProjectCandidates, isPathInside } = require('../project-paths');
const { isLocalDirectory, lookUpRealFolder } = require('../path-safety');
const { normalizedSpelling } = require('../path-rule');
const { projectHasShips } = require('../live/ships');
const guards = require('./guards');
const { validProjectId } = guards;

/**
 * @import { Failure, ProjectForgetResult, ProjectPathFailureCode, ProjectPathRecoveryResult,
 *   ProjectPathsScanResult } from '../../types/contract'
 */

/** @param {Pick<typeof import('electron'), 'app' | 'dialog'>} [electron] */
function createProjectPathsIpc(ctx, electron = require('electron')) {
  const { app, dialog } = electron;
  let projectPathDialogInFlight = false;
  let projectPathScanAbort = null;
  const projectPathCandidates = new Map();
  const PROJECT_PATH_CANDIDATE_TTL_MS = 10 * 60 * 1000;
  const trustedMainFrame = (event) => guards.trustedMainFrame(ctx, event);

  /** @returns {Failure<ProjectPathFailureCode>} */
  function projectPathFailure(code) {
    const allowed = new Set([
      'INVALID', 'REPLAY', 'BUSY', 'NOT_FOUND', 'NOT_MISSING',
      'IN_USE', 'EXPIRED', 'ACTIVE', 'FAILED',
    ]);
    return { ok: false, code: allowed.has(code) ? code : 'FAILED' };
  }

  function projectPathRequestAllowed(event) {
    if (!trustedMainFrame(event)) return projectPathFailure('INVALID');
    if (!guards.showingLive(ctx)) return projectPathFailure('REPLAY');
    return null;
  }

  function missingLiveProject(projectId) {
    if (!validProjectId(projectId) || !ctx.tracker || !(ctx.tracker.projects instanceof Map)) return null;
    const project = ctx.tracker.projects.get(projectId);
    return project && project.exists === false ? project : null;
  }

  function nearestExistingDirectory(inputPath) {
    let candidate = typeof inputPath === 'string' && path.isAbsolute(inputPath)
      ? normalizedSpelling(inputPath) : null;
    // One walk's answers serve every ancestor: each folder is looked at once.
    const folders = new Map();
    while (candidate && path.isAbsolute(candidate)) {
      // Security: a missing project's path comes from a transcript. Each folder tried is looked at
      // by its links first (isLocalDirectory), so the walk passes over one that leads elsewhere.
      if (isLocalDirectory(candidate, { folders })) return candidate;
      const parent = path.dirname(candidate);
      if (parent === candidate) break;
      candidate = parent;
    }
    try {
      const documents = app.getPath('documents');
      if (documents && fs.statSync(documents).isDirectory()) return documents;
    } catch { /* dialog can choose its own default */ }
    return undefined;
  }

  // Security: a folder a backup gave and nothing has confirmed is not looked at, not even to start
  // the dialog along it (live/projects.js unconfirmedPath).
  function dialogStart(project) {
    return nearestExistingDirectory(ctx.tracker.hasUnconfirmedPath(project.id) ? null : project.path);
  }

  function currentMissingProjects() {
    if (!ctx.tracker || !(ctx.tracker.projects instanceof Map)) return [];
    return [...ctx.tracker.projects.values()]
      .filter((project) => project && project.exists === false)
      .sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0));
  }

  function pruneProjectPathCandidates() {
    const now = Date.now();
    for (const [token, candidate] of projectPathCandidates) {
      if (!candidate || candidate.expiresAt <= now) projectPathCandidates.delete(token);
    }
  }

  function revokeProjectPathCandidates(projectId) {
    for (const [token, candidate] of projectPathCandidates) {
      if (candidate && candidate.projectId === projectId) projectPathCandidates.delete(token);
    }
  }

  function sameFilesystemPath(left, right) {
    const a = path.normalize(left);
    const b = path.normalize(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  function pathRecoveryError(error) {
    return projectPathFailure(error && typeof error.code === 'string' ? error.code : 'FAILED');
  }

  /** @returns {Promise<ProjectPathsScanResult>} */
  async function handleProjectPathsScan(event) {
    const denied = projectPathRequestAllowed(event);
    if (denied) return denied;
    if (projectPathDialogInFlight) return projectPathFailure('BUSY');
    const projects = currentMissingProjects();
    if (projects.length === 0) {
      return { ok: true, canceled: false, root: null, directoriesVisited: 0, truncated: false, matches: [] };
    }

    projectPathDialogInFlight = true;
    try {
      const selection = await dialog.showOpenDialog(ctx.win, {
        title: 'Choose a folder to scan for moved projects',
        buttonLabel: 'Scan this folder',
        defaultPath: dialogStart(projects[0]),
        properties: ['openDirectory'],
      });
      if (selection.canceled || !selection.filePaths[0]) return { ok: true, canceled: true };
      const afterSelectionDenied = projectPathRequestAllowed(event);
      if (afterSelectionDenied) return afterSelectionDenied;

      projectPathScanAbort = new AbortController();
      const result = await scanProjectCandidates(selection.filePaths[0], projects, {
        signal: projectPathScanAbort.signal,
      });
      const afterScanDenied = projectPathRequestAllowed(event);
      if (afterScanDenied) return afterScanDenied;
      const stillMissing = new Set(currentMissingProjects().map((project) => project.id));
      const scanId = crypto.randomUUID();
      const expiresAt = Date.now() + PROJECT_PATH_CANDIDATE_TTL_MS;
      projectPathCandidates.clear();
      const matches = result.matches.filter((match) => stillMissing.has(match.projectId)).map((match) => ({
        projectId: match.projectId,
        candidates: match.candidates.map((candidatePath) => {
          const token = crypto.randomUUID();
          projectPathCandidates.set(token, {
            scanId,
            projectId: match.projectId,
            path: candidatePath,
            root: result.root,
            expiresAt,
          });
          return { token, path: candidatePath };
        }),
      }));
      return {
        ok: true,
        canceled: false,
        scanId,
        root: result.root,
        directoriesVisited: result.directoriesVisited,
        truncated: result.truncated,
        matches,
      };
    } catch (error) {
      return pathRecoveryError(error);
    } finally {
      projectPathScanAbort = null;
      projectPathDialogInFlight = false;
    }
  }

  /** @returns {Promise<ProjectPathRecoveryResult>} */
  async function handleProjectPathLocate(event, projectId) {
    const denied = projectPathRequestAllowed(event);
    if (denied) return denied;
    if (!validProjectId(projectId)) return projectPathFailure('INVALID');
    if (!ctx.tracker.projects.has(projectId)) return projectPathFailure('NOT_FOUND');
    const project = missingLiveProject(projectId);
    if (!project) return projectPathFailure('NOT_MISSING');
    if (projectPathDialogInFlight) return projectPathFailure('BUSY');

    projectPathDialogInFlight = true;
    try {
      const selection = await dialog.showOpenDialog(ctx.win, {
        title: `Locate ${project.name || 'project'}`,
        buttonLabel: 'Use this folder',
        defaultPath: dialogStart(project),
        properties: ['openDirectory'],
      });
      if (selection.canceled || !selection.filePaths[0]) return { ok: true, canceled: true };
      const afterSelectionDenied = projectPathRequestAllowed(event);
      if (afterSelectionDenied) return afterSelectionDenied;
      if (!ctx.tracker.projects.has(projectId)) return projectPathFailure('NOT_FOUND');
      if (!missingLiveProject(projectId)) return projectPathFailure('NOT_MISSING');
      const recovered = ctx.tracker.remapProjectPath(projectId, selection.filePaths[0]);
      revokeProjectPathCandidates(projectId);
      return { ok: true, canceled: false, project: recovered };
    } catch (error) {
      return pathRecoveryError(error);
    } finally {
      projectPathDialogInFlight = false;
    }
  }

  /** @returns {ProjectPathRecoveryResult} */
  function handleProjectPathApply(event, projectId, token) {
    const denied = projectPathRequestAllowed(event);
    if (denied) return denied;
    if (!validProjectId(projectId) || typeof token !== 'string' || !token || token.length > 128) {
      return projectPathFailure('INVALID');
    }
    if (!ctx.tracker.projects.has(projectId)) return projectPathFailure('NOT_FOUND');
    if (!missingLiveProject(projectId)) return projectPathFailure('NOT_MISSING');
    pruneProjectPathCandidates();
    const candidate = projectPathCandidates.get(token);
    if (!candidate || candidate.projectId !== projectId) return projectPathFailure('EXPIRED');

    try {
      // Security: a candidate can become a link in the ten minutes its token lives, so realpath
      // opens it, and the scan root above it, only once the links along it are read and their
      // targets checked, and the folder it answers must be local too (realLocalFolder).
      const { real: realCandidate, why } = lookUpRealFolder(candidate.path);
      if (!realCandidate) return projectPathFailure(why === 'absent' || why === 'unreadable' ? 'NOT_FOUND' : 'INVALID');
      const realRoot = path.normalize(fs.realpathSync.native(candidate.root));
      if (!sameFilesystemPath(realRoot, candidate.root) ||
          !sameFilesystemPath(realCandidate, candidate.path) || !isPathInside(realRoot, realCandidate)) {
        return projectPathFailure('INVALID');
      }
      const project = ctx.tracker.remapProjectPath(projectId, realCandidate);
      revokeProjectPathCandidates(projectId);
      return { ok: true, canceled: false, project };
    } catch (error) {
      return pathRecoveryError(error);
    }
  }

  /** @returns {Promise<ProjectForgetResult>} */
  async function handleProjectForget(event, projectId) {
    const denied = projectPathRequestAllowed(event);
    if (denied) return denied;
    if (!validProjectId(projectId)) return projectPathFailure('INVALID');
    const project = ctx.tracker.projects.get(projectId);
    if (!project) return projectPathFailure('NOT_FOUND');
    if (projectHasShips(ctx.tracker.ships, projectId)) return projectPathFailure('ACTIVE');
    if (projectPathDialogInFlight) return projectPathFailure('BUSY');

    projectPathDialogInFlight = true;
    try {
      // Main asks, so nothing but the user can drop a project's history.
      const { response } = await dialog.showMessageBox(ctx.win, {
        type: 'warning',
        buttons: ['Forget', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Forget project',
        message: `Forget ${project.name || 'this project'}?`,
        detail: 'It leaves the map with its build history. Its folder and transcripts stay where ' +
          'they are, and it comes back as a new system the next time an agent works there.',
      });
      if (response !== 0) return { ok: true, canceled: true };
      const afterConfirmDenied = projectPathRequestAllowed(event);
      if (afterConfirmDenied) return afterConfirmDenied;
      ctx.tracker.forgetProject(projectId);
      revokeProjectPathCandidates(projectId);
      return { ok: true, canceled: false, ...ctx.replay.restartStream() };
    } catch (error) {
      return pathRecoveryError(error);
    } finally {
      projectPathDialogInFlight = false;
    }
  }

  function reset() {
    if (projectPathScanAbort) projectPathScanAbort.abort();
    projectPathScanAbort = null;
    projectPathDialogInFlight = false;
    projectPathCandidates.clear();
  }

  return {
    handleProjectPathsScan,
    handleProjectPathLocate,
    handleProjectPathApply,
    handleProjectForget,
    revokeProjectPathCandidates,
    reset,
  };
}

module.exports = { createProjectPathsIpc };
