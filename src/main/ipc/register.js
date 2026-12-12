// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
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
  } = handlers.projectPaths;
  const { handleUniverseExport, handleUniverseImport } = handlers.backup;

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
  ipcMain.handle('au:system', (event, id) => (trustedMainFrame(event) ? visibleSystem(id) : null));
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
  ipcMain.handle('au:universe-export', (event) => handleUniverseExport(event));
  ipcMain.handle('au:universe-import', (event) => handleUniverseImport(event));
  ipcMain.handle('au:open', (event, id) => {
    if (!trustedMainFrame(event)) return '';
    const p = visibleProject(id);
    if (ctx.flags.polishTest || ctx.flags.providerTest || ctx.flags.historyTest || ctx.flags.controlTest) {
      ctx.harness.openedProjects.push(id);
      return '';
    }
    // Security: `exists` can be a scan old, or set by any source, and the shell opens a file by
    // its type, or runs it. The shell gets only a path spelled local whose lstat walk, each link
    // read and its target checked, ends at a folder at the time of the click (openableFolder).
    if (p && p.exists && openableFolder(p.path)) return shell.openPath(p.path);
    return '';
  });
}

// Endings of folders macOS takes as packages: applications, preference panes, screen savers,
// Automator workflows and actions, loadable bundles, plug-ins, installer packages, kernel
// extensions, Quick Look and Spotlight plug-ins, widgets. An app can declare more.
const MAC_PACKAGE = /\.(?:app|prefpane|saver|workflow|action|bundle|plugin|pkg|mpkg|kext|qlgenerator|mdimporter|wdgt)$/i;

/**
 * Whether Open Folder may hand a project path to the shell: a local folder now (isLocalDirectory),
 * and on macOS neither one with a package ending (MAC_PACKAGE) nor one laid out as a package
 * (holdsPackageContents): the shell launches or installs a package rather than shows it.
 * @param {unknown} value
 */
function openableFolder(value, platform = process.platform) {
  if (!isLocalDirectory(value)) return false;
  if (platform !== 'darwin') return true;
  try {
    const real = fs.realpathSync(/** @type {string} */ (value));
    // Security: a package by its ending, in any case, or by its layout, whatever its name.
    return !MAC_PACKAGE.test(path.basename(real)) && !holdsPackageContents(real);
  } catch {
    return false;
  }
}

/**
 * Whether a folder holds `Contents/Info.plist`, as a macOS package of any name does. No link is
 * followed: a `Contents` that is a link counts as holding it. A check that fails throws, and
 * openableFolder refuses the folder.
 * @param {string} folder
 */
function holdsPackageContents(folder) {
  const contents = fs.lstatSync(path.join(folder, 'Contents'), { throwIfNoEntry: false });
  if (!contents || !contents.isDirectory()) return Boolean(contents && contents.isSymbolicLink());
  return fs.lstatSync(path.join(folder, 'Contents', 'Info.plist'), { throwIfNoEntry: false }) !== undefined;
}

module.exports = { registerIpc, openableFolder };
