// @ts-check
'use strict';

// The app's own look at a repository before git runs in it. Git finds a repository by the first
// `.git` entry above the project folder and then opens paths that files in the repository name: a
// `.git` file's gitdir, `commondir`, object alternates, and the files a configuration include
// names. Each path is read here as git reads it, held to the local-path rule and walked with
// followRoot (each link along it read with readlink and its target held to the rule too), so a
// repository that names a share or device path is refused before git could open it. The links at
// the top of the git folder and the common folder are walked the same way, and so is each
// gitlink's `.git` (checkGitlinks); the links below them are walk.js's.

const fs = require('node:fs');
const { exactName, followRoot, isRefused, realLocalFolder, relativeInside } = require('../path-safety');
const { isShareSpelling, platformPath } = require('../path-rule');

// Git's own limit on chained alternates: a file this deep is read, its lines are not followed.
const MAX_ALTERNATE_DEPTH = 5;
// Security: the alternate object folders one repository may name, all depths together.
const MAX_ALTERNATES = 64;
// A `.git` file, a commondir file or an alternates file; and a configuration file.
const MAX_PATH_FILE_BYTES = 64 * 1024;
const MAX_CONFIG_BYTES = 1024 * 1024;
// Security: the entries a look lists at the top of a git folder, on the main thread; past it, refused.
const MAX_TOP_ENTRIES = 1024;

const REFUSED = Object.freeze({ refused: true });
const NOT_REPOSITORY = Object.freeze({ ok: /** @type {const} */ (false), code: /** @type {const} */ ('NOT_REPOSITORY') });
const UNAVAILABLE = Object.freeze({ ok: /** @type {const} */ (false), code: /** @type {const} */ ('PROJECT_UNAVAILABLE') });

/**
 * @typedef {{ platform?: string, fsImpl?: typeof fs }} LookOptions
 * @typedef {{ ok: true, root: string, gitDir: string, commonDir: string, alternates: string[] }} Repository
 * @typedef {Repository | typeof NOT_REPOSITORY | typeof UNAVAILABLE} RepositoryLook
 */

/** One pass of looks, sharing what lstat and readlink answered, with no await inside it. */
function lookFor(/** @type {LookOptions} */ { platform = process.platform, fsImpl = fs } = {}) {
  const folders = new Map();
  const windows = platform === 'win32';
  return {
    windows,
    fsImpl,
    flavor: platformPath(platform),
    /**
     * What a path leads to: 'absent', 'folder' or 'other'; a refused or unreadable walk refuses,
     * and with `links` false so does any link along the path.
     */
    kind(/** @type {string} */ at, links = true) {
      const kind = followRoot(at, { platform, fsImpl, folders, links });
      if (isRefused(kind)) throw REFUSED;
      return kind;
    },
    /** A folder's real path, with no link along it. */
    real(/** @type {string} */ at) {
      const real = realLocalFolder(at, { platform, fsImpl });
      if (!real) throw REFUSED;
      return real;
    },
    /** Whether a path a repository file names is absolute, as git reads it on this platform. */
    absolute(/** @type {string} */ raw) {
      return windows ? /^[A-Za-z]:[\\/]/.test(raw) : raw.startsWith('/');
    },
  };
}

/** @typedef {ReturnType<typeof lookFor>} Look */

/**
 * A file's bytes; refused when it is no file or holds more than `cap` bytes.
 * @param {Look} look
 * @param {string} file
 * @param {number} cap
 */
function readCapped(look, file, cap) {
  const { fsImpl } = look;
  // Security: a FIFO opened to block would hold the main thread; fstat then refuses all but a file.
  const fd = fsImpl.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const stats = fsImpl.fstatSync(fd);
    if (!stats.isFile() || stats.size > cap) throw REFUSED;
    const buffer = Buffer.alloc(stats.size);
    let length = 0;
    for (let read = 1; read > 0 && length < buffer.length; length += read) {
      read = fsImpl.readSync(fd, buffer, length, buffer.length - length, length);
    }
    return buffer.subarray(0, length);
  } finally {
    fsImpl.closeSync(fd);
  }
}

/** A file that names a path, as text; refused when its bytes are no UTF-8 text. */
function pathFile(/** @type {Look} */ look, /** @type {string} */ file) {
  const text = exactName(readCapped(look, file, MAX_PATH_FILE_BYTES));
  if (text === null) throw REFUSED;
  return text;
}

/** A file that names one path, less the line ends after it. */
function pathLine(/** @type {Look} */ look, /** @type {string} */ file) {
  return pathFile(look, file).replace(/[\r\n]+$/, '');
}

