// @ts-check
'use strict';

// tray.json in the user-data folder: the owner's tray choices. Each field is read on its own, so a
// field that is missing or of the wrong type falls back to its default without losing the others.

const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { plainObject } = require('../transcripts/fields');
const { errorText } = require('../shared/values');

const SETTINGS_FILE = 'tray.json';
const MAX_SETTINGS_BYTES = 64 * 1024;

/** @typedef {{ keepRunning: boolean, notify: boolean }} TraySettings */

/** @type {Readonly<TraySettings>} */
const DEFAULT_SETTINGS = Object.freeze({ keepRunning: false, notify: true });

/**
 * @param {unknown} value parsed JSON, or anything else
 * @returns {TraySettings}
 */
function normalizeSettings(value) {
  const source = plainObject(value) ? value : {};
  const out = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (typeof source[key] === typeof DEFAULT_SETTINGS[key]) out[key] = source[key];
  }
  return out;
}

/**
 * The saved settings, or the defaults when the file is missing, not a plain file (a link, a
 * folder, a device), too large or not JSON. Anything but a missing file (the first run) is warned
 * about. The kind and the size are checked before the read, so a file over the cap then is not
 * read.
 * @param {string} file
 * @param {{ fsImpl?: Pick<typeof fs, 'readFileSync' | 'lstatSync'> }} [options]
 * @returns {TraySettings}
 */
function readTraySettings(file, { fsImpl = fs } = {}) {
  try {
    // lstat: a link, a folder, a FIFO or a device there at the check gives the defaults and is
    // not opened.
    const seen = fsImpl.lstatSync(file);
    if (!seen.isFile()) {
      console.warn('[tray] the tray settings are not a plain file: using the defaults');
      return { ...DEFAULT_SETTINGS };
    }
    const { size } = seen;
    if (size > MAX_SETTINGS_BYTES) {
      console.warn(`[tray] the tray settings are ${size} bytes, over ${MAX_SETTINGS_BYTES}: using the defaults`);
      return { ...DEFAULT_SETTINGS };
    }
    return normalizeSettings(JSON.parse(fsImpl.readFileSync(file, 'utf8')));
  } catch (error) {
    if (!error || error.code !== 'ENOENT') console.warn(`[tray] could not read the tray settings: ${errorText(error)}`);
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * @param {string} file
 * @param {TraySettings} settings
 * @param {{ fsImpl?: typeof fs }} [options]
 */
function writeTraySettings(file, settings, { fsImpl = fs } = {}) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(settings, null, 2)}\n`, { fsImpl });
}

module.exports = {
  SETTINGS_FILE, DEFAULT_SETTINGS, normalizeSettings, readTraySettings, writeTraySettings,
};
