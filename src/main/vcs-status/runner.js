// @ts-check
'use strict';

// How the app starts git in a project folder: the program by its absolute path, the flags and the
// environment every run gets, and the limits on time and output.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { boundedInteger } = require('../shared/values');
const { runBoundedProcess } = require('../shared/bounded-process');
const { rootSpelling, platformPath } = require('../path-rule');

/** @import { ProcessLimits } from '../shared/bounded-process' */

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
// Security: the hooks folder every run is pointed at: a name under this file, so no folder can be
// made there, by the app or anyone.
const NO_HOOKS = path.join(__filename, 'no-hooks');
// Security: inherited variables that would send git to another repository, refs store or graft
// or shallow file than the folder's, give `git config --list` another file than status reads
// (GIT_CONFIG), or take git's output from the app's pipes (Windows' GIT_REDIRECT_*).
const REPOSITORY_VARIABLES = Object.freeze([
  'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES', 'GIT_CONFIG', 'GIT_REFERENCE_BACKEND', 'GIT_GRAFT_FILE',
  'GIT_SHALLOW_FILE', 'GIT_REDIRECT_STDIN', 'GIT_REDIRECT_STDOUT', 'GIT_REDIRECT_STDERR',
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
  const flavor = platformPath(platform);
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
    // Security: the files status opens by configuration, pinned to the null device (Git for
    // Windows reads /dev/null as its own), so no configuration file can name one, and a change to
    // one after the listing changes nothing.
    '-c', 'core.attributesFile=/dev/null',
    '-c', 'core.excludesFile=/dev/null',
    '-c', 'diff.orderFile=/dev/null',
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
 * Security: configuration pairs as GIT_CONFIG_KEY_n and GIT_CONFIG_VALUE_n, numbered after the
 * count the environment already holds, so the user's own stay in force; null when that count is
 * no number, which git would refuse too.
 * @param {NodeJS.ProcessEnv} env
 * @param {[string, string][]} pairs
 * @param {string} platform
 * @returns {Record<string, string> | null}
 */
function configSettings(env, pairs, platform) {
  if (!pairs.length) return {};
  const held = envValue(env, 'GIT_CONFIG_COUNT', platform);
  if (held !== undefined && !/^\d{0,6}$/.test(held)) return null;
  const start = Number(held || 0);
  /** @type {Record<string, string>} */
  const settings = { GIT_CONFIG_COUNT: String(start + pairs.length) };
  pairs.forEach(([key, value], index) => {
    settings[`GIT_CONFIG_KEY_${start + index}`] = key;
    settings[`GIT_CONFIG_VALUE_${start + index}`] = value;
  });
  return settings;
}

/**
 * Security: git takes `workTree` as the work tree, whatever core.worktree says, and looks for no
 * repository above it (the ceiling is its parent), so it reads the repository the app checked.
 * @param {string} workTree
 * @returns {Record<string, string>}
 */
function workTreeSettings(workTree) {
  const parent = path.dirname(workTree);
  return parent === workTree ? { GIT_WORK_TREE: workTree } : { GIT_WORK_TREE: workTree, GIT_CEILING_DIRECTORIES: parent };
}

/**
 * @param {string} gitCommand
 * @param {string} dir
 * @param {string[]} commandArgs
 * @param {NodeJS.ProcessEnv} env
 * @param {{ platform?: string, settings?: Record<string, string> }} [options]
 */
function buildGitSpec(gitCommand, dir, commandArgs, env, { platform = process.platform, settings = {} } = {}) {
  return Object.freeze({
    command: gitCommand,
    args: gitArgs(dir, commandArgs),
    options: Object.freeze({
      cwd: path.parse(dir).root,
      env: gitEnv(env, {
        ...settings,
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

  /**
   * Runs git in `dir`; `config` pairs reach it through the environment (configSettings),
   * `workTree` is the work tree git takes (workTreeSettings), and `onStdout` takes the output as it
   * comes, with no cap but its own (runBoundedProcess).
   * @param {string} dir
   * @param {string[]} commandArgs
   * @param {{ config?: [string, string][], workTree?: string, onStdout?: (chunk: Buffer) => boolean }} [runOptions]
   */
  return async function runGit(dir, commandArgs, { config = [], workTree, onStdout } = {}) {
    if (gitCommand === undefined) gitCommand = given || findGit(env);
    if (!gitCommand) return { ok: false, code: 'GIT_UNAVAILABLE' };
    const settings = configSettings(env, config, process.platform);
    if (!settings) return { ok: false, code: 'GIT_FAILED' };
    if (workTree) Object.assign(settings, workTreeSettings(workTree));
    const spec = buildGitSpec(gitCommand, dir, commandArgs, env, { settings });
    return runBoundedProcess(spec, onStdout ? { ...limits, onStdout } : limits);
  };
}

module.exports = {
  createGitRunner,
  buildGitSpec,
  findGit,
  NO_HOOKS,
};
