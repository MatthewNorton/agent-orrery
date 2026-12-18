// @ts-check
'use strict';

const { fileName } = require('./plain');
const { readToday } = require('./reread');
const { wholeCount } = require('../shared/values');

const LIMIT = 84;

/**
 * Index only the selected planet from the bounded, validated trail. A session
 * can revisit a file after another ship starts its own building. Order plots
 * by their first edit across sessions, not the order sessions were discovered.
 * @param {Iterable<import('../../types/trail').TrailSession>} sessions
 * @param {string} projectId
 * @param {string | null} root
 * @param {string} key
 * @param {number} through
 * @returns {NonNullable<import('../../types/contract').PlanetData['settlement']>}
 */
function settlement(sessions, projectId, root, key, through) {
  const counts = new Map();
  for (const session of sessions) {
    if (session.project !== projectId) continue;
    for (const edit of readToday(session, root).crumbs) {
      if (edit.kind !== 'build' || edit.key !== key || !edit.file) continue;
      const entry = counts.get(edit.file);
      if (entry) {
        entry.first = Math.min(entry.first, edit.ts);
        entry.count = wholeCount(entry.count + edit.count);
      } else counts.set(edit.file, { first: edit.ts, count: edit.count });
    }
  }
  const ordered = [...counts].sort((a, b) => a[1].first - b[1].first);
  /** @type {[string, number][]} */
  const plots = [];
  let overflow = 0;
  for (const [path, value] of ordered) {
    // Security: never send a log path which needs shortening or cleaning to the page.
    // Keep its edits in the shared workshop without merging unrelated file identities.
    if (plots.length < LIMIT && fileName(path) === path) plots.push([path, value.count]);
    else overflow = wholeCount(overflow + value.count);
  }
  return { plots, limit: LIMIT, overflow, through };
}

module.exports = { settlement };
