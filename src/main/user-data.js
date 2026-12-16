// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('./shared/atomic-write');
const { readPlainFile } = require('./shared/plain-file');

// Until October 2026 the app was Agent Universe Lite, and Electron named its data folder after
// that package. universe-state.json goes last: once it exists here, the copy is complete.
const LEGACY_FOLDER = 'agent-universe-lite';
const STATE_FILES = ['providers.json', 'root-tasks.json', 'task-runs.json', 'universe-state.json'];
const COMPLETE_MARKER = 'universe-state.json';
const MAX_STATE_BYTES = 8 * 1024 * 1024;

/**
 * Copies the app's own state files from the legacy data folder the first time the app runs under
 * its new name. Reads the legacy folder only, so a checkout still running under the old name keeps
 * its data.
 * @param {{ getPath(name: 'userData' | 'appData'): string }} app
 * @param {{ fsImpl?: typeof fs }} [options]
 * @returns {string[]} the files copied
 */
function adoptLegacyUserData(app, { fsImpl = fs } = {}) {
  const target = app.getPath('userData');
  const legacy = path.join(app.getPath('appData'), LEGACY_FOLDER);
  if (path.resolve(legacy) === path.resolve(target)) return [];
  if (fsImpl.existsSync(path.join(target, COMPLETE_MARKER))) return [];
  if (!fsImpl.existsSync(path.join(legacy, COMPLETE_MARKER))) return [];
  fsImpl.mkdirSync(target, { recursive: true });
  const copied = [];
  for (const name of STATE_FILES) {
    const from = path.join(legacy, name);
    // A file lstat cannot look at is skipped and the copy goes on; one it can that then cannot be
    // read stops the copy.
    try {
      fsImpl.lstatSync(from);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`[startup] skipped Agent Universe Lite ${name}: ${error.code || error.message}`);
      continue;
    }
    // Security: copy only a plain file of sane size, never through a link planted in the folder.
    const read = readPlainFile(from, MAX_STATE_BYTES, fsImpl);
    if ('code' in read) throw new Error(`${name} could not be read: ${read.code}`);
    if (!('text' in read)) continue;
    writeFileAtomic(path.join(target, name), read.text, { fsImpl });
    copied.push(name);
  }
  return copied;
}

module.exports = { adoptLegacyUserData, LEGACY_FOLDER };
