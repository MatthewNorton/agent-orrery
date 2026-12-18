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
const { MAX_FILE_BYTES, megabytes } = require('./versioned');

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
 * @param {{ fsImpl?: typeof fs, log: (message: string) => void, notice?: (message: string) => void }} options
 *   `notice`: what the viewer should see (trail/disk.js's)
 */
function createTrailFolder(dir, { fsImpl = fs, log, notice = log }) {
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

  /** Sets a day file aside. @param {string} day @returns {'moved' | 'gone' | 'kept'} gone: it had no file */
  function setAsideDay(day) {
    const code = setAside(`${day}.json`);
    // Security: a day with no file (one never written) is not one kept, and holds nothing back.
    if (code === 'ENOENT') return 'gone';
    log(code ? 'a day file that could not be set aside is kept as it is' : 'a day file was set aside as .unreadable');
    return code ? 'kept' : 'moved';
  }

  /**
   * Security: past the forget record's cap, sets aside each day that may hold a project the record
   * left out; `notice` says how many, at each save that sets one aside.
   * @param {Iterable<string>} days @returns {string[]} the days with no file left
   */
  function setAsideCapped(days) {
    const results = [...new Set(days)].map((day) => /** @type {const} */ ([day, setAsideDay(day)]));
    const moved = results.filter(([, result]) => result === 'moved').length;
    if (moved) {
      notice(`The ship's log's forget record would pass ${megabytes(MAX_FILE_BYTES)}, so it set aside as .unreadable the day files that ` +
        `may hold a forgotten project (${moved}); they stay there until the log's retention passes their day.`);
    }
    return results.filter(([, result]) => result !== 'kept').map(([day]) => day);
  }

  /**
   * Security: a forget record the log cannot read no longer says which crumbs a forget took, so no
   * day file on disk now is read again: each is set aside, oldest first, then the record over its
   * copy set aside before, and a new one starts; `notice` says so, or how many when one could not be.
   * @param {string[]} names the folder's
   * @returns {string | null} why one could not be set aside: the rest and the record stay as they are
   */
  function startOver(names) {
    const days = names.filter((name) => dayName(name) && !dayName(name)?.[2]).sort();
    let moved = 0;
    let code = null;
    for (const name of days) {
      if ((code = setAside(name))) break;
      moved++;
    }
    code = code || setAside(CUTOFFS_FILE, true);
    if (!code) {
      notice('The ship\'s log could not read its forget record, so it set that record and its day files aside as .unreadable, ' +
        'where they stay until the log\'s retention passes their day, and started a new log.');
    } else {
      notice(`The ship's log could not read its forget record. It set ${moved} of its ${days.length} day files aside as .unreadable, ` +
        'but not the rest or the record, which stay as they are; this run\'s log is not saved.');
    }
    return code;
  }

  return { check, unlinkPlain, remove, setAsideDay, setAsideCapped, startOver };
}

/** @typedef {ReturnType<typeof createTrailFolder>} TrailFolder */

module.exports = { createTrailFolder, dayName };
