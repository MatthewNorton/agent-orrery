// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TEMP_NAME = /^\.(.+)\.\d+\.\d+\.[0-9a-f]*\.tmp$/;

/** @param {string} name @returns {string | null} the file a temp file of writeFileAtomic was to replace */
function tempTarget(name) {
  const match = TEMP_NAME.exec(name);
  return match ? match[1] : null;
}

/**
 * Writes UTF-8 text to a fresh sibling temp file ('wx' never reuses an existing one), then
 * renames it over targetPath. beforeRename may throw to abandon the write; the temp file is
 * removed either way. `sync`: the temp file's text reaches the disk before the rename, so a power
 * loss leaves the old file or the new one, never an empty one.
 */
function writeFileAtomic(targetPath, text, { fsImpl = fs, beforeRename = null, sync = false } = {}) {
  const tempPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  try {
    if (sync) {
      const fd = fsImpl.openSync(tempPath, 'wx');
      try {
        // All of it or a throw: one write call may stop short on a full disk with no error.
        fsImpl.writeFileSync(fd, text, 'utf8');
        fsImpl.fsyncSync(fd);
      } finally {
        fsImpl.closeSync(fd);
      }
    } else {
      fsImpl.writeFileSync(tempPath, text, { encoding: 'utf8', flag: 'wx' });
    }
    if (beforeRename) beforeRename();
    fsImpl.renameSync(tempPath, targetPath);
  } finally {
    try { fsImpl.unlinkSync(tempPath); } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
  }
}

module.exports = { writeFileAtomic, tempTarget };
