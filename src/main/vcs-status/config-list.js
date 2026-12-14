// @ts-check
'use strict';

// A repository's configuration as `git config --list --null --show-scope` prints it, every scope
// with its includes, and what the collector takes from it: the remote URLs, and the filter and
// hook names whose programs status must not start.

const { bufferValue } = require('../shared/values');
const { exactName } = require('../path-safety');
const { isLocalSpelling, isShareSpelling } = require('../path-rule');

const CONFIG_LIST_ARGS = Object.freeze(['config', '--list', '--null', '--show-scope']);
// Security: the overrides one status run may carry; a configuration naming more is refused.
const MAX_OVERRIDES = 256;

/** @typedef {{ scope: string, key: string, exact: boolean, value: string | null }} ConfigEntry */

/**
 * The entries in the listing's order: `<scope>\0<key>\n<value>\0`, or `<scope>\0<key>\0` for a key
 * with no value. `exact` is false for a key whose bytes are no UTF-8 text (exactName), read as
 * Latin-1: a name git holds as other bytes than its text cannot be overridden by that text.
 * @param {unknown} stdout
 * @returns {ConfigEntry[]}
 */
function parseConfigList(stdout) {
  const source = bufferValue(stdout);
  /** @type {Buffer[]} */
  const fields = [];
  for (let start = 0, end; (end = source.indexOf(0, start)) !== -1; start = end + 1) {
    fields.push(source.subarray(start, end));
  }
  /** @type {ConfigEntry[]} */
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const record = fields[index + 1];
    const at = record.indexOf(0x0a);
    const keyBytes = at < 0 ? record : record.subarray(0, at);
    const key = exactName(keyBytes);
    entries.push({
      scope: fields[index].toString('latin1'),
      key: key === null ? keyBytes.toString('latin1') : key,
      exact: key !== null,
      value: at < 0 ? null : record.subarray(at + 1).toString('utf8'),
    });
  }
  return entries;
}

/**
 * The remotes the GitHub lookup reads, in the listing's order.
 * @param {ConfigEntry[]} entries
 */
function remotesOf(entries) {
  /** @type {{ name: string, url: string }[]} */
  const remotes = [];
  for (const { key, value } of entries) {
    const match = /^remote\.(.+)\.url$/s.exec(key);
    if (match && value) remotes.push(Object.freeze({ name: match[1], url: value.trim() }));
  }
  return Object.freeze(remotes);
}

/**
 * Security: the settings that keep status from starting any filter or configured hook, as key and
 * value pairs for GIT_CONFIG_KEY_n and GIT_CONFIG_VALUE_n, which keep a name such as `x=y` whole
 * where `-c` would split it. Every filter driver and hook named in any scope is switched off by
 * name: a clean, smudge or process program never starts and a required filter is no longer
 * required. Null when such a name is no UTF-8 text or there are more than MAX_OVERRIDES settings.
 * @param {ConfigEntry[]} entries
 * @returns {[string, string][] | null}
 */
function overridesFor(entries) {
  const filters = new Set();
  const hooks = new Set();
  for (const { key, exact } of entries) {
    const match = /^(filter|hook)\.(.+)\.[^.]+$/s.exec(key);
    if (!match) continue;
    if (!exact) return null;
    (match[1] === 'filter' ? filters : hooks).add(match[2]);
  }
  /** @type {[string, string][]} */
  const pairs = [];
  for (const name of filters) {
    pairs.push([`filter.${name}.clean`, ''], [`filter.${name}.smudge`, ''],
      [`filter.${name}.process`, ''], [`filter.${name}.required`, 'false']);
  }
  for (const name of hooks) pairs.push([`hook.${name}.enabled`, 'false']);
  return pairs.length > MAX_OVERRIDES ? null : pairs;
}

// The keys whose value is a URL: no run here fetches or pushes, so none is opened.
const URL_KEY = /^(?:remote\..+\.(?:url|pushurl)|submodule\..+\.url|url\..+\.(?:insteadof|pushinsteadof))$/s;
// Keys no run here opens a path from: the work tree, which GIT_WORK_TREE sets (a submodule's own
// configuration names it with `..`), aliases, which no builtin command starts, and the files
// runner.js pins on git's command line (gitArgs), which take the place of the repository's.
const NOT_OPENED = /^(?:core\.worktree|core\.hookspath|core\.attributesfile|core\.excludesfile|diff\.orderfile|alias\..+)$/s;
// Security: a submodule git folder the configuration names (submodule.<name>.gitdir, which git
// reads with extensions.submodulePathConfig) can lie outside `modules`, where no check here looks.
const MODULE_FOLDER_KEY = /^(?:submodule\..+\.gitdir|extensions\.submodulepathconfig)$/s;

/**
 * Security: whether the repository's own configuration (local or worktree scope) holds a value
 * that could lead git off the local disk; a backstop to the files runner.js pins. Any key counts
 * but a URL key: two slashes or backslashes first (a share), `\??\` or `/??/`, or a POSIX path the
 * local-path rule refuses (`/net`, `/Network`, `/proc`); and, past NOT_OPENED, `%(prefix)` first,
 * which git expands to its own folder or to the absolute path after it, or a `..` name. A device
 * name such as `CON` or `COM1` is not refused here. extensions.refStorage passes only as a format
 * name: a payload names the folder status reads refs from. A MODULE_FOLDER_KEY counts whatever its
 * value, none included.
 * @param {ConfigEntry[]} entries
 */
function namesShare(entries) {
  return entries.some(({ scope, key, value }) => {
    if (scope !== 'local' && scope !== 'worktree') return false;
    if (MODULE_FOLDER_KEY.test(key)) return true;
    if (value === null || URL_KEY.test(key)) return false;
    const spelled = value.trim();
    if (isShareSpelling(spelled) || (spelled.startsWith('/') && !isLocalSpelling(spelled))) return true;
    if (key === 'extensions.refstorage') return !/^(?:files|reftable)$/.test(spelled);
    return !NOT_OPENED.test(key) && (spelled.startsWith('%(prefix)') || spelled.split(/[\\/]/).includes('..'));
  });
}

module.exports = { CONFIG_LIST_ARGS, parseConfigList, remotesOf, overridesFor, namesShare };
