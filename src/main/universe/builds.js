// @ts-check
'use strict';

// Which files of a Codex build its session counts: one rule and one bound for live and history.

const { relativeInside } = require('../path-safety');
const { namesIgnoreCase } = require('../build-buckets');
const { safeId } = require('../transcripts/fields');
const { MAX_BUILD_FILES } = require('../transcripts/codex');

/** @import { CountedBuilds } from '../../types/live-model' */

// The most counted files a session keeps the names of, over all its builds.
const COUNTED_FILES_LIMIT = 2048;
// The most builds a session keeps as counted, with their files or without.
const COUNTED_BUILDS_LIMIT = 32768;

/** @returns {CountedBuilds} */
function createCountedBuilds() {
  return { keys: new Set(), kept: new Map(), files: 0 };
}

/**
 * @param {CountedBuilds} counted
 * @returns {CountedBuilds}
 */
function copyCountedBuilds(counted) {
  const kept = new Map();
  for (const [key, files] of counted.kept) kept.set(key, new Set(files));
  return { keys: new Set(counted.keys), kept, files: counted.files };
}

/**
 * The files a Codex build names that the session's record has yet to count, as the build names
 * them, noted as counted: each file inside the project, from the first MAX_BUILD_FILES its record
 * names.
 *
 * A file counts once in the record for the build's id. An id names one edit (Codex copies a patch's
 * call id to its FileChange item and back), so an id that names a file again is that edit again
 * and counts nothing, and an id that comes back naming other files counts those. A build with no
 * id is keyed by the time on its signal. History drops a record with no time it accepts; live
 * times a record with no time that parses (its own or its payload's) by the rollout's modification
 * time at the poll that reads it, so two such edits of one file in one poll count once and one
 * such edit read in two polls counts twice. A file is known by its path relative to the project
 * (relativeInside), so spellings that differ only in separators, `.` segments or, where the
 * project's names ignore case (namesIgnoreCase), case count once. A build that names no file in
 * the project is not noted, and its id may count a file later.
 *
 * The record keeps the names of at most COUNTED_FILES_LIMIT counted files. Past that, the builds
 * named longest ago forget their files' names, oldest first, until it holds again; the build just
 * named goes last, once its own files have counted. A build that has forgotten its files is still
 * counted: it counts no further file in the record, and neither does a copy of it. The record
 * keeps at most COUNTED_BUILDS_LIMIT builds; past that, the build named longest ago is dropped,
 * and counts its files again if it is named again. Naming a build makes it the most recent, so
 * which builds those are follows the order the session's records are read in.
 *
 * A failed build (`success: false`, which history never passes here and no adapter writes) is
 * counted with no files when it is new, so its id counts no file later, and otherwise changes
 * nothing.
 * @param {CountedBuilds} counted the session's record
 * @param {{ path: string | null }} project
 * @param {{ callId?: unknown, id?: unknown, ts?: unknown, files?: unknown, success?: unknown }} signal
 * @returns {any[]} the values of signal.files that count
 */
function uncountedBuildFiles(counted, project, signal) {
  const callId = safeId(signal.callId || signal.id);
  const buildKey = callId ? `id:${callId}` : `at:${signal.ts}`;
  const known = counted.keys.has(buildKey);
  if (signal.success === false) {
    if (!known) noteBuild(counted, buildKey, null);
    return [];
  }
  const keys = known ? counted.kept.get(buildKey) : new Set();
  if (!keys) {
    noteBuild(counted, buildKey, null);
    return [];
  }
  const fresh = [];
  const files = Array.isArray(signal.files) ? signal.files.slice(0, MAX_BUILD_FILES) : [];
  for (const value of files) {
    const rel = relativeInside(project.path, buildFilePath(value), { separator: '/' });
    if (!rel) continue;
    const key = namesIgnoreCase(project) ? rel.toLowerCase() : rel;
    if (keys.has(key)) continue;
    keys.add(key);
    fresh.push(value);
  }
  if (keys.size === 0) return fresh;
  counted.files += fresh.length;
  noteBuild(counted, buildKey, keys);
  return fresh;
}

/**
 * Notes a build as the session's most recent, with its files or none, then keeps the bounds.
 * @param {CountedBuilds} counted
 * @param {string} buildKey
 * @param {Set<string> | null} files
 */
function noteBuild(counted, buildKey, files) {
  counted.keys.delete(buildKey);
  counted.keys.add(buildKey);
  counted.kept.delete(buildKey);
  if (files) counted.kept.set(buildKey, files);
  for (const [key, forgotten] of counted.kept) {
    if (counted.files <= COUNTED_FILES_LIMIT) break;
    counted.kept.delete(key);
    counted.files -= forgotten.size;
  }
  for (const key of counted.keys) {
    if (counted.keys.size <= COUNTED_BUILDS_LIMIT) break;
    counted.keys.delete(key);
    const dropped = counted.kept.get(key);
    if (dropped) counted.files -= dropped.size;
    counted.kept.delete(key);
  }
}

/** The file a build of any provider names: a path, or a change at its new path when it moved. */
function buildFilePath(value) {
  if (typeof value === 'string') return value;
  return value && typeof value === 'object' ? value.movePath || value.path || null : null;
}

module.exports = {
  COUNTED_FILES_LIMIT, COUNTED_BUILDS_LIMIT, createCountedBuilds, copyCountedBuilds, uncountedBuildFiles,
  buildFilePath,
};
