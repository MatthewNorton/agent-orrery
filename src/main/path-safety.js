// @ts-check
'use strict';

// One shared local-path classifier for the main process (kit 13, task C).
// Where the launchers' former private copies disagreed, the stricter rule wins.
// followRoot and the checks built on it ask the disk with lstat and readlink, which do not follow a
// link they can read. On Windows libuv's lstat stats a reparse point it cannot read as a link (a
// junction to a volume, among others) again, following it (followRoot).

const fs = require('node:fs');
const path = require('node:path');
const { canonicalProjectPath, flavorFor, isLocalProjectPath, isLocalSpelling, pathFlavor, rootSpelling } = require('./path-rule');

const MAX_PATH_LENGTH = 4096;
// NUL and every other C0 control character, plus DEL.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// Security: the links one path may pass through, as many as Linux follows.
const MAX_LINKS = 40;
// Security: the folders one walk may step through, links' targets included. A real root takes
// tens; each step is an lstat on the main thread, so a path a transcript spells costs at most this
// many, whatever its links re-expand to.
const MAX_STEPS = 256;

/** Non-empty string of at most 4096 characters without NUL or other control characters. */
function validPathString(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_LENGTH &&
    !CONTROL_CHARS.test(value);
}

function isDriveRoot(value) {
  return /^[A-Za-z]:\\$/.test(value);
}

/**
 * Absolute local path already in its flavor's normalized form: no trailing separator
 * (drive roots excepted) and no `.` / `..` segments.
 */
function isCanonicalPath(value) {
  if (!validPathString(value)) return false;
  const flavorName = pathFlavor(value);
  if (!flavorName) return false;
  const flavor = path[flavorName];
  if (!flavor.isAbsolute(value) || flavor.normalize(value) !== value) return false;
  if (!isDriveRoot(value) && /[\\/]$/.test(value)) return false;
  const segments = value.split(flavorName === 'win32' ? /[\\/]/ : '/');
  return !segments.some((segment) => segment === '.' || segment === '..');
}

/**
 * isCanonicalPath and the flavor matches the platform. Unlike rootSpelling, it takes a path only
 * in its normal form: the launchers pass and compare paths as they are, so one is refused, not fixed.
 */
function isCanonicalPathFor(value, platform) {
  return isCanonicalPath(value) && flavorFor(value, platform);
}

/** A normalized POSIX-flavored absolute path (`//host/share` is not POSIX-flavored). */
function isAbsolutePosixPath(value) {
  return validPathString(value) && pathFlavor(value) === 'posix' &&
    path.posix.normalize(value) === value;
}

/**
 * A path the app may stat or open, normalized: spelled local and fully qualified for this host
 * (rootSpelling). Null for UNC and device paths, relative paths and non-strings.
 * @param {unknown} value
 * @returns {string | null}
 */
function localAbsolutePath(value) {
  if (!rootSpelling(value, process.platform)) return null;
  const normalized = path.normalize(value);
  return rootSpelling(normalized, process.platform) ? normalized : null;
}

/**
 * @typedef {({ kind: 'absent' | 'refused' | 'unreadable' | 'folder' | 'other' } | { kind: 'link', target: string }) & { dev?: number }} FolderLook
 *   `dev`, lstat's volume, for a folder or a file.
 * @typedef {Map<string, FolderLook>} RootFolders what one walk, or one pass over many roots, has seen
 * @typedef {{ platform?: string, fsImpl?: Pick<typeof fs, 'lstatSync' | 'readlinkSync' | 'realpathSync'>, folders?: RootFolders, links?: boolean }} RootOptions
 *   `links: false` refuses a root with any link along it: a real path has none.
 */

/**
 * Security: a name the disk gives as bytes, as text only when the text gives the same bytes back.
 * A lossy decoding (invalid UTF-8 on POSIX, a lone surrogate on Windows) names another file than
 * the one the kernel follows, so it is none (null). A string, as a test's disk gives, is taken as is.
 * @param {string | Buffer} raw
 * @returns {string | null}
 */
function exactName(raw) {
  if (typeof raw === 'string') return raw;
  const text = raw.toString('utf8');
  return Buffer.from(text, 'utf8').equals(raw) ? text : null;
}

/**
 * What lstat finds at `at`, and readlink for a link, asked once per `folders`.
 * Security: neither follows a link at `at` it can read (on Windows libuv's lstat follows a reparse
 * point it cannot read as a link, as followRoot says), and a link's target is read as the bytes the
 * kernel follows (exactName); one no text gives back is refused.
 * @param {string} at
 * @param {NonNullable<RootOptions['fsImpl']>} fsImpl
 * @param {RootFolders} folders
 * @returns {FolderLook}
 */
