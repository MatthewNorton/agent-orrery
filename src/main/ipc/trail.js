// @ts-check
'use strict';

// The SHIP'S LOG's Export .md: the renderer names a project, and main asks where to save that
// project's whole log, words it as Markdown (trail/markdown.js) and writes the file itself.
// Security: the renderer sends a project id and nothing else, and gets back only the file's name or
// a failure code; main finds the project among those the window can see and writes only where the
// viewer chose in the system's own save dialog. One export runs at a time.
// And the log's recording level (trail/settings.js), which Settings reads and changes.

const path = require('path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { errorText } = require('../shared/values');
const { projectMarkdown } = require('../trail/markdown');
const { isTrailLevel } = require('../trail/settings');
const { plainObject } = require('../transcripts/fields');
const { EXPORT } = require('../trail/words');
const { isoDay } = require('../trail/plain');
const { createDialogFlight } = require('./dialog-flight');
const guards = require('./guards');

/**
 * @import { Failure, TrailExportFailureCode, TrailExportResult, TrailSettingsFailureCode, TrailSettingsResult }
 *   from '../../types/contract'
 */

const FILE_FILTERS = [{ name: 'Markdown', extensions: ['md'] }];
const NAME_CHARS = 60;

/**
 * The file name the dialog offers: ships-log-<name>-<day>.md, the name in letters, digits, dots,
 * dashes and underscores only. No name from outside reaches the dialog as it was written, and the
 * fixed words go first, so no name makes a Windows device name (`com1.a`, `nul`).
 * @param {unknown} name @param {number} now
 */
function exportFileName(name, now) {
  const safe = String(typeof name === 'string' ? name : '').replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-').slice(0, NAME_CHARS).replace(/^[-.]+|[-.]+$/g, '');
  return `ships-log-${safe || 'project'}-${isoDay(now)}.md`;
}

/** @param {Pick<typeof import('electron'), 'app' | 'dialog'>} [electron] */
function createTrailIpc(ctx, electron = require('electron'), now = Date.now) {
  const { app, dialog } = electron;
  const oneDialog = createDialogFlight();

  /** @param {TrailExportFailureCode} code @returns {Failure<TrailExportFailureCode>} */
  const failure = (code) => ({ ok: false, code });

  /**
   * What the file and its name call the project.
   * @param {{ id: string, name: string, path: string | null }} project
   * @returns {{ title: string | null, file: string }} title null: "a project"
   */
  function namesOf(project) {
    // Security: a project with no folder goes by its id, which for Claude Code spells a path, and
    // the home folder (the log's home-folder rule) by the account's name: neither is written. A
    // folder the rule cannot place (null: not in canonical form) is not named either.
    const atHome = project.path ? ctx.tracker.trail.atHome(project.path) : null;
    if (atHome === null || project.name === project.id) return { title: null, file: 'project' };
    if (atHome) return { title: 'Home folder', file: 'home-folder' };
    return { title: project.name, file: project.name };
  }

  /** The displayed project and the live id its log uses, including during replay. @param {unknown} projectId */
  function visibleTrail(projectId) {
    if (!guards.validProjectId(projectId) || !ctx.tracker || !ctx.replay) return null;
    const project = ctx.replay.visibleProject(projectId);
    const source = ctx.activeSource || ctx.tracker;
    const trailId = project ? ctx.tracker.trailProjectId(project, source === ctx.tracker) : null;
    return trailId === null ? null : { project, source, trailId };
  }

  /** @param {unknown} request @returns {import('../../types/contract').OrbitalHistory | null} */
  function orbitalHistory(request) {
    // Security: au:system guards the frame. Accept exactly a visible project and an opaque panel id.
    if (!plainObject(request) || Object.keys(request).length !== 2 || !Object.hasOwn(request, 'projectId') ||
      !Object.hasOwn(request, 'sessionId') || typeof request.sessionId !== 'string' || !/^[a-f0-9]{16}$/.test(request.sessionId)) return null;
    const visible = visibleTrail(request.projectId);
    return visible ? ctx.tracker.trail.orbitalHistory(visible.trailId, request.sessionId) : null;
  }

  /** What to export, or why there is nothing. Words nothing. @param {unknown} projectId */
  function targetOf(projectId) {
    const visible = visibleTrail(projectId);
    if (!visible) return failure('UNKNOWN_PROJECT');
    const { project, source, trailId } = visible;
    const holds = ctx.tracker.trail.holds(trailId);
    if (holds === null) return failure('WRITE_FAILED');
    return holds ? { source, trailId, ...namesOf(project) } : failure('EMPTY');
  }

  /** @returns {Promise<TrailExportResult>} */
  async function handleTrailExport(event, projectId) {
    // Security: only the app's own page asks, and one export at a time.
    if (!guards.trustedMainFrame(ctx, event)) return failure('INVALID');
    return oneDialog(async () => {
      try {
        const target = targetOf(projectId);
        if ('code' in target) return target;
        const selection = await dialog.showSaveDialog(ctx.win, {
          title: "Export the ship's log",
          defaultPath: path.join(app.getPath('documents'), exportFileName(target.file, now())),
          filters: FILE_FILTERS,
          // Linux asks before writing over a file only when told to.
          properties: ['showOverwriteConfirmation'],
        });
        if (selection.canceled || !selection.filePath) return failure('CANCELED');
        // The log as it is now, of the project found then: the window may have moved to another
        // source, or the project been forgotten, while the dialog was open.
        if ((ctx.activeSource || ctx.tracker) !== target.source || !ctx.tracker.projects.has(target.trailId)) {
          return failure('UNKNOWN_PROJECT');
        }
        const log = ctx.tracker.trail.view(target.trailId, ctx.tracker.trailRunning(), EXPORT);
        if (!log) return failure('WRITE_FAILED');
        const text = projectMarkdown(log, { project: target.title, now: now() });
        if (text === null) return failure('EMPTY');
        writeFileAtomic(selection.filePath, text);
        // Security: the file's name only; the window never learns where it was saved.
        return { ok: true, name: path.basename(selection.filePath) };
      } catch (error) {
        // Main's console only: the window gets the code.
        console.warn(`[trail] export failed: ${errorText(error)}`);
        return failure('WRITE_FAILED');
      }
    }, () => failure('BUSY'));
  }

  /**
   * No change: the level held. A change: saved, then applied (trail/log.js setLevel).
   * @param {unknown} change
   * @returns {TrailSettingsResult}
   */
  function handleTrailSettings(event, change) {
    /** @param {TrailSettingsFailureCode} code @returns {Failure<TrailSettingsFailureCode>} */
    const refused = (code) => ({ ok: false, code });
    // Security: only the app's own page asks, and a change is exactly { level: 1 | 2 }, its one own
    // field, so nothing else the page sends is read or saved.
    if (!guards.trustedMainFrame(ctx, event)) return refused('INVALID');
    let level;
    if (change !== undefined) {
      if (!plainObject(change) || Object.keys(change).join() !== 'level' || !isTrailLevel(change.level)) return refused('INVALID');
      level = change.level;
    }
    if (!ctx.tracker) return refused('UNAVAILABLE');
    try {
      const held = ctx.tracker.trailLevel(level);
      return held === null ? { ok: true } : { ok: true, level: held };
    } catch (error) {
      // Main's console only: the window gets the code.
      console.warn(`[trail] the log's settings could not be saved: ${errorText(error)}`);
      return refused('WRITE_FAILED');
    }
  }

  return { handleTrailExport, handleTrailSettings, orbitalHistory };
}

module.exports = { createTrailIpc, exportFileName };
