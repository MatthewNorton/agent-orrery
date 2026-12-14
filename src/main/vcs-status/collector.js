// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { bufferValue } = require('../shared/values');
const { realLocalFolderAsync } = require('../path-safety');
const { isShareSpelling } = require('../path-rule');
const { createGitRunner } = require('./runner');
const { CONFIG_LIST_ARGS, parseConfigList, remotesOf, overridesFor, namesShare } = require('./config-list');
const { findRepository, checkGitlinks, UNAVAILABLE } = require('./repository');
const { createWalk } = require('./walk');
const { checkTrackedFolders } = require('./tracked-folders');
const { GITLINK_ARGS, createGitlinkFilter, indexStamp } = require('./gitlinks');

/** @import { GitRunnerOptions, KeptGit } from './runner' */
/** @import { Repository } from './repository' */

const FAILURE_CODES = new Set([
  'INVALID_PATH',
  'PROJECT_UNAVAILABLE',
  'NOT_REPOSITORY',
  'GIT_UNAVAILABLE',
  'GIT_FAILED',
  'TIMEOUT',
  'OUTPUT_LIMIT',
]);

function failure(code) {
  return Object.freeze({ ok: false, code: FAILURE_CODES.has(code) ? code : 'GIT_FAILED' });
}

// The repositories whose lists of gitlinks and folders one collector keeps.
const MAX_KEPT_LISTS = 256;
// Security: untracked files are not listed, so git opens no `.git` file in an untracked folder, and
// a submodule is not looked into: a moved commit is reported, changes inside it are not.
const STATUS_ARGS = Object.freeze([
  'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no', '--ignore-submodules=dirty',
]);

/**
 * The listing was taken from the repository status reads: same root, git folder and common
 * folder, and the same alternates, the ones walked.
 */
function sameRepository(/** @type {Repository} */ left, /** @type {Repository} */ right) {
  return left.root === right.root && left.gitDir === right.gitDir && left.commonDir === right.commonDir
    && left.alternates.join('\0') === right.alternates.join('\0');
}

function succeeded(result) {
  return Boolean(result && result.ok === true);
}

/**
 * The failure a git run that did not succeed reports. Git runs only where the walk found a `.git`
 * (NOT_REPOSITORY is the walk's answer), so a fatal exit is a read that failed there.
 */
function failed(result) {
  const code = result && result.code;
  if (code === 'TIMEOUT' || code === 'OUTPUT_LIMIT' || code === 'GIT_UNAVAILABLE') return failure(code);
  return failure('GIT_FAILED');
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedProjectPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32_767 ||
      value.includes('\0') || !path.isAbsolute(value)) return null;
  // Security: a share spelling stays as spelled, for the local-path rule to refuse: POSIX normalize
  // reads `//host/share` as a local `/host/share`.
  return isShareSpelling(value) ? value : path.normalize(value);
}

function splitRecords(value) {
  const source = bufferValue(value).toString('utf8');
  return source.includes('\0') ? source.split('\0') : source.split(/\r?\n/);
}

function parsePorcelainV2(value) {
  const records = splitRecords(value);
  let branch = null;
  let detached = false;
  let changedFiles = 0;

  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length).trim();
      detached = head === '(detached)';
      branch = detached || !head ? null : head;
      continue;
    }
    if (record.startsWith('1 ') || record.startsWith('u ') || record.startsWith('? ')) {
      changedFiles++;
      continue;
    }
    if (record.startsWith('2 ')) {
      changedFiles++;
      // In -z mode a rename/copy record is followed by the original path as a
      // separate NUL-delimited field. It is metadata, not another changed file.
      if (records[index + 1] && !records[index + 1].startsWith('# ')) index++;
    }
  }

  return Object.freeze({
    branch,
    detached,
    dirty: changedFiles > 0,
    changedFiles,
  });
}

