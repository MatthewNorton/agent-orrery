// @ts-check
'use strict';

// The app's own look at a repository before git runs in it. Git finds a repository by the first
// `.git` entry above the project folder and then opens paths that files in the repository name: a
// `.git` file's gitdir, `commondir`, object alternates, and the files a configuration include
// names. Each path is read here as git reads it, held to the local-path rule and walked with
// followRoot (each link along it read with readlink and its target held to the rule too), so a
// repository that names a share or device path is refused before git could open it. The links at
// the top of the git folder and the common folder are walked the same way, and so is each
// gitlink's `.git` and each submodule git folder below `modules` (checkGitlinks); the links below
// them are walk.js's.

const fs = require('node:fs');
const { exactName, followRoot, isRefused, realLocalFolder, relativeInside } = require('../path-safety');
const { isShareSpelling, platformPath } = require('../path-rule');
const { opendirBytesSync } = require('../shared/byte-names');

// Git's own limit on chained alternates: a file this deep is read, its lines are not followed.
const MAX_ALTERNATE_DEPTH = 5;
// Security: the alternate object folders one repository may name, all depths together.
const MAX_ALTERNATES = 64;
// A `.git` file, a commondir file or an alternates file; and a configuration file.
const MAX_PATH_FILE_BYTES = 64 * 1024;
const MAX_CONFIG_BYTES = 1024 * 1024;
// Security: the entries a look lists at the top of a git folder, on the main thread; past it, refused.
const MAX_TOP_ENTRIES = 1024;
// Security: the submodule git folders below `modules` one look checks, and the entries it lists to
// find them, on the main thread; past either, refused.
const MAX_MODULES = 64;
const MAX_MODULE_ENTRIES = 4096;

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

/** Each entry of the folder `dir`, read a few at a time; refused past MAX_TOP_ENTRIES. */
function* entriesOf(/** @type {Look} */ look, /** @type {string} */ dir) {
  const folder = opendirBytesSync(dir, { fsImpl: look.fsImpl, bufferSize: 128 });
  try {
    for (let entry, count = 0; (entry = folder.readSync()) !== null;) {
      if (++count > MAX_TOP_ENTRIES) throw REFUSED;
      yield entry;
    }
  } finally {
    folder.closeSync();
  }
}

/** An entry's name; refused when no text gives it back. */
function nameOf(/** @type {fs.Dirent<Buffer>} */ entry) {
  const name = exactName(entry.name);
  if (name === null) throw REFUSED;
  return name;
}

/** Every link at the top of the folder `dir` is walked: its target is held to the rule. */
function checkLinks(/** @type {Look} */ look, /** @type {string} */ dir) {
  for (const entry of entriesOf(look, dir)) {
    if (entry.isSymbolicLink()) look.kind(look.flavor.join(dir, nameOf(entry)));
  }
}

/** A configuration file's bytes as text, less a UTF-8 byte order mark first, which git skips; '' when there is none. */
function configText(/** @type {Look} */ look, /** @type {string} */ file) {
  return look.kind(file) === 'absent' ? '' : readCapped(look, file, MAX_CONFIG_BYTES).toString('latin1').replace(/^\u00ef\u00bb\u00bf/, '');
}

