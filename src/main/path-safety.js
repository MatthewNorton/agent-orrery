// @ts-check
'use strict';

// One shared local-path classifier for the main process (kit 13, task C).
// Where the launchers' former private copies disagreed, the stricter rule wins.
// isLocalDirectory is its one check that asks the disk.

const fs = require('node:fs');
const path = require('node:path');
const { isLocalProjectPath, canonicalProjectPath } = require('./path-rule');

const MAX_PATH_LENGTH = 4096;
// NUL and every other C0 control character, plus DEL.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Path syntax from the value itself: 'win32' for a drive-rooted `X:\…` / `X:/…`,
 * 'posix' for `/…`, otherwise null. UNC (`\\host\share`) and `//host/share` are null.
 */
function pathFlavor(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (/^[A-Za-z]:[\\/]/.test(value)) return 'win32';
  if (value.startsWith('/') && !value.startsWith('//')) return 'posix';
  return null;
}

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

/** isCanonicalPath and the flavor matches the platform (`win32` ↔ 'win32', else 'posix'). */
function isCanonicalPathFor(value, platform) {
  return isCanonicalPath(value) && pathFlavor(value) === (platform === 'win32' ? 'win32' : 'posix');
}

/** A normalized POSIX-flavored absolute path (`//host/share` is not POSIX-flavored). */
function isAbsolutePosixPath(value) {
  return validPathString(value) && pathFlavor(value) === 'posix' &&
    path.posix.normalize(value) === value;
}

/**
 * A path the app may stat or open, normalized: absolute and on a local disk. Null for UNC and
 * device paths (see isLocalProjectPath), relative paths and non-strings.
 * @param {unknown} value
 * @returns {string | null}
 */
function localAbsolutePath(value) {
  if (typeof value !== 'string' || !isLocalProjectPath(value)) return null;
  const normalized = path.normalize(value);
  return isLocalProjectPath(normalized) && path.isAbsolute(normalized) ? normalized : null;
}

/**
 * Whether a project path is a folder on a local disk now: local by its spelling and in this host's
 * path syntax, and a folder by stat, which follows a link to one. A file, or a link to one, is none.
 * @param {unknown} value
 * @returns {boolean}
 */
function isLocalDirectory(value) {
  // Security: never stat a UNC or device path (forced SMB authentication), see isLocalProjectPath.
  // Only a path in this host's syntax: Windows reads `/p/run.cmd.` on the current drive, where the
  // Windows-name rule, which holds drive paths only, never saw it.
  if (typeof value !== 'string' || !isLocalProjectPath(value)) return false;
  if (pathFlavor(value) !== (process.platform === 'win32' ? 'win32' : 'posix')) return false;
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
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
  pathFlavor,
  validPathString,
  isCanonicalPath,
  isCanonicalPathFor,
  isAbsolutePosixPath,
  localAbsolutePath,
  isLocalDirectory,
  isInsidePath,
  relativeInside,
  // Re-exported unchanged from path-rule.js, which owns them.
  isLocalProjectPath,
  canonicalProjectPath,
};
