// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { bufferValue } = require('../shared/values');
const { isRealLocalFolder, realLocalFolderAsync } = require('../path-safety');
const { createGitRunner } = require('./runner');
const { CONFIG_LIST_ARGS, parseConfigList, remotesOf, overridesFor } = require('./config-list');

/** @import { GitRunnerOptions } from './runner' */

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

function succeeded(result) {
  return Boolean(result && result.ok === true);
}

/** The failure a git run that did not succeed reports. */
function failed(result) {
  const code = result && result.code;
  if (code === 'TIMEOUT' || code === 'OUTPUT_LIMIT' || code === 'GIT_UNAVAILABLE') return failure(code);
  return failure(result && result.exitCode === 128 ? 'NOT_REPOSITORY' : 'GIT_FAILED');
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedProjectPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32_767 ||
      value.includes('\0') || !path.isAbsolute(value)) return null;
  return path.normalize(value);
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

  return Object.freeze({
    async read(inputPath) {
      const projectPath = normalizedProjectPath(inputPath);
      if (!projectPath) return failure('INVALID_PATH');

      // Security: git starts only in the root's real path, and only in a local folder's
      // (realLocalFolderAsync): realpath opens the root only once the walk ends at a folder, and
      // the real path it answers is walked with no link allowed. Another process can swap a folder
      // along that path for a link while git runs, so it is walked so again just before the second
      // git starts. The last walk before each git has no await after it: the one inside
      // realLocalFolderAsync is followed only by that promise's resolution, a microtask, so no I/O
      // callback or timer runs between it and the first git. A swap after a walk is not seen. Each
      // walk looks afresh: a folders map shared over an await would answer from a look taken before it.
      const realPath = await realLocalFolderAsync(projectPath, { fsImpl });
      if (!realPath) return failure('PROJECT_UNAVAILABLE');

      // The configuration first: the remotes, and the filters and hooks status must not start.
      const listing = await runGit(realPath, [...CONFIG_LIST_ARGS]);
      if (!succeeded(listing)) return failed(listing);
      const entries = parseConfigList(listing.stdout);
      const config = overridesFor(entries);
      if (!config) return failure('PROJECT_UNAVAILABLE');

      if (!isRealLocalFolder(realPath, { fsImpl })) return failure('PROJECT_UNAVAILABLE');
      const statusResult = await runGit(realPath, [
        'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal',
      ], { config });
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