function lookAt(at, fsImpl, folders) {
  let seen = folders.get(at);
  if (seen) return seen;
  try {
    const stats = fsImpl.lstatSync(at, { throwIfNoEntry: false });
    if (!stats) seen = { kind: 'absent' };
    else if (!stats.isSymbolicLink()) seen = { kind: stats.isDirectory() ? 'folder' : 'other', dev: stats.dev };
    else {
      const target = exactName(fsImpl.readlinkSync(at, { encoding: 'buffer' }));
      seen = target === null ? { kind: 'refused' } : { kind: 'link', target };
    }
  } catch (error) {
    seen = { kind: error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? 'absent' : 'unreadable' };
  }
  folders.set(at, seen);
  return seen;
}

/**
 * Where a project root leads: 'refused' when its spelling fails rootSpelling, a link target's
 * along it fails the rule (isLocalSpelling, which leaves its `.` and `..` names to the walk) or is
 * not in the platform's syntax, or the walk passes MAX_LINKS links or MAX_STEPS steps;
 * 'unreadable' when lstat or readlink fails on a folder on the way (a permission error); 'absent'
 * when it stops at a missing folder; otherwise 'folder' or 'other', as lstat answers for the
 * folder it ends at.
 * Security: each folder on the way is looked at with lstat, and a link's target read with readlink;
 * neither follows a link it can read (on Windows each opens the link itself), and a target is
 * checked before anything past the link is looked at, where stat and realpath would reach the
 * target first. Windows resolves `..` by the spelling, POSIX at the folder reached. On Windows
 * libuv's lstat stats a reparse point it cannot read as a link (a junction to a volume, among
 * others) again, following it, so it reports what the point leads to, a folder for a volume, and
 * the walk goes through it as one: where such a point leads rests on the kernel, not on the rule.
 * A relative link is read from realpath of the folder walked, which is where Windows reads it
 * from, and realpath opens only folders the walk has looked at; past a mount point no name of the
 * target may take it above the mount folder, even on its way back below it (climbsAboveMount).
 * @param {unknown} value
 * @param {RootOptions} [options]
 * @returns {'refused' | 'unreadable' | 'absent' | 'folder' | 'other'}
 */