/**
 * Security: the path a repository file names, as git reads it: an absolute one as written, a
 * relative one from `realBase`, a real path with no link along it. Refused before any walk: two
 * slashes or backslashes first (a share or device), `\??\` or `/??/`; on Windows a path rooted at
 * no drive (`\x`, `/x`) or relative to a drive (`C:x`); and a `..` after another name, which would
 * climb from wherever a link before it leads. The walk's own rule refuses a line break or NUL.
 * @param {Look} look
 * @param {string} realBase
 * @param {string} raw
 */
function namedPath(look, realBase, raw) {
  if (!raw || isShareSpelling(raw)) throw REFUSED;
  const absolute = look.absolute(raw);
  if (look.windows && !absolute && /^[\\/]|^[A-Za-z]:/.test(raw)) throw REFUSED;
  const names = raw.split(look.windows ? /[\\/]/ : '/');
  const first = names.findIndex((name) => name !== '..');
  if (first >= 0 && names.slice(first).includes('..')) throw REFUSED;
  return absolute ? look.flavor.normalize(raw) : look.flavor.join(realBase, raw);
}

/** The git folder a `.git` file names: `gitdir: ` and the rest, less the line ends after it. */
function gitDirOfFile(/** @type {Look} */ look, /** @type {string} */ realBase, /** @type {string} */ file) {
  const text = pathLine(look, file);
  if (!text.startsWith('gitdir: ')) throw REFUSED;
  return namedPath(look, realBase, text.slice('gitdir: '.length));
}

/**
 * The common folder a git folder's `commondir` names, or the git folder itself without one.
 * Security: git reads a relative commondir from a `.git` folder as spelled (`spelled`; Windows
 * resolves the `..` in it by the spelling), from a `.git` file's gitdir at its real path, and the app
 * from the real path: with a link along a spelled git folder the two differ, so it is refused.
 * @param {Look} look
 * @param {string} gitDir
 * @param {boolean} [spelled]
 */
function commonDirOf(look, gitDir, spelled = false) {
  const file = look.flavor.join(gitDir, 'commondir');
  if (look.kind(file) === 'absent') return gitDir;
  const raw = pathLine(look, file);
  if (spelled && !look.absolute(raw) && look.kind(gitDir, false) !== 'folder') throw REFUSED;
  const common = namedPath(look, look.real(gitDir), raw);
  if (look.kind(common) !== 'folder') throw REFUSED;
  return common;
}

/**
 * Every link at the top of the folder `dir` is walked: its target is held to the rule. The listing
 * reads a few entries at a time and stops past MAX_TOP_ENTRIES.
 */
function checkLinks(/** @type {Look} */ look, /** @type {string} */ dir) {
  // Names as bytes: the types give opendir text encodings only, though it takes 'buffer' too.
  const folder = look.fsImpl.opendirSync(dir, { encoding: /** @type {BufferEncoding} */ ('buffer'), bufferSize: 128 });
  try {
    for (let entry, count = 0; (entry = folder.readSync()) !== null;) {
      if (++count > MAX_TOP_ENTRIES) throw REFUSED;
      if (!entry.isSymbolicLink()) continue;
      const name = exactName(entry.name);
      if (name === null) throw REFUSED;
      look.kind(look.flavor.join(dir, name));
    }
  } finally {
    folder.closeSync();
  }
}

