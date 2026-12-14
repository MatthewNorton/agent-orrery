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

/** @import { ProcessLimits, ProcessOutcome } from '../shared/bounded-process' */

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
// Security: the oldest git that reads every setting the runs depend on: the filter and hook
// overrides in GIT_CONFIG_COUNT (2.31) and safe.bareRepository (2.38). An older git, or one whose
// version line does not read as one, gets no run.
const MIN_GIT_VERSION = Object.freeze([2, 38]);
// Security: the oldest git seen to refuse a submodule git folder inside another's; with an older
// one, a gitlink's own git folder is held to more (checkGitlinks, nestedModulesRefused).
const NESTED_MODULES_REFUSED = Object.freeze([2, 54]);
const UNAVAILABLE = Object.freeze({ ok: false, code: 'GIT_UNAVAILABLE' });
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
 * working folder before PATH for a bare name. A Windows entry in double quotes is the folder
 * inside them, as Windows' own search reads it, held to the same rule.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ platform?: string, fsImpl?: Pick<typeof fs, 'statSync' | 'accessSync'> }} [options]
 * @returns {string | null}
 */
function findGit(env, { platform = process.platform, fsImpl = fs } = {}) {
  const windows = windowsHost(platform);
  const flavor = platformPath(platform);
  for (const entry of String(envValue(env, 'PATH', platform) || '').split(windows ? ';' : ':')) {
    // Security: the quotes come off before the spelling rule, never after it.
    const folder = windows ? entry.replace(/^"(.*)"$/s, '$1') : entry;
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

/**
 * @param {string} dir
 * @param {readonly string[]} commandArgs
 */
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
 * @param {readonly string[]} commandArgs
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

function gitResult({ exitCode, stdout }) {
  return { ok: exitCode === 0, code: exitCode === 0 ? null : 'GIT_FAILED', stdout };
}

/**
 * `git version`'s answer as [major, minor]: `git version 2.39.5 (Apple Git-154)`,
 * `git version 2.54.0.windows.1`; null when it does not read as a version.
 * @param {unknown} stdout
 */
function versionOf(stdout) {
  const match = /^git version (\d+)\.(\d+)(?:\D|$)/.exec(String(stdout));
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** Whether the version [major, minor] is `floor` or newer. */
function atLeast(/** @type {number[]} */ [major, minor], /** @type {readonly number[]} */ floor) {
  return major > floor[0] || (major === floor[0] && minor >= floor[1]);
}

/**
 * @typedef {object} GitRunnerOptions
 * @property {string} [gitCommand] git's absolute path; otherwise it is looked up on PATH
 * @property {NodeJS.ProcessEnv} [env]
 * @property {ProcessLimits['spawnImpl']} [spawnImpl]
 * @property {number} [timeoutMs]
 * @property {number} [maxOutputBytes]
 */

/**
 * The git a runner keeps once its version passed; nestedModulesRefused: it refuses a submodule git
 * folder inside another's (git 2.54 or newer); stamp: its program file's stat (stampOf) before the
 * version was asked.
 * @typedef {Readonly<{ command: string, nestedModulesRefused: boolean, stamp: string }>} KeptGit
 */

/**
 * A program file's modified time, size and file number, each whole (a 64-bit file number does not
 * fit a double), or null when its stat fails.
 */
function stampOf(/** @type {string} */ command) {
  try {
    const { mtimeNs, size, ino } = fs.statSync(command, { bigint: true });
    return `${mtimeNs}:${size}:${ino}`;
  } catch {
    return null;
  }
}

/** Whether a kept git was replaced at its path since its version was asked, or its stat fails now. */
function stale(/** @type {KeptGit} */ kept) {
  return stampOf(kept.command) !== kept.stamp;
}

/** @param {GitRunnerOptions} [options] */
function createGitRunner(options = {}) {
  /** @type {GitRunnerOptions} */
  const settings = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = settings.env && typeof settings.env === 'object' ? settings.env : process.env;
  const given = typeof settings.gitCommand === 'string' && path.isAbsolute(settings.gitCommand)
    ? settings.gitCommand : null;
  /** @type {KeptGit | null} git's path, kept once its version passed */
  let checked = null;
  /** @type {Promise<KeptGit | ProcessOutcome> | null} the version run under way, every caller's */
  let asking = null;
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
   * The git kept once `git version` answered MIN_GIT_VERSION or newer, which a read passes to each
   * of its runs (runGit); else the failure to answer. Only a git that passed is kept: one not
   * found, or too old, is looked for again on the next call. Calls while the version run is under
   * way share it, and so get the same git.
   * @returns {Promise<KeptGit | ProcessOutcome>}
   */
  function ready() {
    // Security: a git replaced at its path since its version was asked is asked again, and one
    // whose stat fails is dropped; a read under way stops at its next run (runGit).
    if (checked && stale(checked)) checked = null;
    if (checked) return Promise.resolve(checked);
    if (!asking) asking = askVersion().finally(() => { asking = null; });
    return asking;
  }

  /** Security: the version is asked in git's own folder, never in a project's. */
  async function askVersion() {
    const command = given || findGit(env);
    if (!command) return UNAVAILABLE;
    // Taken first, so a file replaced while the version run is under way is seen by the next ready.
    const stamp = stampOf(command);
    // Security: a git whose stat fails is asked nothing and kept for no run: no later look could tell it replaced.
    if (stamp === null) return UNAVAILABLE;
    const result = await runBoundedProcess(buildGitSpec(command, path.dirname(command), ['version'], env), limits);
    if (!result.ok) return { ok: false, code: result.code };
    const version = versionOf(result.stdout);
    if (!version || !atLeast(version, MIN_GIT_VERSION)) return UNAVAILABLE;
    checked = Object.freeze({ command, nestedModulesRefused: atLeast(version, NESTED_MODULES_REFUSED), stamp });
    return checked;
  }

  /**
   * Runs git in `dir`; `config` pairs reach it through the environment (configSettings),
   * `workTree` is the work tree git takes (workTreeSettings), `onStdout` takes the output as it
   * comes, with no cap but its own (runBoundedProcess), and `token` is the git ready gave the read,
   * the only one the run may start.
   * @param {string} dir
   * @param {readonly string[]} commandArgs
   * @param {{ config?: [string, string][], workTree?: string, onStdout?: (chunk: Buffer) => boolean, token?: KeptGit }} [runOptions]
   * @returns {Promise<ProcessOutcome>}
   */
  async function runGit(dir, commandArgs, { config = [], workTree, onStdout, token } = {}) {
    const variables = configSettings(env, config, process.platform);
    if (!variables) return { ok: false, code: 'GIT_FAILED' };
    // Security: a read runs only the git its checks were chosen for (ready), and no other once that
    // one is no longer kept. The git to start, kept or asked just now, has its stat looked at here,
    // past the last await: one replaced at its path since its version was asked starts nothing. With
    // a git given or kept, nothing is awaited before the spawn, so a look taken just before the call
    // still holds when git starts.
    if (token && token !== checked) return UNAVAILABLE;
    const kept = checked || (await ready());
    if ('ok' in kept) return kept;
    if (stale(kept)) {
      if (checked === kept) checked = null;
      return UNAVAILABLE;
    }
    if (workTree) Object.assign(variables, workTreeSettings(workTree));
    const spec = buildGitSpec(kept.command, dir, commandArgs, env, { settings: variables });
    const result = await runBoundedProcess(spec, onStdout ? { ...limits, onStdout } : limits);
    // A git that could not start is looked for again on the next run.
    if (result.code === 'GIT_UNAVAILABLE') checked = null;
    return result;
  }

  return Object.assign(runGit, { ready });
}

module.exports = {
  createGitRunner,
  buildGitSpec,
  findGit,
  NO_HOOKS,
};
