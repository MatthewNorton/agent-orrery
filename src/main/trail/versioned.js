// @ts-check
'use strict';

// The ship's log's own JSON files, a day file (trail/format.js) or the forget record
// (trail/cutoffs.js), read as the log writes them: a plain file under 4 MB, parsed, of the log's
// format and a version from 1 on. A file of the format from a later version is answered as such
// before anything else in it is looked at, so a later app's file with a changed shape is kept as
// it is, never taken for an unreadable one.
// Security: read through readPlainFile (shared/plain-file.js).

const fs = require('node:fs');
const { readPlainFile } = require('../shared/plain-file');
const { plainObject } = require('../transcripts/fields');

const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** A size in MB, for the log's messages. @param {number} bytes */
const megabytes = (bytes) => `${bytes / (1024 * 1024)} MB`;

/**
 * @typedef {{ state: 'ok', value: Record<string, unknown>, bytes: number }
 *   | { state: 'newer' | 'unreadable', bytes: number }
 *   | { state: 'absent' | 'not-file' | 'too-big' }
 *   | { state: 'failed', code: string }} VersionedRead
 *   'failed': it could not be read now.
 */

/**
 * @param {string} file
 * @param {string} format
 * @param {number} version the newest this app reads
 * @param {typeof fs} [fsImpl]
 * @returns {VersionedRead}
 */
function readVersionedJson(file, format, version, fsImpl = fs) {
  const read = readPlainFile(file, MAX_FILE_BYTES, fsImpl);
  if ('code' in read) return { state: 'failed', code: read.code };
  if (!('text' in read)) return { state: read.reason };
  let value = null;
  try { value = JSON.parse(read.text); } catch { /* unreadable below */ }
  if (!plainObject(value) || value.format !== format || !Number.isSafeInteger(value.version) || value.version < 1) {
    return { state: 'unreadable', bytes: read.bytes };
  }
  if (value.version > version) return { state: 'newer', bytes: read.bytes };
  return { state: 'ok', value, bytes: read.bytes };
}

module.exports = { MAX_FILE_BYTES, megabytes, readVersionedJson };