function checkConfig(/** @type {Look} */ look, /** @type {string} */ file) {
  if (look.kind(file) === 'absent') return;
  const text = readCapped(look, file, MAX_CONFIG_BYTES).toString('latin1');
  // Security: git follows include.path and includeIf.<condition>.path in a repository's
  // configuration on every run, `git config --no-includes` too, so one that has any is refused.
  if (/\[\s*include/i.test(text)) throw REFUSED;
  // Security: a refs store at a path (extensions.refStorage with a payload) is where status reads
  // the refs, a gitlink's too; a line naming refStorage is refused unless it sets a format alone.
  if (text.split(/\r?\n/).some((line) => /refstorage/i.test(line) && !/^\s*refstorage\s*=\s*(?:files|reftable)\s*$/i.test(line))) {
    throw REFUSED;
  }
}

/**
 * Each alternate object folder `objects/info/alternates` names, and theirs in turn, as git follows
 * them: lines from the objects folder's real path, `#` lines skipped.
 * @param {Look} look
 * @param {string} objects
 * @param {number} depth
 * @param {Set<string>} seen
 */
function checkAlternates(look, objects, depth, seen) {
  const file = look.flavor.join(objects, 'info', 'alternates');
  if (look.kind(file) === 'absent' || depth > MAX_ALTERNATE_DEPTH) return;
  const base = look.real(objects);
  for (const line of pathFile(look, file).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    // Security: git unquotes a C-quoted line; such a line is refused rather than unquoted here.
    if (line.startsWith('"') || seen.size >= MAX_ALTERNATES) throw REFUSED;
    const alternate = namedPath(look, base, line);
    if (seen.has(alternate)) continue;
    seen.add(alternate);
    if (look.kind(alternate) === 'folder') checkAlternates(look, alternate, depth + 1, seen);
  }
}

/**
 * The git folder and common folder a `.git` entry leads to, each walked, with the links in them
 * and their configuration files checked; null when there is no `.git`.
 */
function gitFolders(/** @type {Look} */ look, /** @type {string} */ realBase) {
  const dotGit = look.flavor.join(realBase, '.git');
  const kind = look.kind(dotGit);
  if (kind === 'absent') return null;
  const gitDir = kind === 'folder' ? dotGit : gitDirOfFile(look, realBase, dotGit);
  if (look.kind(gitDir) !== 'folder') throw REFUSED;
  const commonDir = commonDirOf(look, gitDir, kind === 'folder');
  checkLinks(look, gitDir);
  if (commonDir !== gitDir) checkLinks(look, commonDir);
  checkConfig(look, look.flavor.join(commonDir, 'config'));
  checkConfig(look, look.flavor.join(gitDir, 'config.worktree'));
  return { gitDir, commonDir };
}

/**
 * Where git will find the repository of a project's real path, and whether every path it would
 * open from the repository's files is local; NOT_REPOSITORY when no `.git` lies on the way up.
 * @param {string} realPath realLocalFolder's answer; refused when it is no longer a folder with no
 * link along it
 * @param {LookOptions} [options]
 * @returns {RepositoryLook}
 */
function findRepository(realPath, options = {}) {
  try {
    const look = lookFor(options);
    const { flavor } = look;
    // Security: a real path has no link along it, so one along it now was put there after realpath answered.
    if (look.kind(realPath, false) !== 'folder') throw REFUSED;
    let root = realPath;
    while (look.kind(flavor.join(root, '.git')) === 'absent') {
      const parent = flavor.dirname(root);
      if (parent === root) return NOT_REPOSITORY;
      root = parent;
    }
    // Security: git splits GIT_CEILING_DIRECTORIES at the path delimiter, so a parent so spelled sets none.
    if (flavor.dirname(root).includes(look.windows ? ';' : ':')) throw REFUSED;
    const { gitDir, commonDir } = /** @type {{ gitDir: string, commonDir: string }} */ (gitFolders(look, root));
    // Where `.git` is no repository to git, it reads the root itself as a bare one.
    for (const name of ['HEAD', 'objects', 'refs']) look.kind(flavor.join(root, name));
    if (look.kind(flavor.join(root, 'commondir')) === 'other') commonDirOf(look, root);
    const alternates = new Set();
    checkAlternates(look, flavor.join(commonDir, 'objects'), 0, alternates);
    return Object.freeze({ ok: /** @type {const} */ (true), root, gitDir, commonDir, alternates: [...alternates] });
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * Whether every gitlink's `.git` under `root` leads only to local paths, as the repository's own
 * must (gitFolders: status reads a gitlink's configuration with its includes, though not the
 * paths its values name, nor its alternates): the git folders and common folders of those that
 * have a `.git`, whose links below the top walk.js walks, or null. A gitlink with no folder or no
 * `.git` is one git does not open.
 * Security: a gitlink path that leaves the root, or a link along a gitlink's folder, is refused:
 * git reads a relative gitdir from the folder as spelled, which a link would move.
 * @param {string} root
 * @param {readonly string[]} gitlinks paths relative to root, as the index holds them
 * @param {LookOptions} [options]
 * @returns {string[] | null}
 */
function checkGitlinks(root, gitlinks, options = {}) {
  try {
    const look = lookFor(options);
    const folders = new Set();
    for (const gitlink of gitlinks) {
      const folder = look.flavor.join(root, gitlink);
      if (!relativeInside(root, folder, { separator: look.flavor.sep })) return null;
      const kind = look.kind(folder, false);
      const found = kind === 'folder' ? gitFolders(look, folder) : null;
      if (found) folders.add(found.gitDir).add(found.commonDir);
    }
    return [...folders];
  } catch {
    return null;
  }
}

module.exports = { findRepository, checkGitlinks, UNAVAILABLE };
