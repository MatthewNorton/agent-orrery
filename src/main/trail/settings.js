// @ts-check
'use strict';

// How much the ship's log records, kept in trail-settings.json beside universe-state.json: not in
// the log's own folder, where nothing is read before its lock (trail/disk.js). Level 1 records
// signals only; level 2 also a session's title, words the person typed. Anything but a level 2
// saved by this app is level 1, so a lost, broken or foreign file never starts recording words.
// A file that could not be read now (held by another program) is level 1 too, but `pending`: the
// level it holds is not known, so the log leaves its day files alone until it is (trail/log.js).

const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { readVersionedJson } = require('./versioned');

/** @import { TrailLevel } from '../../types/contract' */

const SETTINGS_FILE = 'trail-settings.json';
const FORMAT = 'agent-orrery-trail-settings';
const VERSION = 1;

/** @param {unknown} value @returns {value is TrailLevel} */
const isTrailLevel = (value) => value === 1 || value === 2;

/**
 * The saved level, read as the log's other files are (trail/versioned.js); 1 for a file that is
 * missing, not a plain file (a link, a folder), not this app's settings, from a later version, or
 * holding no level this version knows. Anything but a missing file is warned about.
 * @param {string} file
 * @param {typeof fs} fsImpl
 * @returns {{ level: TrailLevel, pending: string | null }} `pending`: the code of the error that kept the file from being read
 */
function readLevel(file, fsImpl) {
  const read = readVersionedJson(file, FORMAT, VERSION, fsImpl);
  if (read.state === 'ok' && isTrailLevel(read.value.level)) return { level: read.value.level, pending: null };
  if (read.state === 'failed') return { level: 1, pending: read.code };
  if (read.state !== 'absent') {
    console.warn(`[trail] the log's settings could not be used (${read.state === 'ok' ? 'no level' : read.state}): recording signals only`);
  }
  return { level: 1, pending: null };
}

/**
 * @param {{ file: string | null, fsImpl?: typeof fs }} options `file` null: held in memory only, from level 1
 */
function createTrailSettings({ file, fsImpl = fs }) {
  /** @type {{ level: TrailLevel, pending: string | null }} */
  let { level, pending } = file === null ? { level: 1, pending: null } : readLevel(file, fsImpl);
  return {
    level: () => level,
    /** Why the saved level is not known: the file could not be read (the error's code); null once it is known. */
    pending: () => pending,
    /** Reads again a file that could not be read. @returns {boolean} whether the saved level is known now */
    retry() {
      if (pending !== null && file !== null) ({ level, pending } = readLevel(file, fsImpl));
      return pending === null;
    },
    /**
     * Saves the level, then holds it. A save that fails throws: a move to 2 then leaves the level
     * as it was, and a move to 1 holds all the same, so a choice to record less never waits on the disk.
     * A level set is a level known, whatever the file held.
     * @param {TrailLevel} next
     */
    set(next) {
      if (!isTrailLevel(next)) throw new TypeError('a recording level is 1 or 2');
      if (next === 1) [level, pending] = [1, null];
      if (file !== null) {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        writeFileAtomic(file, `${JSON.stringify({ format: FORMAT, version: VERSION, level: next })}\n`, { fsImpl, sync: true });
      }
      [level, pending] = [next, null];
    },
  };
}

/** @typedef {ReturnType<typeof createTrailSettings>} TrailSettings */

module.exports = { SETTINGS_FILE, createTrailSettings, isTrailLevel };
