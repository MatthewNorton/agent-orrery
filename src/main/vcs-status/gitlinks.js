// @ts-check
'use strict';

// The gitlinks (submodule commits) a repository's index tracks. Status opens each one's `.git` to
// see whether its commit moved, even with --ignore-submodules=all, so each is held to the rules
// the repository's own `.git` is (repository.js) before status runs. `ls-files --stage -z` lists
// the index without opening a gitlink; its output streams through a filter that keeps only the
// gitlink paths, and it runs again only when the index file changed.

const fs = require('node:fs');
const path = require('node:path');
const { exactName } = require('../path-safety');

const GITLINK_ARGS = Object.freeze(['ls-files', '--stage', '-z']);
// Security: one index record, and the gitlinks one repository may track; past either, refused.
// Each gitlink is walked on the main thread on every poll, about a millisecond apiece.
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_GITLINKS = 32;
const GITLINK_MODE = Buffer.from('160000 ', 'latin1');

/**
 * A filter for `ls-files --stage -z` output, records of `<mode> <object> <stage>\t<path>\0`:
 * push takes each chunk and answers false once the output is past a limit; finish answers the
 * gitlink paths, or null when the output was refused or ended inside a record.
 */
function createGitlinkFilter() {
  /** @type {Set<string>} */
  const paths = new Set();
  let carry = Buffer.alloc(0);
  let refused = false;
  return {
    push(/** @type {Buffer} */ chunk) {
      if (refused) return false;
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      let start = 0;
      for (let end = data.indexOf(0, start); end >= 0; end = data.indexOf(0, start)) {
        const record = data.subarray(start, end);
        start = end + 1;
        if (!record.subarray(0, GITLINK_MODE.length).equals(GITLINK_MODE)) continue;
        const tab = record.indexOf(9);
        const name = tab < 0 ? null : exactName(record.subarray(tab + 1));
        if (!name || paths.size >= MAX_GITLINKS) refused = true;
        else paths.add(name);
      }
      carry = Buffer.from(data.subarray(start));
      if (carry.length > MAX_RECORD_BYTES) refused = true;
      return !refused;
    },
    finish() {
      return refused || carry.length ? null : [...paths];
    },
  };
}

/**
 * What the index file is now, to tell whether it changed: size, times and file id, or 'none'
 * when there is no index; null when it cannot be read.
 * @param {string} gitDir
 * @param {{ fsImpl?: typeof fs, platform?: string }} [options]
 */
function indexStamp(gitDir, { fsImpl = fs, platform = process.platform } = {}) {
  try {
    const index = (platform === 'win32' ? path.win32 : path.posix).join(gitDir, 'index');
    const stats = fsImpl.statSync(index, { bigint: true, throwIfNoEntry: false });
    return stats ? `${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}:${stats.ino}` : 'none';
  } catch {
    return null;
  }
}

module.exports = { GITLINK_ARGS, createGitlinkFilter, indexStamp };
