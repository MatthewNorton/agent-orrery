// @ts-check
'use strict';

// Every link below the folders git reads in a repository, walked once per read before git runs:
// the git folder, the common folder, each alternate object folder, and each gitlink's git folders
// and submodule git folder.
// Git follows a link anywhere below them (a loose object, a ref in a nested folder), so each
// link's target is held to the local-path rule (followRoot), and a link to a local folder is
// walked in turn, once. The folders are read through promises a few entries at a time, so no
// listing holds the main thread long, and the walk refuses past a cap on folders, entries or
// links. Another process can change the folders while the walk awaits; that is not seen.

const fs = require('node:fs');
const { exactName, followRoot, isRefused, isRealLocalFolder } = require('../path-safety');
const { platformPath } = require('../path-rule');

/** @import { Repository } from './repository' */

// Security: what one read may walk, all folders together; past any, the repository is refused.
const MAX_FOLDERS = 4096;
const MAX_ENTRIES = 100_000;
const MAX_LINKS = 64;
// Names at the top of a git folder not walked with it: the submodule git folders, which status
// reads only for a gitlink, so they are walked with the gitlinks' (checkGitlinks, repository.js),
// and the object stores of Git LFS and git-annex, which git never reads.
const NEVER_READ = Object.freeze(['modules', 'lfs', 'annex']);
// A gitlink's objects too: status reads only its refs, to see whether its commit moved.
const GITLINK_NEVER_READ = Object.freeze([...NEVER_READ, 'objects']);

/** Whether an fs error says the path is not there: ENOENT, or ENOTDIR for a file on the way. */
function absent(error) {
  return Boolean(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/**
 * A linked folder's real path, or null on failure.
 * Security: null too unless it is a local folder with no link along it, as a project's real path
 * must be: a link to a mapped network drive leads to a share.
 * @param {string} at
 * @param {{ platform: string, fsImpl: typeof fs }} options
 */
async function realOf(at, { platform, fsImpl }) {
  try {
    const text = exactName(await fsImpl.promises.realpath(at, { encoding: 'buffer' }));
    const real = text === null ? null : platformPath(platform).normalize(text);
    return real !== null && isRealLocalFolder(real, { platform, fsImpl }) ? real : null;
  } catch {
    return null;
  }
}

/**
 * One read's walk: every call to `below` counts against the same caps.
 * @param {{ platform?: string, fsImpl?: typeof fs }} [options]
 */
function createWalk({ platform = process.platform, fsImpl = fs } = {}) {
  const flavor = platformPath(platform);
  const counts = { folders: 0, entries: 0, links: 0 };
  const walked = new Set();

  /**
   * Whether `entry` of `folder` is fine to pass, and the folder to walk next from it, if any.
   * @returns {Promise<string | null | false>}
   */
  async function next(/** @type {string} */ folder, /** @type {fs.Dirent} */ entry, /** @type {readonly string[]} */ skip) {
    const name = exactName(entry.name);
    if (name === null) return false;
    const at = flavor.join(folder, name);
    if (!entry.isSymbolicLink()) return entry.isDirectory() && !skip.includes(name) ? at : null;
    if (++counts.links > MAX_LINKS) return false;
    // A fresh lstat answer for each link: one kept over an await could be stale.
    const kind = followRoot(at, { platform, fsImpl });
    if (isRefused(kind)) return false;
    if (kind !== 'folder') return null;
    // Walked once, however many links lead to it.
    const real = await realOf(at, { platform, fsImpl });
    if (real === null) return false;
    return walked.has(real) ? null : real;
  }

  /**
   * Whether every link below `root` leads to a local path; `skip` names entries at the top of
   * `root` not walked into. A root that is gone is passed: git reads nothing there.
   * @param {string} root
   * @param {readonly string[]} [skip]
   */
  async function below(root, skip = []) {
    const stack = [root];
    walked.add(root);
    while (stack.length) {
      const folder = /** @type {string} */ (stack.pop());
      if (++counts.folders > MAX_FOLDERS) return false;
      let dir;
      try {
        // Names as bytes: the types give opendir text encodings only, though it takes 'buffer' too.
        dir = await fsImpl.promises.opendir(folder, { encoding: /** @type {BufferEncoding} */ ('buffer'), bufferSize: 128 });
      } catch (error) {
        if (absent(error)) continue;
        return false;
      }
      try {
        for (let entry; (entry = await dir.read()) !== null;) {
          if (++counts.entries > MAX_ENTRIES) return false;
          const found = await next(folder, entry, folder === root ? skip : []);
          if (found === false) return false;
          if (found !== null) {
            walked.add(found);
            stack.push(found);
          }
        }
      } finally {
        await dir.close().catch(() => {});
      }
    }
    return true;
  }

  /** Whether each root passes `below`, in turn. */
  async function all(/** @type {Iterable<string>} */ roots, /** @type {readonly string[]} */ skip) {
    for (const root of roots) if (!(await below(root, skip))) return false;
    return true;
  }

  return Object.freeze({
    /** Security: the git folder, the common folder and each alternate object folder of `repo`. */
    repository: async (/** @type {Repository} */ repo) => (
      (await all(new Set([repo.gitDir, repo.commonDir]), NEVER_READ)) && all(repo.alternates, [])),
    /** Security: each gitlink's and submodule's git folder and common folder (checkGitlinks). */
    gitlinks: (/** @type {readonly string[]} */ folders) => all(folders, GITLINK_NEVER_READ),
  });
}

module.exports = { createWalk, absent, realOf, MAX_FOLDERS, MAX_ENTRIES, MAX_LINKS };
