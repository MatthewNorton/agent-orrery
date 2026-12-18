// @ts-check
'use strict';

// Which projects are on the map, by the owner's hand (Settings dialog, project card): adding
// folders and forgetting projects, one or many. Built by project-paths.js, whose one dialog at a
// time and request checks these share.

const { projectHasShips } = require('../live/ships');
const { plainCut } = require('../shared/ids');
const { validProjectId } = require('./guards');

/**
 * @import { Failure, ProjectAddResult, ProjectForgetManyResult, ProjectForgetResult,
 *   ProjectForgetSkip, ProjectPathFailureCode } from '../../types/contract'
 */

// Bounds on what one call takes: ids to forget, folders to add, names the confirmation lists.
const MAX_FORGET_IDS = 10_000;
const MAX_ADD_FOLDERS = 256;
const MAX_LISTED_NAMES = 10;
const FORGET_DETAIL = 'Its folder and transcripts stay where they are, and it returns as a new ' +
  'system the next time an agent works there.';

/**
 * Security: a project's name as a native dialog shows it. A name comes from a transcript's folder
 * and can hold line breaks, bidi overrides and commas that would make a list read otherwise, so it
 * is one plain line (plainCut), as its id is when it has none.
 * @param {{ id: string, name?: string | null }} project
 * @param {string} fallback shown when neither leaves a character
 */
function dialogName(project, fallback) {
  return plainCut(project.name || '', 80) || plainCut(project.id, 80) || fallback;
}

/**
 * @typedef {object} RosterShared what project-paths.js lends
 * @property {(event: any) => Failure<ProjectPathFailureCode> | null} requestAllowed trusted frame, LIVE
 * @property {(code: string) => Failure<ProjectPathFailureCode>} failure
 * @property {<T>(run: () => Promise<T>) => Promise<T | Failure<ProjectPathFailureCode>>} oneDialog
 *   holds the one dialog slot while `run` settles: BUSY while another holds it, a throw its code
 * @property {(projectId: string) => void} revoke drops a project's scan tokens
 * @property {(project: { id: string, path: string | null } | null, beside?: boolean) => string | undefined} dialogStart
 *   where a dialog opens along a project's folder, never one a backup gave and nothing confirmed
 */

/**
 * @param {any} ctx
 * @param {Pick<typeof import('electron'), 'dialog'>['dialog']} dialog
 * @param {RosterShared} shared
 */
