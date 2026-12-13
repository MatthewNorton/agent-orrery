// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  validPathString,
  isAbsolutePosixPath,
  isRealLocalFolder,
} = require('../path-safety');
const { rootSpelling } = require('../path-rule');

const ALIAS_SEGMENTS = Object.freeze(['Microsoft', 'WindowsApps', 'wt.exe']);
// macOS: the fixed system launcher opens the stock Terminal app at a directory.
const MAC_OPEN_PATH = '/usr/bin/open';
const MAC_TERMINAL_APP = 'Terminal';
const VALID_FAILURES = new Set(['INVALID', 'UNAVAILABLE', 'FAILED']);

/**
 * @typedef {object} TerminalLauncherOptions
 * @property {string} [platform]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {Pick<typeof fs, 'accessSync' | 'lstatSync' | 'readlinkSync' | 'realpathSync'> &
 *   { constants?: { F_OK: number } }} [fsImpl]
 * @property {(command: string, args: string[], options: object) =>
 *   { unref(): void, once?(event: string, listener: () => void): unknown }} [spawnImpl]
 */

/** @param {TerminalLauncherOptions} [options] */
function createTerminalLauncher(options = {}) {
  /** @type {TerminalLauncherOptions} */
  const settings = options && typeof options === 'object' && !Array.isArray(options)
    ? options : {};
  const platform = Object.hasOwn(settings, 'platform') ? settings.platform : process.platform;
  const env = Object.hasOwn(settings, 'env') ? settings.env : process.env;
  const fsImpl = Object.hasOwn(settings, 'fsImpl') ? settings.fsImpl : fs;
  const spawnImpl = Object.hasOwn(settings, 'spawnImpl') ? settings.spawnImpl : spawn;

  return Object.freeze({
    /** @param {{ cwd?: string }} request */
    async open(request) {
      const cwd = ownCwd(request);
      if (platform === 'darwin') return openMacTerminal({ cwd, fsImpl, spawnImpl });
      // Any other non-Windows host has no terminal adapter: fail closed before the
      // path is judged so the caller reports the control as unavailable, not invalid.
      if (platform !== 'win32') return failure('UNAVAILABLE');
      if (!isAbsoluteWindowsPath(cwd)) return failure('INVALID');

      let terminalPath;
      try {
        terminalPath = resolveWindowsTerminal({ platform, env, fsImpl });
      } catch (error) {
        return failure(error && VALID_FAILURES.has(error.code) ? error.code : 'UNAVAILABLE');
      }

      let spec;
      try {
        spec = buildTerminalSpec({ terminalPath, cwd });
      } catch {
        return failure('INVALID');
      }

      const launched = startIn(cwd, 'win32', fsImpl, () => launchDetached(spawnImpl, spec));
      return launched.ok ? { ok: true, terminal: 'windows-terminal' } : launched;
    },
  });
}

async function openMacTerminal({ cwd, fsImpl, spawnImpl }) {
  if (!isAbsolutePosixPath(cwd)) return failure('INVALID');
  try {
    resolveMacOpen({ fsImpl });
  } catch (error) {
    return failure(error && VALID_FAILURES.has(error.code) ? error.code : 'UNAVAILABLE');
  }
  let spec;
  try {
    spec = buildMacTerminalSpec({ cwd });
  } catch {
    return failure('INVALID');
  }
  const launched = startIn(cwd, 'darwin', fsImpl, () => launchDetached(spawnImpl, spec));
  return launched.ok ? { ok: true, terminal: 'macos-terminal' } : launched;
}

// Security: cwd is the real path the request's check answered (realLocalFolder). Another process
// can swap a folder along it for a link after that check, so it is walked again, with no link
// allowed, just before the terminal starts in it; a swap after this walk is not seen.
function startIn(cwd, platform, fsImpl, launch) {
  return isRealLocalFolder(cwd, { platform, fsImpl }) ? launch() : failure('INVALID');
}

function launchDetached(spawnImpl, spec) {
  if (typeof spawnImpl !== 'function') return failure('FAILED');
  try {
    const child = spawnImpl(spec.command, spec.args, spec.options);
    if (!child || typeof child.unref !== 'function') return failure('FAILED');
    if (typeof child.once === 'function') child.once('error', () => {});
    child.unref();
  } catch {
    return failure('FAILED');
  }
  return { ok: true };
}

