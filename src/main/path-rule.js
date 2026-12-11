// @ts-check
'use strict';

// The local-path rule: whether a path is spelled as a local, absolutely rooted project path, and
// the key a project is known by. It reads the spelling only; path-safety.js holds the checks that
// ask the disk.

const path = require('node:path');
const { MAX_PATH_LENGTH } = require('./transcripts/fields');

// Folders whose lookup mounts a network share: macOS /net (autofs -hosts, often on Linux too) and
// /Network/Servers, also by the Data volume's spelling.
const AUTOMOUNTS = Object.freeze(['/net', '/network', '/system/volumes/data/net', '/system/volumes/data/network']);
// Linux's process folders, whose links the kernel follows to an object, not to the text readlink gives.
const PROCESS_FOLDERS = Object.freeze(['/proc']);
// A reserved folder is at most this many names deep (/System/Volumes/Data/Network).
const RESERVED_DEPTH = 4;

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

/** Whether the path's syntax (pathFlavor) is the platform's: a drive path on Windows, `/…` elsewhere. */
function flavorFor(value, platform) {
  return pathFlavor(value) === (platform === 'win32' ? 'win32' : 'posix');
}

/**
 * Produce a host-independent comparison key without consulting the host OS or
 * filesystem. Windows paths are case-folded; POSIX paths retain case.
 */
function canonicalProjectPath(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!isLocalProjectPath(input)) return null;

  const windows = /^[A-Za-z]:[\\/]/.test(input) || input.includes('\\');
  if (windows) {
    const normalized = path.win32.normalize(input)
      .replace(/\\/g, '/')
      .replace(/\/$/, (suffix, offset, whole) => whole.length === 3 ? suffix : '')
      .toLowerCase();
    return `win:${normalized}`;
  }

  const normalized = path.posix.normalize(input.replace(/\/+/g, '/'));
  return `posix:${normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized}`;
}

/**
 * The filesystem path a canonical key stands for; Windows keys lost their casing.
 * @param {string} key
 * @returns {string | null}
 */
function pathFromKey(key) {
  const p = key.startsWith('win:') ? path.win32.normalize(key.slice(4))
    : key.startsWith('posix:') ? key.slice(6) : null;
  // Security: a key from a state file is not trusted more than a transcript cwd; a UNC or
  // device path would otherwise reach realpath at startup.
  return isLocalProjectPath(p) ? p : null;
}

/**
 * Accept only a local, absolutely rooted project path: a drive-letter root or a
 * single-slash POSIX root. Transcript content is attacker-controlled, and any
 * stat/exists/realpath on a UNC (`\\host\share`), `//host/share`, or `\\?\`
 * device path would make the host open a network connection (SMB/NTLM
 * forced-authentication) without user interaction. Reject those at the boundary,
 * a drive path Windows reads as another one (readsAsAnother), and a POSIX path
 * spelled through a folder no project lives in (throughReservedFolder).
 */
function isLocalProjectPath(value) {
  if (typeof value !== 'string') return false;
  if (!value || value.length > MAX_PATH_LENGTH || /[\0\r\n]/.test(value)) return false;
  if (/^[\\/]{2}/.test(value)) return false;
  // Security: a drive path is held to the Windows-name rule and a POSIX one to the reserved
  // folders, on every host, so a spelling is no local path anywhere it reads as another one.
  if (/^[A-Za-z]:[\\/]/.test(value)) return !/^[A-Za-z]:[\\/]{2}[?.]/.test(value) && !readsAsAnother(value.slice(2));
  return value.startsWith('/') && !value.includes('\\') && !throughReservedFolder(value);
}

/**
 * Security: whether a POSIX path is spelled through a folder no project lives in: one that mounts
 * a network share (AUTOMOUNTS), Linux's process folders (PROCESS_FOLDERS), or a top-level folder
 * whose name starts with a dot, which macOS reads as another path (`/.vol/…`, `/.nofollow/…`).
 * Each folder the spelling passes through counts, since `..` steps back only after it:
 * `/net/host/../../srv` mounts host's shares. Names compare after NFKC and lower case, as a
 * case-insensitive volume may match them. This reads the spelling only; a link along the path
 * is not looked at here.
 * @param {string} value
 */
function throughReservedFolder(value) {
  /** @type {(string | null)[]} the names reached, each among the first RESERVED_DEPTH folded once */
  const reached = [];
  for (const name of value.split('/')) {
    if (!name || name === '.') continue;
    if (name === '..') {
      reached.pop();
      continue;
    }
    // Security: transcript text reaches here on every signal, so a name past the depth a reserved
    // folder can have is counted, not folded: folds stay linear in the path's length.
    if (reached.length >= RESERVED_DEPTH) {
      reached.push(null);
      continue;
    }
    reached.push(name.normalize('NFKC').toLowerCase());
    const spelled = `/${reached.join('/')}`;
    if (spelled.startsWith('/.')) return true;
    const under = (/** @type {string} */ folder) => spelled === folder || spelled.startsWith(`${folder}/`);
    if (AUTOMOUNTS.some(under) || PROCESS_FOLDERS.some(under)) return true;
  }
  return false;
}

// The DOS device names Win32 reads in any folder, compared without the extension, spaces after
// them allowed. Security: one pattern anchored at both ends, so a long run of spaces costs one pass.
const DEVICE_NAMES = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$) *$/i;

/**
 * Security: whether Windows reads a drive path, past its drive, as another one. Node reaches each
 * name as spelled, but the Win32 parse (the shell, a process's working folder, git) drops a name's
 * trailing dots and spaces and reads a `:` as a stream, so a folder `run.js.` beside a file `run.js`
 * is the folder to one and the file to the other. It also reads a DOS device name (`NUL`, `CON`,
 * `COM1`, with an extension or spaces before it too) as that device wherever its folder exists. It
 * goes by the spelling, so every host agrees. A POSIX path is not held to it: on macOS and Linux
 * those are ordinary names, and on Windows no POSIX spelling is a root (rootSpelling).
 * @param {string} rest
 */
function readsAsAnother(rest) {
  return rest.includes(':') || rest.split(/[\\/]/).some((name) => name !== '.' && name !== '..' &&
    (/[. ]$/.test(name) || DEVICE_NAMES.test(name.split('.')[0])));
}

/**
 * A project root's spelling, before the disk is asked: local (isLocalProjectPath) and fully
 * qualified for the platform, a drive path on Windows, where `/x` and `\x` resolve against the
 * current drive, and a single-slash path elsewhere.
 * @param {unknown} value
 * @param {string} platform
 * @returns {value is string}
 */
function rootSpelling(value, platform) {
  return typeof value === 'string' && isLocalProjectPath(value) && flavorFor(value, platform);
}

module.exports = { isLocalProjectPath, canonicalProjectPath, pathFromKey, pathFlavor, flavorFor, rootSpelling };
