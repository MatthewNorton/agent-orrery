// @ts-check
'use strict';

// The local-path rule: whether a path is spelled as a local, absolutely rooted project path, and
// the key a project is known by. It reads the spelling only; path-safety.js holds the checks that
// ask the disk.

const path = require('node:path');
const { MAX_PATH_LENGTH } = require('./transcripts/fields');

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
 * and a drive path Windows reads as another one (readsAsAnother).
 */
function isLocalProjectPath(value) {
  if (typeof value !== 'string') return false;
  if (!value || value.length > MAX_PATH_LENGTH || /[\0\r\n]/.test(value)) return false;
  if (/^[\\/]{2}/.test(value)) return false;
  if (/^[A-Za-z]:[\\/]/.test(value)) return !/^[A-Za-z]:[\\/]{2}[?.]/.test(value) && !readsAsAnother(value.slice(2));
  return value.startsWith('/') && !value.includes('\\');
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
 * those are ordinary names.
 * @param {string} rest
 */
function readsAsAnother(rest) {
  return rest.includes(':') || rest.split(/[\\/]/).some((name) => name !== '.' && name !== '..' &&
    (/[. ]$/.test(name) || DEVICE_NAMES.test(name.split('.')[0])));
}

module.exports = { isLocalProjectPath, canonicalProjectPath, pathFromKey };