function checkConfig(/** @type {Look} */ look, /** @type {string} */ file) {
  const text = configText(look, file);
  // Security: git follows include.path and includeIf.<condition>.path in a repository's
  // configuration on every run, `git config --no-includes` too, so one that has any is refused: a
  // section header where git reads one, at a line's start or after another header's `]`.
  if (text.split(/\r?\n/).some((line) => /(?:^|\])\s*\[\s*include/i.test(line))) throw REFUSED;
  // Security: a refs store at a path (extensions.refStorage with a payload) is where status reads
  // the refs, a gitlink's too; a line with a refStorage key is refused unless it sets a format alone.
  if (text.split(/\r?\n/).some((line) => /(?:^|\])\s*refstorage\s*(?:[=;#\\]|$)/i.test(line)
    && !/^\s*refstorage\s*=\s*(?:files|reftable)\s*$/i.test(line))) throw REFUSED;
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
 * The git folder and common folder the `.git` entry `at` leads to (a folder, or a gitdir file read
 * from `realBase`), each walked, with the links in them and their configuration files checked.
 * @param {Look} look
 * @param {string} at
 * @param {string} kind look.kind's answer for `at`
 * @param {string} realBase
 */
function checkGitDir(look, at, kind, realBase) {
  const gitDir = kind === 'folder' ? at : gitDirOfFile(look, realBase, at);
  if (look.kind(gitDir) !== 'folder') throw REFUSED;
  const commonDir = commonDirOf(look, gitDir, kind === 'folder');
  checkLinks(look, gitDir);
  if (commonDir !== gitDir) checkLinks(look, commonDir);
  checkConfig(look, look.flavor.join(commonDir, 'config'));
  checkConfig(look, look.flavor.join(gitDir, 'config.worktree'));
  return { gitDir, commonDir };
}

/** checkGitDir for the `.git` in `realBase`; null when there is none. */
function gitFolders(/** @type {Look} */ look, /** @type {string} */ realBase) {
  const dotGit = look.flavor.join(realBase, '.git');
  const kind = look.kind(dotGit);
  return kind === 'absent' ? null : checkGitDir(look, dotGit, kind, realBase);
}

/**
 * Security: when a gitlink's `.git` fails git's own repository check, status reads the gitlink
 * from `modules/<name>` below the git folder instead, <name> taken from `.gitmodules` in the work
 * tree, the index or HEAD. So each folder below `modules` that holds HEAD is checked as a gitlink's
 * git folder (checkGitDir) and its folders added to `folders`; it must be one git takes for a git
 * folder (HEAD naming a ref or an object, objects and refs folders), and is not looked into: git
 * 2.54 refuses a name inside another, and for an older git checkUsable keeps git from falling back
 * to `modules`. A folder that holds no HEAD is looked into; a link or a file, which git would read
 * as a gitdir file, is refused.
 * @param {Look} look
 * @param {Iterable<string>} bases the repository's git folder and common folder
 * @param {Set<string>} folders
 */
function checkModules(look, bases, folders) {
  const { flavor } = look;
  let entries = 0;
  let modules = 0;
  for (const base of bases) {
    const stack = [flavor.join(base, 'modules')];
    if (look.kind(stack[0]) === 'absent') continue;
    while (stack.length) {
      const folder = /** @type {string} */ (stack.pop());
      for (const entry of entriesOf(look, folder)) {
        // A link is no folder entry either.
        if (++entries > MAX_MODULE_ENTRIES || !entry.isDirectory()) throw REFUSED;
        const at = flavor.join(folder, nameOf(entry));
        const head = flavor.join(at, 'HEAD');
        if (look.kind(head) === 'absent') {
          stack.push(at);
          continue;
        }
        if (++modules > MAX_MODULES) throw REFUSED;
        const found = checkGitDir(look, at, 'folder', folder);
        if (!/^(?:ref:\s*refs\/|[0-9a-f]{40})/i.test(pathLine(look, head))
          || ['objects', 'refs'].some((name) => look.kind(flavor.join(found.commonDir, name)) !== 'folder')) throw REFUSED;
        folders.add(found.gitDir).add(found.commonDir);
      }
    }
  }
}

/**
 * Security: git reads a gitlink from below `modules` only when its own `.git` is no repository to
 * git, so that is refused unless git surely takes it for one: HEAD a file, not a link, naming a ref
 * or a whole object, and objects and refs folders in its common folder. For a git older than 2.54
 * (`older`), which takes a name there inside another submodule's git folder, also no repository
 * format past 1 and no extensions, and a HEAD of 40 hex digits only where the repository's own
 * configuration names no object format (`ownFormat`): git may read HEAD by the repository's.
 * @param {Look} look
 * @param {{ gitDir: string, commonDir: string }} found
 */
function checkUsable(look, found, /** @type {boolean} */ older, /** @type {boolean} */ ownFormat) {
  const { flavor } = look;
  const { gitDir, commonDir } = found;
  const head = flavor.join(gitDir, 'HEAD');
  look.kind(head);
  if (look.fsImpl.lstatSync(head).isSymbolicLink()) throw REFUSED;
  const text = pathFile(look, head);
  const detached = /^([0-9a-f]{40}|[0-9a-f]{64})\r?\n?$/.exec(text);
  const object = detached !== null && (detached[1].length === 64 || !(older && ownFormat));
  if (!/^ref:[ \t]*refs\//.test(text) && !object) throw REFUSED;
  if (['objects', 'refs'].some((name) => look.kind(flavor.join(commonDir, name)) !== 'folder')) throw REFUSED;
  if (!older) return;
  const config = configText(look, flavor.join(commonDir, 'config'));
  if (config.split(/\r?\n/).some((line) => /(?:^|\])\s*\[\s*extensions/i.test(line)
    || (/(?:^|\])\s*repositoryformatversion\s*(?:[=;#\\]|$)/i.test(line) && !/^\s*repositoryformatversion\s*=\s*[01]\s*$/i.test(line)))) throw REFUSED;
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
    // Security: the local-path rule takes no dot folder of the POSIX root (path-rule.js), so `/.git` is
    // asked of lstat alone, which follows no link: with none no repository lies above; one is refused.
    const top = () => { if (look.fsImpl.lstatSync('/.git', { throwIfNoEntry: false })) throw REFUSED; return 'absent'; };
    while ((root === '/' ? top() : look.kind(flavor.join(root, '.git'))) === 'absent') {
      const parent = flavor.dirname(root);
      if (parent === root) return NOT_REPOSITORY;
      root = parent;
    }
    // Security: git splits GIT_CEILING_DIRECTORIES at the path delimiter, so a parent so spelled sets none.
    if (flavor.dirname(root).includes(look.windows ? ';' : ':')) throw REFUSED;
    const found = gitFolders(look, root);
    if (!found) throw REFUSED;
    const { gitDir, commonDir } = found;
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
 * Whether every gitlink's `.git` in `repo` leads only to local paths, as the repository's own
 * must (gitFolders: status reads a gitlink's configuration with its includes and its refs store,
 * though not the other paths its values name, nor its alternates), and so does every submodule
 * git folder below `modules` (checkModules): the git folders and common folders of both, whose
 * links below the top walk.js walks, or null. A gitlink with no folder or no `.git` is one git does
 * not open; one with a `.git` git might not take for a repository is refused (checkUsable).
 * Security: a gitlink path that leaves the root, or a link along a gitlink's folder, is refused:
 * git reads a relative gitdir from the folder as spelled, which a link would move.
 * @param {Pick<Repository, 'root' | 'gitDir' | 'commonDir'>} repo
 * @param {readonly string[]} gitlinks paths relative to the root, as the index holds them
 * @param {LookOptions & { nestedModulesRefused?: boolean }} [options] nestedModulesRefused: the
 * git that runs refuses a submodule git folder inside another's (git 2.54 or newer)
 * @returns {string[] | null}
 */
function checkGitlinks(repo, gitlinks, options = {}) {
  try {
    const look = lookFor(options);
    const { root } = repo;
    const folders = new Set();
    const older = options.nestedModulesRefused !== true;
    const ownFormat = older && gitlinks.length > 0
      && /(?:^|\])\s*objectformat\s*(?:[=;#\\]|$)/im.test(configText(look, look.flavor.join(repo.commonDir, 'config')));
    for (const gitlink of gitlinks) {
      const folder = look.flavor.join(root, gitlink);
      if (!relativeInside(root, folder, { separator: look.flavor.sep })) return null;
      const kind = look.kind(folder, false);
      const found = kind === 'folder' ? gitFolders(look, folder) : null;
      if (!found) continue;
      checkUsable(look, found, older, ownFormat);
      folders.add(found.gitDir).add(found.commonDir);
    }
    if (gitlinks.length) {
      // Security: status reads the submodule names from it; one that is a link, which git never tracks, is refused.
      look.kind(look.flavor.join(root, '.gitmodules'), false);
      checkModules(look, new Set([repo.gitDir, repo.commonDir]), folders);
    }
    return [...folders];
  } catch {
    return null;
  }
}

module.exports = { findRepository, checkGitlinks, UNAVAILABLE };
