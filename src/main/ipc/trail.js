// @ts-check
'use strict';

// The SHIP'S LOG's Export .md: the renderer names a project, and main words that project's whole
// log as Markdown (trail/markdown.js), asks where to save it and writes the file itself.
// Security: the renderer sends a project id and nothing else, and gets back only the file's name or
// a failure code; main finds the project among those the window can see and writes only where the
// viewer chose in the system's own save dialog. One export runs at a time.

const path = require('path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { projectMarkdown } = require('../trail/markdown');
const { EXPORT, isoDay } = require('../trail/words');
const guards = require('./guards');

/** @import { Failure, TrailExportFailureCode, TrailExportResult } from '../../types/contract' */

const FILE_FILTERS = [{ name: 'Markdown', extensions: ['md'] }];
const NAME_CHARS = 60;

/**
 * The file name the dialog offers: the project's name in letters, digits, dots, dashes and
 * underscores only, then the day. No name from outside reaches the dialog as it was written.
 * @param {unknown} name @param {number} now
 */
function exportFileName(name, now) {
  const safe = String(typeof name === 'string' ? name : '').replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-').slice(0, NAME_CHARS).replace(/^[-.]+|[-.]+$/g, '');
  return `${safe || 'project'}-ships-log-${isoDay(now)}.md`;
}

/** @param {Pick<typeof import('electron'), 'app' | 'dialog'>} [electron] */
function createTrailIpc(ctx, electron = require('electron'), now = Date.now) {
  const { app, dialog } = electron;
  let exporting = false;

  /** @param {TrailExportFailureCode} code @returns {Failure<TrailExportFailureCode>} */
  const failure = (code) => ({ ok: false, code });

  /**
   * The project's whole log as Markdown, from the project the window shows under `projectId` (LIVE
   * or history), or why there is none.
   * @param {unknown} projectId
   * @returns {{ text: string, name: string } | Failure<TrailExportFailureCode>}
   */
  function markdownOf(projectId) {
    if (!guards.validProjectId(projectId) || !ctx.tracker || !ctx.replay) return failure('UNKNOWN_PROJECT');
    const project = ctx.replay.visibleProject(projectId);
    const live = (ctx.activeSource || ctx.tracker) === ctx.tracker;
    if (!project || ctx.tracker.trailProjectId(project, live) === null) return failure('UNKNOWN_PROJECT');
    const log = ctx.tracker.trailView(project, live, EXPORT);
    if (!log) return failure('WRITE_FAILED');
    const text = projectMarkdown(log, { project: project.name, now: now() });
    return text === null ? failure('EMPTY') : { text, name: project.name };
  }

  /** @returns {Promise<TrailExportResult>} */
  async function handleTrailExport(event, projectId) {
    // Security: only the app's own page asks, and one export at a time.
    if (!guards.trustedMainFrame(ctx, event)) return failure('INVALID');
    if (exporting) return failure('BUSY');
    exporting = true;
    try {
      const first = markdownOf(projectId);
      if ('code' in first) return first;
      const selection = await dialog.showSaveDialog(ctx.win, {
        title: "Export the ship's log",
        defaultPath: path.join(app.getPath('documents'), exportFileName(first.name, now())),
        filters: FILE_FILTERS,
      });
      if (selection.canceled || !selection.filePath) return failure('CANCELED');
      // The log as it is now: it may have grown, or the project been forgotten, while the dialog was open.
      const latest = markdownOf(projectId);
      if ('code' in latest) return latest;
      writeFileAtomic(selection.filePath, latest.text);
      // Security: the file's name only; the window never learns where it was saved.
      return { ok: true, name: path.basename(selection.filePath) };
    } catch {
      return failure('WRITE_FAILED');
    } finally {
      exporting = false;
    }
  }

  return { handleTrailExport };
}

module.exports = { createTrailIpc, exportFileName };
