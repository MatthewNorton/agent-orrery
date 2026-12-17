// @ts-check
'use strict';

// Which files of a Codex build its session counts, and the feed's line for a build: one rule and
// one bound for live and history.

const { relativeInside } = require('../path-safety');
const { namesIgnoreCase } = require('../build-buckets');
const { safeId } = require('../transcripts/fields');
const { MAX_BUILD_FILES } = require('../transcripts/codex');
const { plainLine } = require('../shared/values');

/** @import { CountedBuilds } from '../../types/live-model' */

// The most counted files a session keeps the names of, over all its builds.
const COUNTED_FILES_LIMIT = 2048;
// The most builds a session keeps as counted, with their files or without.
const COUNTED_BUILDS_LIMIT = 32768;
// Live holds one record, within these bounds, per Codex session it keeps a tail for
// (live/codex-source.js).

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
 * The files of a Codex build that the session's record has yet to count, noted as counted, by their
 * '/'-separated paths inside the project: each once per build id (per build time with no id), from
 * the first MAX_BUILD_FILES of its record; a failed build counts none. The record keeps the names
 * of COUNTED_FILES_LIMIT files and COUNTED_BUILDS_LIMIT builds. The rule in full, and what happens
 * past each bound, is in docs/MULTI-PROVIDER.md (Transcript formats).
 * @param {CountedBuilds} counted the session's record
 * @param {{ path: string | null }} project
 * @param {{ callId?: unknown, id?: unknown, files?: unknown, success?: unknown }} signal
 * @param {number} ts the build's time as the caller has it, which keys a build with no id
 * @returns {string[]}
 */
function uncountedBuildFiles(counted, project, signal, ts) {
  if (signal.success === false) return [];
  const callId = safeId(signal.callId || signal.id);
  const buildKey = callId ? `id:${callId}` : `at:${ts}`;
  const keys = counted.keys.has(buildKey) ? counted.kept.get(buildKey) : new Set();
  if (!keys) {
    noteBuild(counted, buildKey, null);
    return [];
  }
  const fresh = [];
  const files = Array.isArray(signal.files) ? signal.files.slice(0, MAX_BUILD_FILES) : [];
  const fold = namesIgnoreCase(project);
  for (const value of files) {
    const rel = relativeInside(project.path, buildFilePath(value), { separator: '/' });
    if (!rel) continue;
    const key = fold ? rel.toLowerCase() : rel;
    if (keys.has(key)) continue;
    keys.add(key);
    fresh.push(rel);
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

/** The file a value in a build's files names: the value when it is a string, else null. */
function buildFilePath(value) {
  return typeof value === 'string' ? value : null;
}

// The most characters of a file's path the feed shows: its end, where the file's own name is.
const FEED_FILE_CHARS = 120;

/**
 * The feed's line for a build, the file's path cut to its end. The feed makes every line a plain
 * one (pushFeed); the cut is made on the plain path, so no character it drops counts.
 * @param {string} shipName
 * @param {string} file
 * @param {string} projectName
 */
function buildFeedLine(shipName, file, projectName) {
  return `${shipName} building ${plainLine(file, FEED_FILE_CHARS, true)} in ${projectName}`;
}

module.exports = {
  COUNTED_FILES_LIMIT, COUNTED_BUILDS_LIMIT, FEED_FILE_CHARS, createCountedBuilds, copyCountedBuilds, uncountedBuildFiles,
  buildFilePath, buildFeedLine,
};
