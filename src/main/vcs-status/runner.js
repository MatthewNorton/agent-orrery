// @ts-check
'use strict';

// How the app starts git in a project folder: the program by its absolute path, the flags and the
// environment every run gets, and the limits on time and output.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { boundedInteger } = require('../shared/values');
const { runBoundedProcess } = require('../shared/bounded-process');
const { rootSpelling } = require('../path-rule');

/** @import { ProcessLimits } from '../shared/bounded-process' */

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
// Security: the hooks folder every run is pointed at, which the app never makes.
const NO_HOOKS = path.join(__dirname, 'no-hooks');
// Security: inherited variables that would send git to another repository than the folder's.
const REPOSITORY_VARIABLES = Object.freeze([
  'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]);

function windowsHost(platform) {
  return platform === 'win32';
}

/**
 * An environment variable's value; Windows names compare without case.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {string} platform
 */
function envValue(env, name, platform) {
  if (!windowsHost(platform)) return env[name];
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

/**
 * Security: git's absolute path, from the first PATH folder that holds it, or null. Only folders
 * spelled local and absolute count (rootSpelling), so an empty or relative entry never stands for
 * the working folder, and spawn gets a path it does not search for: on Windows libuv looks in the
 * working folder before PATH for a bare name.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ platform?: string, fsImpl?: Pick<typeof fs, 'statSync' | 'accessSync'> }} [options]
 * @returns {string | null}
 */
function findGit(env, { platform = process.platform, fsImpl = fs } = {}) {
  const windows = windowsHost(platform);
  const flavor = windows ? path.win32 : path.posix;
  for (const folder of String(envValue(env, 'PATH', platform) || '').split(windows ? ';' : ':')) {
    if (!rootSpelling(folder, platform)) continue;
    const candidate = flavor.join(folder, windows ? 'git.exe' : 'git');
    try {
      if (!fsImpl.statSync(candidate).isFile()) continue;
      if (!windows) fsImpl.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

function gitArgs(dir, commandArgs) {
  return [
    // Security: no pager, no fsmonitor program, no bare repository found by discovery, no
    // transport, and hooks looked for in a folder that does not exist.
    '--no-pager',
    '-c', 'core.fsmonitor=false',
    '-c', 'core.untrackedCache=false',
    '-c', 'safe.bareRepository=explicit',
    '-c', 'protocol.allow=never',
    '-c', `core.hooksPath=${NO_HOOKS}`,
    '-C', dir,
    ...commandArgs,
  ];
}

/**
 * The environment a git run gets: the app's own, less the repository variables, plus the fixed
 * settings. Under Windows a name replaced is dropped in every casing, so the child sees one.
 * @param {NodeJS.ProcessEnv} env
 * @param {Record<string, string>} settings
 * @param {string} platform
 */
function gitEnv(env, settings, platform) {
  const fold = (/** @type {string} */ name) => (windowsHost(platform) ? name.toUpperCase() : name);
  const replaced = new Set([...REPOSITORY_VARIABLES, ...Object.keys(settings)].map(fold));
  /** @type {Record<string, string>} */
  const result = {};
  for (const [name, value] of Object.entries(env && typeof env === 'object' ? env : {})) {
    if (typeof value === 'string' && !replaced.has(fold(name))) result[name] = value;
  }
  return Object.freeze(Object.assign(result, settings));
}

/**
 * @param {string} gitCommand
 * @param {string} dir
 * @param {string[]} commandArgs
 * @param {NodeJS.ProcessEnv} env
 * @param {{ platform?: string }} [options]
 */
function buildGitSpec(gitCommand, dir, commandArgs, env, { platform = process.platform } = {}) {
  return Object.freeze({
    command: gitCommand,
    args: gitArgs(dir, commandArgs),
    options: Object.freeze({
      cwd: path.parse(dir).root,
      env: gitEnv(env, {
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'Never',
        // Security: a missing object is not fetched from a promisor remote.
        GIT_NO_LAZY_FETCH: '1',
      }, platform),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  });
}

function gitResult({ exitCode, signal, stdout, stderr }) {
  return {
    ok: exitCode === 0,
    code: exitCode === 0 ? null : 'GIT_FAILED',
    exitCode: Number.isInteger(exitCode) ? exitCode : null,
    signal: typeof signal === 'string' ? signal : null,
    stdout,
    stderr,
  };
}

/**
 * @typedef {object} GitRunnerOptions
 * @property {string} [gitCommand] git's absolute path; otherwise it is looked up on PATH once
 * @property {NodeJS.ProcessEnv} [env]
 * @property {ProcessLimits['spawnImpl']} [spawnImpl]
 * @property {number} [timeoutMs]
 * @property {number} [maxOutputBytes]
 */

/** @param {GitRunnerOptions} [options] */
function createGitRunner(options = {}) {
  /** @type {GitRunnerOptions} */
  const settings = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = settings.env && typeof settings.env === 'object' ? settings.env : process.env;
  const given = typeof settings.gitCommand === 'string' && path.isAbsolute(settings.gitCommand)
    ? settings.gitCommand : null;
  /** @type {string | null | undefined} */
  let gitCommand;
  const limits = Object.freeze({
    spawnImpl: typeof settings.spawnImpl === 'function' ? settings.spawnImpl : spawn,
    timeoutMs: boundedInteger(settings.timeoutMs, DEFAULT_TIMEOUT_MS, 250, 30_000),
    maxOutputBytes: boundedInteger(
      settings.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, 4_096, 4 * 1024 * 1024
    ),
    unavailableCode: 'GIT_UNAVAILABLE',
    onClose: gitResult,
  });

  return async function runGit(/** @type {string} */ dir, /** @type {string[]} */ commandArgs) {
    if (gitCommand === undefined) gitCommand = given || findGit(env);
    if (!gitCommand) return { ok: false, code: 'GIT_UNAVAILABLE' };
    return runBoundedProcess(buildGitSpec(gitCommand, dir, commandArgs, env), limits);
  };
}

module.exports = {
  createGitRunner,
  buildGitSpec,
  findGit,
  NO_HOOKS,
};