/** @param {{ terminalPath?: string, cwd?: string }} [target] */
function buildTerminalSpec({ terminalPath, cwd } = {}) {
  // Security: Windows Terminal splits its arguments at an unescaped `;` into another command, so a
  // folder `C:\p\x;calc` would open a second tab running calc; a cwd holding one is refused.
  if (!isFixedAliasPath(terminalPath) || !isAbsoluteWindowsPath(cwd) || String(cwd).includes(';')) {
    throw launchError('INVALID');
  }

  return {
    command: terminalPath,
    args: ['-d', cwd],
    options: {
      cwd,
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  };
}

/** @param {{ cwd?: string }} [target] */
function buildMacTerminalSpec({ cwd } = {}) {
  if (!isAbsolutePosixPath(cwd)) throw launchError('INVALID');
  return {
    command: MAC_OPEN_PATH,
    args: ['-a', MAC_TERMINAL_APP, cwd],
    options: {
      cwd,
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  };
}

/**
 * @param {{ platform?: string, env?: NodeJS.ProcessEnv,
 *   fsImpl?: TerminalLauncherOptions['fsImpl'] }} [host]
 */
function resolveWindowsTerminal({ platform, env, fsImpl = fs } = {}) {
  if (platform !== 'win32') throw launchError('UNAVAILABLE');
  if (!env || typeof env !== 'object' || !Object.hasOwn(env, 'LOCALAPPDATA')) {
    throw launchError('UNAVAILABLE');
  }

  const descriptor = Object.getOwnPropertyDescriptor(env, 'LOCALAPPDATA');
  const localAppData = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : null;
  // Security: a local drive path (rootSpelling), never a share or a `\??\` path the probe and the
  // spawn would reach.
  if (!rootSpelling(localAppData, 'win32') || !isAbsoluteWindowsPath(localAppData)) throw launchError('UNAVAILABLE');

  const terminalPath = path.win32.join(localAppData, ...ALIAS_SEGMENTS);
  accessOrUnavailable(terminalPath, fsImpl);
  return terminalPath;
}

function resolveMacOpen({ fsImpl = fs } = {}) {
  accessOrUnavailable(MAC_OPEN_PATH, fsImpl);
  return MAC_OPEN_PATH;
}

function accessOrUnavailable(target, fsImpl) {
  try {
    const mode = fsImpl && fsImpl.constants ? fsImpl.constants.F_OK : fs.constants.F_OK;
    if (!fsImpl || typeof fsImpl.accessSync !== 'function') throw launchError('UNAVAILABLE');
    fsImpl.accessSync(target, mode);
  } catch {
    throw launchError('UNAVAILABLE');
  }
}

function ownCwd(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !Object.hasOwn(request, 'cwd')) return null;
  const descriptor = Object.getOwnPropertyDescriptor(request, 'cwd');
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : null;
}

function isAbsoluteWindowsPath(value) {
  return validPathString(value) && path.win32.isAbsolute(value) &&
    path.win32.normalize(value) === value;
}

function isFixedAliasPath(value) {
  if (!isAbsoluteWindowsPath(value)) return false;
  const normalized = path.win32.normalize(value);
  const executable = path.win32.basename(normalized);
  const windowsApps = path.win32.basename(path.win32.dirname(normalized));
  const microsoft = path.win32.basename(path.win32.dirname(path.win32.dirname(normalized)));
  return executable.toLowerCase() === 'wt.exe' &&
    windowsApps.toLowerCase() === 'windowsapps' && microsoft.toLowerCase() === 'microsoft';
}

function failure(code) {
  return { ok: false, code: VALID_FAILURES.has(code) ? code : 'FAILED' };
}

function launchError(code) {
  const error = /** @type {NodeJS.ErrnoException} */ (
    new Error(code === 'INVALID' ? 'Invalid terminal request' : 'Terminal unavailable')
  );
  error.code = code;
  return error;
}

module.exports = {
  createTerminalLauncher,
  buildTerminalSpec,
  buildMacTerminalSpec,
  resolveWindowsTerminal,
  resolveMacOpen,
};
