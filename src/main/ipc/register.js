// @ts-check
'use strict';

const { isLocalDirectory } = require('../path-safety');
const { githubIdentity } = require('../vcs-status/collector');
const { isPlanetSegment } = require('../build-buckets');
const guards = require('./guards');

/** @import { OpenExternalResult } from '../../types/contract' */

/** @param {Pick<typeof import('electron'), 'ipcMain' | 'shell'>} [electron] */
function registerIpc(ctx, handlers, electron = require('electron')) {
  const { ipcMain, shell } = electron;
  const trustedMainFrame = (event) => guards.trustedMainFrame(ctx, event);
  const { visibleSnapshot, visibleSystem, visibleProject, handleReplayCommand } = handlers.replay;
  const { handleOpenTerminal } = handlers.terminal;
  const { handleTasksGet, handleTaskAdd, handleTaskSetDone, handleTaskRemove } = handlers.tasks;
  const {
    handleRootTasksGet, handleRootTaskCreate, handleRootTaskRemove, handleRootTaskAssign, handleRootTaskRetry,
  } = handlers.rootTasks;
  const {
    handleProjectPathsScan, handleProjectPathLocate, handleProjectPathApply, handleProjectForget,
    handleProjectForgetMany, handleProjectAdd,
  } = handlers.projectPaths;
  const { handleUniverseExport, handleUniverseImport } = handlers.backup;
  const { handleTrailExport, handleTrailSettings, orbitalHistory } = handlers.trail;

  ipcMain.handle('au:snapshot', (event) => (trustedMainFrame(event) ? visibleSnapshot() : null));
  ipcMain.handle('au:open-external', /** @returns {Promise<OpenExternalResult>} */ async (event, url) => {
    if (!trustedMainFrame(event)) return { ok: false, code: 'INVALID_URL' };
    const repository = githubIdentity(url);
    if (!repository) return { ok: false, code: 'INVALID_URL' };
    try {
      await shell.openExternal(repository.url);
      return { ok: true };
    } catch {
      return { ok: false, code: 'OPEN_FAILED' };
    }
  });
  ipcMain.handle('au:system', (event, request) => {
    if (!trustedMainFrame(event)) return null;
    return typeof request === 'string' ? visibleSystem(request) : orbitalHistory(request);
  });
  ipcMain.handle('au:planet', (event, id, name) => {
    // Security: a planet is named by one plain path segment, so LIVE and history get no other.
    if (!trustedMainFrame(event) || typeof id !== 'string' || !isPlanetSegment(name)) return null;
    return (ctx.activeSource || ctx.tracker).getPlanet(id, name);
  });
  ipcMain.handle('au:replay', (event, command) => (
    trustedMainFrame(event) ? handleReplayCommand(command) : null
  ));
  ipcMain.handle('au:open-terminal', (event, projectId) => handleOpenTerminal(event, projectId));
  ipcMain.handle('au:tasks-get', (event, projectId) => handleTasksGet(event, projectId));
  ipcMain.handle('au:task-add', (event, projectId, text) => handleTaskAdd(event, projectId, text));
  ipcMain.handle('au:task-set-done', (event, projectId, request) => (
    handleTaskSetDone(event, projectId, request)
  ));
  ipcMain.handle('au:task-remove', (event, projectId, request) => (
    handleTaskRemove(event, projectId, request)
  ));
  ipcMain.handle('au:root-tasks-get', (event) => handleRootTasksGet(event));
  ipcMain.handle('au:root-task-create', (event, text) => handleRootTaskCreate(event, text));
  ipcMain.handle('au:root-task-remove', (event, taskId) => handleRootTaskRemove(event, taskId));
  ipcMain.handle('au:root-task-assign', (event, taskId, projectId) => (
    handleRootTaskAssign(event, taskId, projectId)
  ));
  ipcMain.handle('au:root-task-retry', (event, taskId) => handleRootTaskRetry(event, taskId));
  ipcMain.handle('au:project-paths-scan', (event) => handleProjectPathsScan(event));
  ipcMain.handle('au:project-path-locate', (event, projectId) => handleProjectPathLocate(event, projectId));
  ipcMain.handle('au:project-path-apply', (event, projectId, token) => (
    handleProjectPathApply(event, projectId, token)
  ));
  ipcMain.handle('au:project-forget', (event, projectId) => handleProjectForget(event, projectId));
  ipcMain.handle('au:project-forget-many', (event, projectIds) => handleProjectForgetMany(event, projectIds));
  ipcMain.handle('au:project-add', (event) => handleProjectAdd(event));
  ipcMain.handle('au:universe-export', (event) => handleUniverseExport(event));
  ipcMain.handle('au:universe-import', (event) => handleUniverseImport(event));
  // Security: the ship's log's export takes a project id only; ipc/trail.js guards the frame and
  // writes where the viewer chose in the save dialog.
  ipcMain.handle('au:trail-export', (event, projectId) => handleTrailExport(event, projectId));
  // Security: the log's recording level takes no argument or exactly { level: 1 | 2 }; ipc/trail.js
  // guards the frame and the shape.
  ipcMain.handle('au:trail-settings', (event, change) => handleTrailSettings(event, change));
  ipcMain.handle('au:open', (event, id) => {
    if (!trustedMainFrame(event)) return '';
    const p = visibleProject(id);
    if (ctx.flags.polishTest || ctx.flags.providerTest || ctx.flags.historyTest || ctx.flags.controlTest) {
      ctx.harness.openedProjects.push(id);
      return '';
    }
    // Security: `exists` can be a scan old, or set by any source. The shell gets only a path
    // spelled local whose lstat walk, each link read and its target checked, ends at a folder at
    // the time of the click (isLocalDirectory), and the file manager shows it rather than opens
    // it (showItemInFolder), so a folder macOS takes as a package is shown, never run.
    if (p && p.exists && isLocalDirectory(p.path)) shell.showItemInFolder(p.path);
    return '';
  });
}

module.exports = { registerIpc };
