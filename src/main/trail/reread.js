// @ts-check
'use strict';

// A session's crumbs as today's rule reads them, for its wording (trail/words.js sessionView). A
// build crumb stored before an edit in one of the project's Claude Code worktrees counted as the
// same path in the project (build-buckets.js projectFileOf) still names the worktree's path, in a
// `.claude` folder the system map never draws; it is worded with the file, folder and planet key a
// live build of that file gets now. The store and its day files keep every crumb as it was stored.

const { bucketOf, isBucketName, namesIgnoreCase, planetKey, projectFileOf } = require('../build-buckets');
const { KEY_LIMIT } = require('./crumbs');

/** @import { BuildCrumb, TrailSession } from '../../types/trail' */

/**
 * A build crumb by today's rule, or the crumb itself when that reads it the same. Its file keeps the
 * separator of the machine that recorded it: under a Windows path '/' is tried first, then '\', as
 * a Windows file name holds neither; under a POSIX path only '/', as a file name there may hold a
 * backslash. Its key is planetKey's for the folder's name, or none for a folder no bucket can hold
 * (isBucketName); the project's cap on buckets is not applied, as its buckets are not read here. A
 * planet it says the edit formed was `.claude`, and whether the folder's own one was new then is
 * not known, so it says none was.
 * Security: folding a folder's case can make its key longer than the gate keeps for a recorded
 * crumb (crumbs.js KEY_LIMIT); such a folder has no key either.
 * @param {BuildCrumb} crumb
 * @param {{ path: string }} project
 * @returns {BuildCrumb}
 */
function buildToday(crumb, project) {
  if (crumb.file === null) return crumb;
  for (const separator of namesIgnoreCase(project) ? ['/', '\\'] : ['/']) {
    const file = projectFileOf(project, crumb.file, separator);
    if (file === crumb.file) continue;
    const bucket = bucketOf(file, separator);
    const key = isBucketName(bucket) ? planetKey(project, bucket) : null;
    return { ...crumb, file, bucket, key: key !== null && key.length <= KEY_LIMIT ? key : null, isNew: false };
  }
  return crumb;
}

/**
 * The session with its build crumbs read by today's rule (buildToday), or the session itself when
 * none changes, or when its project is gone or has no path: the path says whether a folder's
 * casings are one, so with none every crumb stays as stored.
 * @param {TrailSession} session
 * @param {string | null} root the project's path
 * @returns {TrailSession}
 */
function readToday(session, root) {
  if (!root) return session;
  const project = { path: root };
  let changed = false;
  const crumbs = session.crumbs.map((crumb) => {
    if (crumb.kind !== 'build') return crumb;
    const read = buildToday(crumb, project);
    changed = changed || read !== crumb;
    return read;
  });
  return changed ? { ...session, crumbs } : session;
}

module.exports = { readToday };
