// @ts-check
'use strict';

// The folders a repository tracks paths in, held to the local-path rule before status runs.
// Status reads each tracked path through the folders on its way, and the `.gitattributes` in
// them, so a folder that is a link takes git wherever the link leads. The folders come from the
// ls-files run that lists the gitlinks (gitlinks.js) and are looked at on every read, through
// promises, parents before children: a folder below a link is looked at only once the link
// passed. Another process can change a folder after it was looked at; that is not seen.

const fs = require('node:fs');
const { followRoot, isRefused } = require('../path-safety');
const { platformPath } = require('../path-rule');
const { MAX_LINKS, absent, realOf } = require('./walk');

// The folders looked at together.
const AT_ONCE = 32;

/**
 * Whether no folder in `folders` (`/`-separated, relative to `root`) is a link whose target, or
 * for a link to a folder whose real path, the local-path rule refuses; a folder that is gone is
 * passed, since git finds nothing below it.
 * Security: each link is followed on the main thread, so past as many links as the walk of the
 * git folders takes (walk.js), the folders are refused.
 * @param {string} root
 * @param {readonly string[]} folders
 * @param {{ platform?: string, fsImpl?: typeof fs }} [options]
 */
async function checkTrackedFolders(root, folders, { platform = process.platform, fsImpl = fs } = {}) {
  const flavor = platformPath(platform);
  /** @type {string[][]} */
  const byDepth = [];
  for (const folder of folders) {
    const depth = folder.split('/').length - 1;
    (byDepth[depth] ||= []).push(folder);
  }
  let links = 0;
  const passes = async (/** @type {string} */ folder) => {
    const at = flavor.join(root, ...folder.split('/'));
    try {
      if (!(await fsImpl.promises.lstat(at)).isSymbolicLink()) return true;
    } catch (error) {
      return absent(error);
    }
    if (++links > MAX_LINKS) return false;
    // Security: a link is followed as one in the git folder is (repository.js), and one to a folder
    // must have a real path that is a local folder, as a link below the git folders must (walk.js).
    const kind = followRoot(at, { platform, fsImpl });
    if (isRefused(kind)) return false;
    return kind !== 'folder' || (await realOf(at, { platform, fsImpl })) !== null;
  };
  for (const level of byDepth) {
    for (let start = 0; level && start < level.length; start += AT_ONCE) {
      const answers = await Promise.all(level.slice(start, start + AT_ONCE).map(passes));
      if (answers.includes(false)) return false;
    }
  }
  return true;
}

module.exports = { checkTrackedFolders };
