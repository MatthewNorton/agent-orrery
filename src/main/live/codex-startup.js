// @ts-check
'use strict';

// What the startup scan of Codex rollouts (live/codex-source.js) could not see: rollouts it could
// not read, and folders it could not list. A rollout that was on disk then gets, when a scan first
// reads it, the tail startup would have given it.

const { relativeInside } = require('../path-safety');
const { fileLeaf } = require('../transcripts/fields');

/** @import { CodexOwnMeta, LiveModel } from '../../types/live-model' */

/**
 * @param {Iterable<string>} dirs
 * @param {string} fp
 * @returns {boolean} fp lies under one of the folders
 */
function underAny(dirs, fp) {
  for (const dir of dirs) if (relativeInside(dir, fp) !== null) return true;
  return false;
}

/**
 * The startup scan notes when it ran and the folders it could not list.
 * @param {LiveModel} model
 * @param {number} now
 * @param {string[]} unlisted
 */
function noteStartup(model, now, unlisted) {
  model.codexStartedAt = now;
  for (const dir of unlisted) model.codexUnlistedAtStartup.add(dir);
}

/**
 * A mark is kept by the rollout's file name, folded as rollout keys fold it, so it follows the
 * rollout when it moves between session folders before a scan reads it.
 * @param {string} fp
 */
const markKey = (fp) => fileLeaf(fp).toLowerCase();

/**
 * For a rollout a scan cannot read: marks it when the startup scan could not see it (seen), with
 * its size at startup when the stat said; a rollout already marked by its name keeps its mark,
 * which now names this path.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {boolean} seen
 * @param {number | null} sizeThen
 */
function noteUnread(model, fp, seen, sizeThen) {
  const mark = model.codexUnreadAtStartup.get(markKey(fp));
  if (mark) mark.file = fp;
  else if (seen) model.codexUnreadAtStartup.set(markKey(fp), { file: fp, size: sizeThen });
}

/**
 * Where a new tail of a rollout a scan has read starts: at its end at startup; for one the startup
 * scan could not read, where it ended then when the stat said and it is no shorter now; for one it
 * could not read with no size, or under a folder it could not list (underUnlisted), at its end
 * unless the rollout's own time is past the startup scan, so it was not there then; else null, to
 * read it from zero. Forgets the rollout's mark from the startup scan.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {import('fs').Stats} st
 * @param {CodexOwnMeta | null} meta
 * @param {boolean} isStartup
 * @param {boolean} underUnlisted
 * @returns {number | null}
 */
function startOffset(model, fp, st, meta, isStartup, underUnlisted) {
  const mark = model.codexUnreadAtStartup.get(markKey(fp));
  model.codexUnreadAtStartup.delete(markKey(fp));
  if (isStartup) return st.size;
  if (mark && mark.size !== null) return Math.min(mark.size, st.size);
  if (!mark && !underUnlisted) return null;
  return meta && meta.timestamp > model.codexStartedAt ? null : st.size;
}

/**
 * After a later scan: forgets the marks of rollouts that are gone, and the folders it listed. A
 * folder is listed once neither it nor a folder above it is unlisted; the folders under it that
 * the scan could not list then take its place. One that is gone counts as listed.
 * @param {LiveModel} model
 * @param {string[]} unlisted the folders this scan could not list
 * @param {(fp: string) => boolean} gone
 */
function forgetSeen(model, unlisted, gone) {
  // A mark's file is the last a scan found its rollout at, so one that is gone has no candidate of
  // that name.
  for (const [key, mark] of model.codexUnreadAtStartup) {
    if (gone(mark.file)) model.codexUnreadAtStartup.delete(key);
  }
  for (const dir of model.codexUnlistedAtStartup) {
    if (unlisted.includes(dir) || underAny(unlisted, dir)) continue;
    model.codexUnlistedAtStartup.delete(dir);
    for (const below of unlisted) {
      if (relativeInside(dir, below) !== null) model.codexUnlistedAtStartup.add(below);
    }
  }
}

module.exports = { underAny, noteStartup, noteUnread, startOffset, forgetSeen };
