// @ts-check
'use strict';

// What the startup scan of Codex rollouts (live/codex-source.js) could not see: rollouts it could
// not read, and folders it could not list. A rollout that was on disk then gets, when a scan first
// reads it, the tail startup would have given it.

const { relativeInside } = require('../path-safety');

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
 * Marks a rollout the startup scan could not read, or one under a folder it could not list that a
 * later scan cannot read either, with its size at startup when the stat said.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {number | null} sizeThen
 */
function noteUnread(model, fp, sizeThen) {
  model.codexUnreadAtStartup.set(fp, sizeThen);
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
  const marked = model.codexUnreadAtStartup.has(fp);
  const sizeThen = model.codexUnreadAtStartup.get(fp) ?? null;
  model.codexUnreadAtStartup.delete(fp);
  if (isStartup) return st.size;
  if (sizeThen !== null) return Math.min(sizeThen, st.size);
  if (!marked && !underUnlisted) return null;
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
  for (const fp of model.codexUnreadAtStartup.keys()) {
    if (gone(fp)) model.codexUnreadAtStartup.delete(fp);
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