function createProjectRosterIpc(ctx, dialog, shared) {
  const { requestAllowed, failure, oneDialog, revoke, dialogStart } = shared;

  /**
   * Main asks, so nothing but the user can drop a project's history, and only that of a project the
   * confirmation asked about. Enter cancels.
   * @returns {Promise<boolean>} whether the user chose Forget
   */
  async function confirmForget(title, message, detail) {
    const { response } = await dialog.showMessageBox(ctx.win, {
      type: 'warning',
      buttons: ['Forget', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title,
      message,
      detail,
    });
    return response === 0;
  }

  /** @returns {Promise<ProjectForgetResult>} */
  async function handleProjectForget(event, projectId) {
    const denied = requestAllowed(event);
    if (denied) return denied;
    if (!validProjectId(projectId)) return failure('INVALID');
    const project = ctx.tracker.projects.get(projectId);
    if (!project) return failure('NOT_FOUND');
    if (projectHasShips(ctx.tracker.ships, projectId)) return failure('ACTIVE');
    return oneDialog(async () => {
      const confirmed = await confirmForget('Forget project', `Forget ${dialogName(project, 'this project')}?`,
        `This removes it and its build history from the map. ${FORGET_DETAIL}`);
      if (!confirmed) return { ok: true, canceled: true };
      const afterConfirmDenied = requestAllowed(event);
      if (afterConfirmDenied) return afterConfirmDenied;
      ctx.tracker.forgetProject(projectId);
      revoke(projectId);
      return { ok: true, canceled: false, ...ctx.replay.restartStream() };
    });
  }

  /**
   * The missing projects among `ids` that can be forgotten now, and why each other one can't.
   * @param {string[]} ids
   */
  function forgettableMissing(ids) {
    const projects = [];
    /** @type {ProjectForgetSkip[]} */
    const skipped = [];
    for (const projectId of ids) {
      const project = ctx.tracker.projects.get(projectId);
      const code = !project ? 'NOT_FOUND'
        : project.exists !== false ? 'NOT_MISSING'
          : projectHasShips(ctx.tracker.ships, projectId) ? 'ACTIVE' : null;
      if (code) skipped.push({ projectId, code });
      else projects.push(project);
    }
    return { projects, skipped };
  }

  /**
   * Forgets missing projects (the Settings dialog's Forget selected), after one confirmation
   * and in one save. A project that is gone, no longer missing or has an agent at work is
   * skipped; with none left nothing is asked or forgotten, and `skipped` says why.
   * @returns {Promise<ProjectForgetManyResult>}
   */
  async function handleProjectForgetMany(event, projectIds) {
    const denied = requestAllowed(event);
    if (denied) return denied;
    // Security: Array.from reads a hole as undefined, which fails the check; `every` skips holes.
    if (!Array.isArray(projectIds) || projectIds.length === 0 || projectIds.length > MAX_FORGET_IDS ||
        !Array.from(projectIds).every(validProjectId)) {
      return failure('INVALID');
    }
    const noneLeft = (skipped) => ({ ok: true, canceled: false, forgotten: 0, skipped });
    const before = forgettableMissing([...new Set(projectIds)]);
    if (before.projects.length === 0) return noneLeft(before.skipped);
    return oneDialog(async () => {
      const names = before.projects.map((project) => dialogName(project, 'a project'));
      const listed = names.slice(0, MAX_LISTED_NAMES).join('\n') +
        (names.length > MAX_LISTED_NAMES ? `\nand ${names.length - MAX_LISTED_NAMES} more` : '');
      const confirmed = await confirmForget('Forget projects',
        names.length === 1 ? `Forget ${names[0]}?` : `Forget ${names.length} missing projects?`,
        `${listed}\n\nThis removes each one and its build history from the map. ${FORGET_DETAIL}`);
      if (!confirmed) return { ok: true, canceled: true };
      const afterConfirmDenied = requestAllowed(event);
      if (afterConfirmDenied) return afterConfirmDenied;
      // Security: the map may have moved on while the dialog was open. Only the projects the
      // confirmation asked about (ten by name, the rest by count) are looked at again, so the
      // look can drop one and never add one.
      const after = forgettableMissing(before.projects.map((project) => project.id));
      const skipped = [...before.skipped, ...after.skipped];
      if (after.projects.length === 0) return noneLeft(skipped);
      const forgotten = after.projects.map((project) => project.id);
      ctx.tracker.forgetProjects(forgotten);
      for (const projectId of forgotten) revoke(projectId);
      return {
        ok: true, canceled: false, forgotten: forgotten.length, skipped,
        ...ctx.replay.restartStream(),
      };
    });
  }

  /**
   * Puts the folders the user picks on the map as new projects, in one save; a folder that
   * can't be added is skipped with its code. The picker opens beside the most recently active
   * project's folder (dialogStart).
   * @returns {Promise<ProjectAddResult>}
   */
  async function handleProjectAdd(event) {
    const denied = requestAllowed(event);
    if (denied) return denied;
    return oneDialog(async () => {
      let recent = null;
      for (const project of ctx.tracker.projects.values()) {
        if (!project || project.exists !== true || typeof project.path !== 'string') continue;
        if (!recent || (project.lastActivity || 0) > (recent.lastActivity || 0)) recent = project;
      }
      const selection = await dialog.showOpenDialog(ctx.win, {
        title: 'Add project folders',
        buttonLabel: 'Add to map',
        defaultPath: dialogStart(recent, true),
        properties: ['openDirectory', 'multiSelections'],
      });
      if (selection.canceled || selection.filePaths.length === 0) return { ok: true, canceled: true };
      const afterSelectionDenied = requestAllowed(event);
      if (afterSelectionDenied) return afterSelectionDenied;
      if (selection.filePaths.length > MAX_ADD_FOLDERS) return failure('TOO_MANY');
      const { added, skipped, joined } = ctx.tracker.addProjectFolders(selection.filePaths);
      return { ok: true, canceled: false, added, skipped, joined };
    });
  }

  return { handleProjectForget, handleProjectForgetMany, handleProjectAdd };
}

module.exports = { MAX_FORGET_IDS, MAX_ADD_FOLDERS, createProjectRosterIpc, dialogName };