function githubIdentity(remoteUrl) {
  const value = stringValue(remoteUrl);
  if (!value || /[\r\n\0]/.test(value)) return null;
  const match = value.match(
    /^(?:https?:\/\/github\.com\/|git:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9.-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i
  );
  if (!match) return null;
  const owner = match[1];
  const repository = match[2];
  const nameWithOwner = `${owner}/${repository}`;
  return Object.freeze({
    owner,
    repository,
    nameWithOwner,
    url: `https://github.com/${nameWithOwner}`,
  });
}

function selectGithubRemote(remotes) {
  const matches = [];
  for (const remote of Array.isArray(remotes) ? remotes : []) {
    if (!remote || typeof remote !== 'object') continue;
    const identity = githubIdentity(remote.url);
    if (!identity) continue;
    matches.push({ name: stringValue(remote.name), identity });
  }
  matches.sort((left, right) => {
    const leftOrigin = left.name.toLowerCase() === 'origin' ? 0 : 1;
    const rightOrigin = right.name.toLowerCase() === 'origin' ? 0 : 1;
    return leftOrigin - rightOrigin || left.name.localeCompare(right.name);
  });
  if (!matches.length) return null;
  const selected = matches[0];
  return Object.freeze({ remoteName: selected.name, ...selected.identity });
}

/**
 * @typedef {GitRunnerOptions & {
 *   fsImpl?: typeof fs,
 *   runGit?: ReturnType<typeof createGitRunner>,
 * }} GitStatusCollectorOptions
 */

/** @param {GitStatusCollectorOptions} [options] */
function createLocalGitStatusCollector(options = {}) {
  /** @type {GitStatusCollectorOptions} */
  const settings = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const fsImpl = settings.fsImpl && typeof settings.fsImpl === 'object' ? settings.fsImpl : fs;
  const runGit = typeof settings.runGit === 'function' ? settings.runGit : createGitRunner(settings);
  /** @typedef {{ gitlinks: string[], folders: string[] }} Tracked */
  /** @type {Map<string, { stamp: string, tracked: Tracked }>} what the index tracks, by git folder, by index file */
  const kept = new Map();

  /**
   * The gitlinks and folders ls-files lists in a repository's index, kept with the stamp the index
   * file had just before it ran (gitlinks.js).
   * @param {Repository} repo
   * @param {string} stamp
   * @param {[string, string][]} config
   * @param {{ token?: KeptGit }} sameGit
   */
  async function listTracked(repo, stamp, config, sameGit) {
    const filter = createGitlinkFilter();
    const result = await runGit(repo.root, GITLINK_ARGS, { workTree: repo.root, config, onStdout: filter.push, ...sameGit });
    // A listing the filter refused stopped git as over the output limit; it is a refusal all the same.
    if (filter.refused()) return failure('PROJECT_UNAVAILABLE');
    if (!succeeded(result)) return failed(result);
    const tracked = filter.finish();
    if (!tracked) return failure('PROJECT_UNAVAILABLE');
    kept.delete(repo.gitDir);
    if (kept.size >= MAX_KEPT_LISTS) kept.delete(/** @type {string} */ (kept.keys().next().value));
    kept.set(repo.gitDir, { stamp, tracked });
    return tracked;
  }

  return Object.freeze({
    async read(inputPath) {
      const projectPath = normalizedProjectPath(inputPath);
      if (!projectPath) return failure('INVALID_PATH');

      // Security: git starts only in a local folder whose real path has no link along it
      // (realLocalFolderAsync): realpath opens the root only once the walk ends at a folder, and
      // the real path it answers is walked with no link allowed. Git runs at the root of the
      // repository that path is in, and only once the paths the repository's files name, and the
      // links at the top of its git folders, are local too (findRepository). Another process can
      // change any of these while git runs, so all of it is looked at again just before each git
      // starts, with no await between the look and the start (look). The links below the git
      // folders are walked once for the read, before the first git run (walk.js), the gitlinks'
      // and the tracked folders before status. A change after a look or a walk is not seen. Each
      // look starts afresh: a folders map shared over an await would answer from a look taken
      // before it.
      const realPath = await realLocalFolderAsync(projectPath, { fsImpl });
      if (!realPath) return failure('PROJECT_UNAVAILABLE');
      const look = () => findRepository(realPath, { fsImpl });
      const first = look();
      if (!first.ok) return first;
      const again = () => {
        const repo = look();
        return repo.ok && !sameRepository(repo, first) ? UNAVAILABLE : repo;
      };
      const walk = createWalk({ fsImpl });
      if (!(await walk.repository(first))) return failure('PROJECT_UNAVAILABLE');
      // The git to run and its version are settled here, so no run of it stands between a look
      // and the git that follows. Security: every run of the read starts that git or none.
      const answer = typeof runGit.ready === 'function' ? await runGit.ready() : undefined;
      if (answer && 'ok' in answer) return failed(answer);
      const token = answer && 'command' in answer ? answer : undefined;
      const sameGit = token ? { token } : {};
      let repo = again();
      if (!repo.ok) return repo;

      // The configuration first: the remotes, and the filters and hooks status must not start.
      const listing = await runGit(repo.root, CONFIG_LIST_ARGS, { workTree: repo.root, ...sameGit });
      if (!succeeded(listing)) return failed(listing);
      const entries = parseConfigList(listing.stdout);
      const config = overridesFor(entries);
      if (!config || namesShare(entries)) return failure('PROJECT_UNAVAILABLE');
      // Security: a git older than 2.54 holds a gitlink's own git folder to more (checkGitlinks).
      const gitlinkOptions = { fsImpl, nestedModulesRefused: token?.nestedModulesRefused === true };

      // The gitlinks and folders the index holds: those kept for the index file as it is now, or a
      // list from ls-files. The index is stat'd only right after a look has walked it. Then the
      // gitlinks' git folders and the submodule git folders below `modules` (checkGitlinks) are
      // walked and the folders looked at (tracked-folders.js), and the repository and its gitlinks
      // are looked at once more.
      repo = again();
      if (!repo.ok) return repo;
      const stamp = indexStamp(repo.gitDir, { fsImpl });
      if (stamp === null) return failure('PROJECT_UNAVAILABLE');
      const list = kept.get(repo.gitDir);
      let tracked = stamp === 'none' ? { gitlinks: [], folders: [] } : list && list.stamp === stamp ? list.tracked : null;
      if (!tracked) {
        const listed = await listTracked(repo, stamp, config, sameGit);
        if ('ok' in listed) return listed;
        tracked = listed;
      }
      const { gitlinks, folders } = tracked;
      const gitlinkFolders = checkGitlinks(repo, gitlinks, gitlinkOptions);
      if (!gitlinkFolders || !(await walk.gitlinks(gitlinkFolders))
        || !(await checkTrackedFolders(repo.root, folders, { fsImpl }))) return failure('PROJECT_UNAVAILABLE');
      repo = again();
      if (!repo.ok) return repo;
      if (!checkGitlinks(repo, gitlinks, gitlinkOptions)) return failure('PROJECT_UNAVAILABLE');
      const statusResult = await runGit(repo.root, STATUS_ARGS, { workTree: repo.root, config, ...sameGit });
      if (!succeeded(statusResult)) return failed(statusResult);

      const git = parsePorcelainV2(statusResult.stdout);
      const github = selectGithubRemote(remotesOf(entries));
      return Object.freeze({
        ok: true,
        projectPath: realPath,
        git: Object.freeze({ state: 'ready', ...git }),
        github: github ? Object.freeze({ ...github, state: 'unknown' }) : null,
      });
    },
  });
}

module.exports = {
  createLocalGitStatusCollector,
  parsePorcelainV2,
  githubIdentity,
  selectGithubRemote,
};
