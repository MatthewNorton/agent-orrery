// @ts-check
'use strict';

// How much the ship's log records, kept in trail-settings.json beside universe-state.json: not in
// the log's own folder, where nothing is read before its lock (trail/disk.js). Level 1 records
// signals only; level 2 also a session's title, words the person typed. Anything but a level 2
// saved by this app is level 1, so a lost, broken or foreign file never starts recording words.

const fs = require('node:fs');
const path = require('node:path');
const { readPlainFile } = require('../shared/plain-file');
const { writeFileAtomic } = require('../shared/atomic-write');
const { plainObject } = require('../transcripts/fields');

/** @import { TrailLevel } from '../../types/contract' */

const SETTINGS_FILE = 'trail-settings.json';
const MAX_SETTINGS_BYTES = 4096;

/** @param {unknown} value @returns {value is TrailLevel} */
const isTrailLevel = (value) => value === 1 || value === 2;

/**
 * The saved level; 1 for a file that is missing, not a plain file of at most 4 KB (a link, a
 * folder), not JSON or holding no level this version knows. Anything but a missing file is warned about.
 * @param {string} file
 * @param {typeof fs} fsImpl
 * @returns {TrailLevel}
 */
function readLevel(file, fsImpl) {
  const read = readPlainFile(file, MAX_SETTINGS_BYTES, fsImpl);
  if (!('text' in read)) {
    if (read.reason !== 'absent') {
      console.warn(`[trail] the log's settings could not be read (${'code' in read ? read.code : read.reason}): recording signals only`);
    }
    return 1;
  }
  let value;
  try { value = JSON.parse(read.text); } catch { value = null; }
  if (plainObject(value) && isTrailLevel(value.level)) return value.level;
  console.warn('[trail] the log\'s settings hold no level this version reads: recording signals only');
  return 1;
}

/**
 * @param {{ file: string | null, fsImpl?: typeof fs }} options `file` null: held in memory only, from level 1
 */
function createTrailSettings({ file, fsImpl = fs }) {
  /** @type {TrailLevel} */
  let level = file === null ? 1 : readLevel(file, fsImpl);
  return {
    level: () => level,
    /**
     * Saves the level, then holds it; a save that fails throws and leaves the level as it was.
     * @param {TrailLevel} next
     */
    set(next) {
      if (!isTrailLevel(next)) throw new TypeError('a recording level is 1 or 2');
      if (file !== null) {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        writeFileAtomic(file, `${JSON.stringify({ level: next })}\n`, { fsImpl, sync: true });
      }
      level = next;
    },
  };
}

/** @typedef {ReturnType<typeof createTrailSettings>} TrailSettings */

module.exports = { SETTINGS_FILE, createTrailSettings, isTrailLevel };
