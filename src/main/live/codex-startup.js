// @ts-check
'use strict';

// What the startup scan of Codex rollouts (live/codex-source.js) could not see: rollouts it could
// not read, and folders it could not list. A rollout that was on disk then gets, when a scan first
// reads it, the tail startup would have given it.

const { relativeInside } = require('../path-safety');
const { fileLeaf } = require('../transcripts/fields');
const { codexRolloutV7Id } = require('../transcripts/codex');

/** @import { CodexOwnMeta, LiveModel } from '../../types/live-model' */
/** @typedef {ReturnType<typeof import('../transcripts/codex').codexRolloutName>} RolloutName */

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
 * A mark is kept by the rollout's file name when the name carries its id, folded as rollout keys
 * fold it, so it follows the rollout when it moves between session folders before a scan reads it.
 * A name with no id may be another rollout's in another folder, so its mark is kept by its path.
 * @param {string} fp
 * @param {RolloutName} name fp's name, as codexRolloutName reads it
 */
const markKey = (fp, name) => (name.sessionId ? fileLeaf(fp).toLowerCase() : fp);

/**
 * For a rollout a scan cannot read: marks it when the startup scan could not see it, because this
 * is that scan, which listed it (listed), or because it lies under a folder that scan could not
 * list (underUnlisted), with its size at startup when the stat (st) said; a rollout already marked
 * by its key keeps its mark, which now names this path.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {RolloutName} name
 * @param {boolean} listed
 * @param {boolean} underUnlisted
 * @param {import('fs').Stats | null} st
 */
function noteUnread(model, fp, name, listed, underUnlisted, st) {
  const marks = model.codexUnreadAtStartup;
  if (!listed && !underUnlisted && !marks.size) return;
  const key = markKey(fp, name);
  const mark = marks.get(key);
  if (mark) mark.file = fp;
  else if (listed || underUnlisted) marks.set(key, { file: fp, listed, size: listed && st ? st.size : null });
}

/**
 * Where a new tail of a rollout a scan has read starts: at its end at startup; for one the startup
 * scan listed but could not read, where it ended then when the stat said and it is no shorter now,
 * else at its end; for one under a folder it could not list (a later scan marked it, or
 * underUnlisted), at its end unless it was made after the startup scan and no later than now
 * (madeAt), so it was not there then; else null, to read it from zero. Forgets the rollout's mark from the startup scan.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {RolloutName} name
 * @param {import('fs').Stats} st
 * @param {CodexOwnMeta | null} meta
 * @param {boolean} isStartup
 * @param {boolean} underUnlisted
 * @returns {number | null}
 */
function startOffset(model, fp, name, st, meta, isStartup, underUnlisted) {
  const marks = model.codexUnreadAtStartup;
  // No mark to find in the usual case, so the name is not folded into a key for nothing. (A mark
  // kept by name whose rollout was deleted unread stays until restart; names are folded till then.)
  const key = marks.size ? markKey(fp, name) : null;
  const mark = key === null ? undefined : marks.get(key);
  if (mark && key !== null) marks.delete(key);
  if (isStartup) return st.size;
  if (mark && mark.listed) return Math.min(mark.size ?? st.size, st.size);
  if (!mark && !underUnlisted) return null;
  const made = madeAt(fp, meta);
  // A time ahead of this clock says nothing of when the rollout was made: taken as there at startup.
  return made > model.codexStartedAt && made <= Date.now() ? null : st.size;
}

/**
 * When a rollout was made, as it says: the time in its own UUIDv7 id when its name carries one (the
 * last id of the name, a later rollout's own and not its thread's), else its session_meta's time,
 * which for a later rollout may be its thread's; 0 when it gives neither. This is when Codex made
 * the id, which may be before it wrote the file: a rollout whose id predates the startup scan is
 * taken as on disk then.
 * @param {string} fp
 * @param {CodexOwnMeta | null} meta
 * @returns {number}
 */
function madeAt(fp, meta) {
  const own = codexRolloutV7Id(fp);
  return own ? own.madeAt : meta ? meta.timestamp : 0;
}

/**
 * After a later scan: forgets the marks kept by a path that is gone, and the folders it listed. A
 * folder is listed once neither it nor a folder above it is unlisted; the folders under it that
 * the scan could not list then take its place. One that is gone counts as listed.
 * @param {LiveModel} model
 * @param {string[]} unlisted the folders this scan could not list
 * @param {(fp: string) => boolean} gone
 */
function forgetSeen(model, unlisted, gone) {
  // A mark kept by its path (its key is its file) goes with that path: a new file there would be
  // another rollout. One kept by its name stays until a scan reads its rollout or the app restarts:
  // it is one small entry per rollout the startup scan could not read, and its rollout may be at a
  // path this scan could not see. If that rollout was deleted, the mark is never used.
  for (const [key, mark] of model.codexUnreadAtStartup) {
    if (key === mark.file && gone(mark.file)) model.codexUnreadAtStartup.delete(key);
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
