// @ts-check
'use strict';

// The gitlinks (submodule commits) a repository's index tracks, and the folders it tracks paths
// in. Status opens each gitlink's `.git` to see whether its commit moved, even with
// --ignore-submodules=all, so each is held to the rules the repository's own `.git` is
// (repository.js) before status runs; and it reads each tracked path through its folders, which
// tracked-folders.js holds to the rule. `ls-files --stage -z` lists the index without opening a
// gitlink; its output streams through a filter that keeps only the gitlink paths and the folders,
// and it runs again only when the index file changed.

const fs = require('node:fs');
const { exactName } = require('../path-safety');
const { platformPath } = require('../path-rule');

const GITLINK_ARGS = Object.freeze(['ls-files', '--stage', '-z']);
// Security: one index record, the gitlinks and the folders one repository may track; past any,
// refused. Each gitlink is walked on the main thread on every poll, about a millisecond apiece.
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_GITLINKS = 32;
const MAX_TRACKED_FOLDERS = 10_000;
const GITLINK_MODE = Buffer.from('160000 ', 'latin1');

/**
 * Adds the folder `bytes` names, and each folder above it, to `folders`; false when its name is
 * no text, or names a folder git would not (an empty, `.` or `..` part).
 * @param {Set<string>} folders
 * @param {Buffer} bytes
 */
function addFolders(folders, bytes) {
  const folder = exactName(bytes);
  if (folder === null || folder.split('/').some((part) => part === '' || part === '.' || part === '..')) return false;
  for (let at = folder; at && !folders.has(at); at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) folders.add(at);
  return true;
}

/**
 * A filter for `ls-files --stage -z` output, records of `<mode> <object> <stage>\t<path>\0`:
 * push takes each chunk and answers false once the output is past a limit, and refused says
 * whether it did; finish answers the gitlink paths and the folders the paths are in,
 * `/`-separated, or null when the output was refused or ended inside a record.
 */
function createGitlinkFilter() {
  /** @type {Set<string>} */
  const paths = new Set();
  /** @type {Set<string>} */
  const folders = new Set();
  let carry = Buffer.alloc(0);
  let refused = false;
  /** @type {Buffer | null} */
  let lastFolder = null;
  return {
    push(/** @type {Buffer} */ chunk) {
      if (refused) return false;
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      let start = 0;
      for (let end = data.indexOf(0, start); end >= 0 && !refused; end = data.indexOf(0, start)) {
        const record = data.subarray(start, end);
        start = end + 1;
        const tab = record.indexOf(9);
        if (tab < 0) {
          refused = true;
          break;
        }
        // Security: the folders of every tracked path, the gitlinks' too; paths come sorted, so
        // a run of paths in one folder is read once.
        const slash = record.lastIndexOf(0x2f);
        const folder = slash > tab ? record.subarray(tab + 1, slash) : null;
        if (folder && !(lastFolder && folder.equals(lastFolder))) {
          if (!addFolders(folders, folder) || folders.size > MAX_TRACKED_FOLDERS) refused = true;
          lastFolder = Buffer.from(folder);
        }
        if (!record.subarray(0, GITLINK_MODE.length).equals(GITLINK_MODE)) continue;
        const name = exactName(record.subarray(tab + 1));
        if (!name || paths.size >= MAX_GITLINKS) refused = true;
        else paths.add(name);
      }
      carry = Buffer.from(data.subarray(start));
      if (carry.length > MAX_RECORD_BYTES) refused = true;
      return !refused;
    },
    refused: () => refused,
    finish() {
      return refused || carry.length ? null : { gitlinks: [...paths], folders: [...folders] };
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
    const index = platformPath(platform).join(gitDir, 'index');
    const stats = fsImpl.statSync(index, { bigint: true, throwIfNoEntry: false });
    return stats ? `${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}:${stats.ino}` : 'none';
  } catch {
    return null;
  }
}

module.exports = { GITLINK_ARGS, MAX_TRACKED_FOLDERS, createGitlinkFilter, indexStamp };