function followRoot(value, { platform = process.platform, fsImpl = fs, folders = new Map(), links: follow = true } = {}) {
  const windows = platform === 'win32';
  const flavor = windows ? path.win32 : path.posix;
  if (!rootSpelling(value, platform)) return 'refused';
  let reached = '';
  /** @type {string[]} */
  let pending = [];
  const walk = (/** @type {string} */ start) => {
    const spelled = windows ? flavor.normalize(start) : start;
    reached = flavor.parse(spelled).root;
    pending = spelled.slice(reached.length).split(flavor.sep).filter((name) => name && name !== '.');
  };
  walk(value);
  for (let links = 0, steps = 0; pending.length > 0;) {
    if (++steps > MAX_STEPS) return 'refused';
    const name = /** @type {string} */ (pending.shift());
    if (name === '..') {
      reached = flavor.dirname(reached);
      continue;
    }
    const at = reached.endsWith(flavor.sep) ? reached + name : reached + flavor.sep + name;
    const seen = lookAt(at, fsImpl, folders);
    if (seen.kind === 'absent' || seen.kind === 'refused' || seen.kind === 'unreadable') return seen.kind;
    if (seen.kind !== 'link') {
      // A file has nothing under it.
      if (seen.kind === 'other' && pending.length > 0) return 'absent';
      reached = at;
      continue;
    }
    // Security: a real path has no link, so one along it now was put there after realpath answered.
    if (!follow || ++links > MAX_LINKS) return 'refused';
    // The rest of the path, now under the target; a relative target is read from the link's folder.
    const { target } = seen;
    let next;
    if (windows) {
      const folder = flavor.isAbsolute(target) ? '' : realFolder(reached, fsImpl);
      if (folder === null || (folder && climbsAboveMount(reached, target, fsImpl, folders))) return 'refused';
      next = flavor.join(folder ? flavor.join(folder, target) : target, ...pending);
    } else {
      const base = target.startsWith('/') ? target : `${reached.replace(/\/$/, '')}/${target}`;
      // Security: the trailing slashes go by one pattern anchored at both ends, one pass however many.
      next = [base.replace(/^(.*[^/])?\/*$/s, '$1'), ...pending].join('/') || '/';
    }
    // Security: a target may hold `.` and `..` names, which the walk resolves; the rest of the rule holds it.
    if (!isLocalSpelling(next) || !flavorFor(next, platform)) return 'refused';
    walk(next);
  }
  const end = lookAt(reached, fsImpl, folders);
  return end.kind === 'link' ? 'refused' : end.kind;
}

/** Whether a followRoot answer refuses the path: 'refused', or 'unreadable' on the way. */
function isRefused(/** @type {string} */ kind) {
  return kind === 'refused' || kind === 'unreadable';
}

/**
 * Where Windows holds a folder the walk has reached, or null when realpath fails.
 * @param {string} folder
 * @param {NonNullable<RootOptions['fsImpl']>} fsImpl
 * @returns {string | null}
 */
function realFolder(folder, fsImpl) {
  try {
    // Security: the answer as the bytes Windows holds (exactName); one no text gives back is none.
    return exactName(fsImpl.realpathSync.native(folder, { encoding: 'buffer' }));
  } catch {
    return null;
  }
}

/**
 * Security: whether a relative link target in the Windows folder `reached` goes above the deepest
 * mount point along it, a folder on another volume than its parent's (lstat follows one it cannot
 * read as a link), at any of its names, even to come back below it: the depth below the mount
 * starts at the names `reached` has past it, and each `..` takes one off, each other name adds one.
 * Windows reads the target's `..` on the mounted volume, while realpath may answer the mount
 * folder's path, whose `..` is on the volume above.
 * @param {string} reached
 * @param {string} target
 * @param {NonNullable<RootOptions['fsImpl']>} fsImpl
 * @param {RootFolders} folders
 */
function climbsAboveMount(reached, target, fsImpl, folders) {
  // depth -1: no mount point along `reached`.
  let at = path.win32.parse(reached).root, dev = lookAt(at, fsImpl, folders).dev, depth = -1;
  for (const name of reached.slice(at.length).split('\\').filter(Boolean)) {
    at = path.win32.join(at, name);
    const here = lookAt(at, fsImpl, folders).dev;
    if (here !== dev) [depth, dev] = [0, here];
    else if (depth >= 0) depth++;
  }
  if (depth < 0) return false;
  for (const name of target.split(/[\\/]/)) {
    depth += name === '..' ? -1 : name && name !== '.' ? 1 : 0;
    if (depth < 0) return true;
  }
  return false;
}

/**
 * Whether a project path is a folder on a local disk now, so the main process may stat, list or
 * open it, or start a shell, a terminal or git in it: its spelling, and every link target along it,
 * pass rootSpelling, and the walk ends at a folder (followRoot). A file, a link to one, or a
 * missing folder is none: realpath and readdir would open the spelling the walk did not finish.
 * @param {unknown} value
 * @param {RootOptions} [options]
 * @returns {boolean}
 */
function isLocalDirectory(value, options) {
  // Security: the one check before a project folder is stat'd, listed, opened or started in.
  return followRoot(value, options) === 'folder';
}

/**
 * The real path of a project root that is a local folder now, or null. Security: realpath opens
 * the root only once the walk ends at a folder (isLocalDirectory), and the folder it answers is
 * walked too (localReal), so one on a mapped network drive, a UNC path to realpath, is none.
 * @param {unknown} value
 * @param {RootOptions} [options]
 * @returns {string | null}
 */
function realLocalFolder(value, options = {}) {
  return lookUpRealFolder(value, options).real;
}

/**
 * realLocalFolder's answer and, when it has none, why: the walk's answer, 'unreadable' when
 * realpath failed, or 'refused' when the real path is no local folder.
 * @param {unknown} value
 * @param {RootOptions} [options]
 * @returns {{ real: string, why: 'folder' } | { real: null, why: 'refused' | 'unreadable' | 'absent' | 'other' }}
 */
function lookUpRealFolder(value, options = {}) {
  const walked = followRoot(value, options);
  if (walked !== 'folder') return { real: null, why: walked };
  let real;
  try {
    real = localReal((options.fsImpl || fs).realpathSync.native(String(value), { encoding: 'buffer' }), options);
  } catch {
    return { real: null, why: 'unreadable' };
  }
  return real ? { real, why: 'folder' } : { real: null, why: 'refused' };
}

/**
 * realLocalFolder with realpath asked through a promise, so realpath itself does not hold the main
 * thread; the walks before and after it stay synchronous (followRoot), and a slow drive still holds
 * those. Security: as realLocalFolder, realpath opens the root only once the walk ends at a folder.
 * @param {unknown} value
 * @param {RootOptions & { fsImpl?: { promises: { realpath(p: string, o?: object): Promise<string | Buffer> } } }} [options]
 * @returns {Promise<string | null>}
 */
async function realLocalFolderAsync(value, options = {}) {
  if (!isLocalDirectory(value, options)) return null;
  try {
    return localReal(await (options.fsImpl || fs).promises.realpath(String(value), { encoding: 'buffer' }), options);
  } catch {
    return null;
  }
}

/**
 * Security: realpath's answer, read as the bytes the disk holds (exactName) and normalized, when
 * it is still a local folder with no link along it (isRealLocalFolder), else null.
 * @param {string | Buffer} answer
 * @param {RootOptions} options
 */
function localReal(answer, options) {
  const text = exactName(answer);
  if (text === null) return null;
  const real = ((options.platform || process.platform) === 'win32' ? path.win32 : path.posix).normalize(text);
  return isRealLocalFolder(real, options) ? real : null;
}

/**
 * Whether a real path (realLocalFolder's answer) is still a local folder with no link along it.
 * Security: a caller walks it so just before it starts a process there, with no await between.
 * @param {unknown} real
 * @param {RootOptions} [options]
 */
function isRealLocalFolder(real, options = {}) {
  return followRoot(real, { ...options, links: false }) === 'folder';
}

/** candidate equals or lies beneath root; both canonical and of the same flavor. */
function isInsidePath(root, candidate) {
  if (!isCanonicalPath(root) || !isCanonicalPath(candidate)) return false;
  const flavorName = pathFlavor(root);
  if (pathFlavor(candidate) !== flavorName) return false;
  const flavor = path[flavorName];
  // Fold case for every flavor: Windows and the default macOS volume format are
  // case-insensitive, and folding on a case-sensitive host only fails closed.
  const relative = flavor.relative(root.toLowerCase(), candidate.toLowerCase());
  return relative === '' || (!flavor.isAbsolute(relative) && relative !== '..' &&
    !relative.startsWith(`..${flavor.sep}`));
}

/**
 * file relative to root, joined with `separator`, or null unless it lies strictly beneath
 * root. Both must be absolute in one path syntax (pathFlavor), a POSIX file's leading slashes
 * taken as one. The syntax, and with it Windows case folding, comes from root's own text, so
 * every host agrees. Case folding only decides containment: the result keeps the file's own casing.
 * @param {unknown} root
 * @param {unknown} file
 * @param {{ separator?: string }} [options]
 * @returns {string | null}
 */
function relativeInside(root, file, { separator = path.sep } = {}) {
  if (typeof root !== 'string' || typeof file !== 'string') return null;
  const flavorName = pathFlavor(root);
  if (!flavorName) return null;
  const windows = flavorName === 'win32';
  const flavor = path[flavorName];
  const normalizedRoot = flavor.normalize(root);
  const normalizedFile = flavor.normalize(file);
  // Security: a relative path, or a Windows path with no drive, would resolve against the process's
  // working folder or its drive, which says nothing about where a transcript's file is. A POSIX
  // file is judged as the system opens it, its leading slashes one ('//home/u/a' is '/home/u/a');
  // under a Windows root, '//host/share' names a share, in no project.
  if (pathFlavor(windows ? file : normalizedFile) !== flavorName) return null;
  const comparableRoot = windows ? normalizedRoot.toLowerCase() : normalizedRoot;
  const comparableFile = windows ? normalizedFile.toLowerCase() : normalizedFile;
  const rel = flavor.relative(comparableRoot, comparableFile);
  if (!rel || rel === '..' || rel.startsWith(`..${flavor.sep}`) || flavor.isAbsolute(rel)) return null;
  // win32.relative also ignores case and answers in the file's casing; use it only if it agrees.
  const cased = windows ? flavor.relative(normalizedRoot, normalizedFile) : rel;
  return (cased.toLowerCase() === rel.toLowerCase() ? cased : rel).replace(/[\\/]+/g, separator);
}

module.exports = {
  validPathString,
  isCanonicalPath,
  isCanonicalPathFor,
  isAbsolutePosixPath,
  localAbsolutePath,
  followRoot,
  isRefused,
  isLocalDirectory,
  exactName,
  realLocalFolder,
  lookUpRealFolder,
  realLocalFolderAsync,
  isRealLocalFolder,
  isInsidePath,
  relativeInside,
  // Re-exported unchanged from path-rule.js, which owns them.
  pathFlavor,
  isLocalProjectPath,
  canonicalProjectPath,
};
