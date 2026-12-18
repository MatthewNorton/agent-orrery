// @ts-check
'use strict';

// The ship's log's folder, <state folder>/trail/, as trail/disk.js uses it: whether it is the
// log's own plain folder now, and deleting or setting aside a file in it, or its every day file and
// the forget record when the log starts over.
// Security: lstat must find a plain folder, and its real path must be the state folder's own
// `trail`: on Windows lstat answers a folder for a junction it cannot read as a link (one whose
// target is spelled by volume id, path-safety.js says), which would lead elsewhere. Anything else
// in its place keeps the log in memory for the run; a folder swapped for a link between this check
// and a write is written, renamed or deleted through, which takes a process already writing in the
// app's state folder. Only names the log makes are used (trail/disk.js): a file is deleted only
// when lstat finds a plain file, and set aside by rename, never over a name taken but the forget
// record's one copy.

const fs = require('node:fs');
const path = require('node:path');
const { exactName } = require('../path-safety');
const { codeOf } = require('../shared/values');
const { dayStart } = require('./crumbs');
const { CUTOFFS_FILE } = require('./cutoffs');

// A file set aside takes the first free name of these; DAY_FILE matches each, as its group 2.
const ASIDE = ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9'];
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json(\.unreadable(?:-[2-9])?)?$/;

/** Security: a name the log gives a day file or its set-aside copy, of a real day. @param {string} name */
function dayName(name) {
  const match = DAY_FILE.exec(name);
  return match && !Number.isNaN(dayStart(match[1])) ? match : null;
}

/**
 * @param {string} dir
 * @param {{ fsImpl?: typeof fs, log: (message: string) => void }} options
 */
function createTrailFolder(dir, { fsImpl = fs, log }) {
  // Windows names a folder in any case; elsewhere the real path must match as spelled.
  const fold = process.platform === 'win32' ? (/** @type {string} */ at) => at.toLowerCase() : (/** @type {string} */ at) => at;
  /** The real path as the bytes the disk holds (exactName); throws what realpath throws. @param {string} at */
  const realOf = (at) => exactName(fsImpl.realpathSync.native(at, { encoding: 'buffer' }));

  /** @returns {'folder' | 'absent' | 'other' | { code: string }} */
  function check() {
    try {
      const st = fsImpl.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return 'other';
      const real = realOf(dir);
      const state = realOf(path.dirname(dir));
      return real !== null && state !== null && fold(real) === fold(path.join(state, path.basename(dir))) ? 'folder' : 'other';
    } catch (error) {
      return codeOf(error) === 'ENOENT' ? 'absent' : { code: codeOf(error) };
    }
  }

  /** Deletes a file of the folder only when lstat finds a plain file; throws what fails but a missing file. @param {string} name */
  function unlinkPlain(name) {
    const file = path.join(dir, name);
    try {
      if (fsImpl.lstatSync(file).isFile()) fsImpl.unlinkSync(file);
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
  }

  /** @param {string} name @returns {boolean} whether it is gone */
  function remove(name) {
    try {
      unlinkPlain(name);
      return true;
    } catch (error) {
      log(`a file of the log could not be deleted (${codeOf(error)})`);
      return false;
    }
  }

  /** @param {string} file */
  function taken(file) {
    try { fsImpl.lstatSync(file); return true; } catch (error) { return codeOf(error) !== 'ENOENT'; }
  }

  /**
   * Renames a file of the folder to the first free `.unreadable` name; with `replace`, to
   * `.unreadable` over the copy set aside before.
   * @param {string} name @param {boolean} [replace]
   * @returns {string | null} why it could not be, or null once it is
   */
  function setAside(name, replace = false) {
    const file = path.join(dir, name);
    for (const suffix of replace ? [''] : ASIDE) {
      const target = `${file}.unreadable${suffix}`;
      if (!replace && taken(target)) continue;
      try {
        fsImpl.renameSync(file, target);
        return null;
      } catch (error) { return codeOf(error); }
    }
    return 'EEXIST';
  }

  /**
   * Sets aside each day file of `names`, oldest first, then the forget record over its copy set
   * aside before; stops at the first that could not be.
   * @param {string[]} names the folder's
   * @returns {{ moved: number, of: number, code: string | null }} `code`: why one could not be
   */
  function setAsideLog(names) {
    const days = names.filter((name) => dayName(name) && !dayName(name)?.[2]).sort();
    let moved = 0;
    let code = null;
    for (const name of days) {
      if ((code = setAside(name))) break;
      moved++;
    }
    return { moved, of: days.length, code: code || setAside(CUTOFFS_FILE, true) };
  }

  return { check, unlinkPlain, remove, setAside, setAsideLog };
}

/** @typedef {ReturnType<typeof createTrailFolder>} TrailFolder */

module.exports = { createTrailFolder, dayName };
