// @ts-check
'use strict';

// Discovers Codex rollouts under the session folders and keeps one tail per rollout, even when a
// rollout moves from sessions/ to archived_sessions/. A thread's later rollout is tailed beside its
// first, under the same ship.

const fs = require('fs');
const path = require('path');
const {
  canonicalProjectPath,
  createAdapterState,
  adaptLine,
} = require('../provider-adapters');
const { codexRecordFacts, codexOwnMeta, codexRolloutName } = require('../transcripts/codex');
const { hex8 } = require('../shared/hash');
const { ACTIVE_WINDOW_MS, HOT_WINDOW_MS } = require('./model');
const { ensureProjectForPath } = require('./projects');
const { createCountedBuilds } = require('../universe/builds');
const { relativeInside } = require('../path-safety');
const { ensureProviderShip, setModel } = require('./ships');
const { noteHead, checkDrift } = require('./drift');
const { HEAD_BLOCK_BYTES, completeLines, readHead } = require('../history/jsonl');

/** @import { CodexOwnMeta, CountedBuilds, DriftCount, LiveModel, LiveTail } from '../../types/live-model' */

const MISSING_SCANS_LIMIT = 3;

/**
 * @param {LiveModel} model
 * @param {boolean} isStartup
 */
function scanCodex(model, isStartup) {
  const now = Date.now();
  const candidates = [];
  /** @type {string[]} */
  const unlisted = [];
  for (let priority = 0; priority < model.codexSessionDirs.length; priority++) {
    for (const fp of listFilesRecursive(model.codexSessionDirs[priority], '.jsonl', unlisted)) {
      candidates.push({ fp, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.fp.localeCompare(b.fp));
  const candidatePaths = new Set(candidates.map((item) => item.fp));
  // A file under a folder this scan could not list is not known to be gone.
  const gone = (fp) => !candidatePaths.has(fp) && !underAny(unlisted, fp);
  if (isStartup) for (const dir of unlisted) model.codexUnlistedAtStartup.add(dir);

  const seenRollouts = new Set();
  const totals = new Map();
  /** @type {Map<string, CountedBuilds> | null} */
  let countedBySession = null;
  for (const { fp } of candidates) {
    // A rollout under a folder the startup scan could not list is one it could not see either.
    const atStartup = isStartup || underAny(model.codexUnlistedAtStartup, fp);
    let st = null;
    try { st = fs.statSync(fp); } catch { /* not readable just now */ }
    const name = codexRolloutName(fp);
    const read = st && readCodexMetadata(model, fp, name.sessionId, st);
    if (!read) {
      if (atStartup) model.codexUnreadAtStartup.set(fp, isStartup && st ? st.size : null);
      continue;
    }
    const startAt = startOffset(model, fp, st, atStartup);
    const { meta, head } = read;
    const hot = now - st.mtimeMs <= HOT_WINDOW_MS;
    if (!meta || !meta.cwd) {
      // Never tailed, so its head is all the format canary sees of it.
      if (hot) checkDrift(model, { provider: 'codex', drift: head });
      continue;
    }
    const projectKey = canonicalProjectPath(meta.cwd);
    if (!projectKey) continue;
    const sessionId = meta.sessionId;
    const rolloutKey = name.rolloutKey(sessionId);
    if (seenRollouts.has(rolloutKey)) continue;
    seenRollouts.add(rolloutKey);

    const fallbackId = `project:${hex8(projectKey)}`;
    const project = ensureProjectForPath(model, meta.cwd, fallbackId, st.mtimeMs, 0);
    if (!project) continue;
    totals.set(project.id, (totals.get(project.id) || 0) + st.size);
    if (st.mtimeMs > project.lastActivity) project.lastActivity = st.mtimeMs;

    let tail = model.codexTailsByRollout.get(rolloutKey);
    if (!tail) {
      // Startup notes where a cold rollout ends too, so a session resumed later reads on from
      // there. Such a tail is kept by its key, and polled once its rollout is hot.
      if (!hot && startAt === null) continue;
      countedBySession ??= sessionCountedBuilds(model);
      tail = addCodexTail(model, countedBySession, rolloutKey, fp, project.id, read, st, startAt);
      if (startAt !== null && now - st.mtimeMs < ACTIVE_WINDOW_MS) {
        setModel(model, ensureProviderShip(
          model, 'codex', project.id, sessionId, meta.kind, st.mtimeMs, meta.parentSessionId
        ), meta);
      }
    } else if (tail.path !== fp) {
      model.files.delete(tail.path);
      tail.path = fp;
      if (tail.offset > st.size) {
        tail.offset = 0;
        tail.remainder = Buffer.alloc(0);
        tail.catchup = true;
        delete tail.drift; // counted again from zero
        tail.adapterState = createAdapterState('codex', {
          sessionId,
        });
      }
    }
    tail.project = project.id;
    if (hot) model.files.set(fp, tail);
  }

  for (const [projectId, bytes] of totals) {
    const project = model.projects.get(projectId);
    if (!project) continue;
    project.codexBytes = bytes;
    project.totalBytes = (project.claudeBytes || 0) + bytes;
  }
  for (const fp of model.codexMetaCache.keys()) {
    if (!candidatePaths.has(fp)) model.codexMetaCache.delete(fp);
  }
  for (const fp of model.codexUnreadAtStartup.keys()) {
    if (gone(fp)) model.codexUnreadAtStartup.delete(fp);
  }
  // A folder is listed once neither it nor a folder above it is unlisted; the folders under it
  // that this scan could not list then take its place. One that is gone counts as listed.
  for (const dir of isStartup ? [] : model.codexUnlistedAtStartup) {
    if (unlisted.includes(dir) || underAny(unlisted, dir)) continue;
    model.codexUnlistedAtStartup.delete(dir);
    for (const below of unlisted) {
      if (relativeInside(dir, below) !== null) model.codexUnlistedAtStartup.add(below);
    }
  }
  for (const [rolloutKey, tail] of model.codexTailsByRollout) {
    if (candidatePaths.has(tail.path)) {
      tail.missingScans = 0;
      continue;
    }
    if (!gone(tail.path)) continue;
    tail.missingScans = (tail.missingScans || 0) + 1;
    if (tail.missingScans < MISSING_SCANS_LIMIT) continue;
    model.files.delete(tail.path);
    model.codexTailsByRollout.delete(rolloutKey);
  }
}

/**
 * A new tail for a rollout, kept by its key and sharing its session's counted builds.
 * @param {LiveModel} model
 * @param {Map<string, CountedBuilds>} countedBySession
 * @param {string} rolloutKey
 * @param {string} fp
 * @param {string} projectId
 * @param {{ meta: CodexOwnMeta, head: DriftCount }} read
 * @param {import('fs').Stats} st
 * @param {number | null} startAt
 * @returns {LiveTail}
 */
function addCodexTail(model, countedBySession, rolloutKey, fp, projectId, { meta, head }, st, startAt) {
  const tail = newCodexTail(fp, projectId, meta, st, startAt);
  // Tailed from past its start, the head stands in for what the tail skipped; from zero, it reads
  // its own.
  if (!tail.catchup) tail.drift = { ...head };
  let counted = countedBySession.get(meta.sessionId);
  if (!counted) countedBySession.set(meta.sessionId, counted = createCountedBuilds());
  tail.countedBuilds = counted;
  model.codexTailsByRollout.set(rolloutKey, tail);
  return tail;
}

/**
 * The builds each Codex session has counted, by session: one record for the tails of all its
 * rollouts, as history keeps one per session.
 * @param {LiveModel} model
 * @returns {Map<string, CountedBuilds>}
 */
function sessionCountedBuilds(model) {
  const records = new Map();
  for (const tail of model.codexTailsByRollout.values()) {
    if (tail.countedBuilds) records.set(tail.session, tail.countedBuilds);
  }
  return records;
}

/**
 * A tail that starts past the rollout's start (startOffset) has its adapter primed with a
 * session_meta built from the head's metadata alone. With startAt null, found mid-run, the
 * rollout is read from zero in catchup mode.
 * @param {string} fp
 * @param {string} projectId
 * @param {CodexOwnMeta} meta
 * @param {import('fs').Stats} st
 * @param {number | null} startAt
 * @returns {LiveTail}
 */
function newCodexTail(fp, projectId, meta, st, startAt) {
  const sessionId = meta.sessionId;
  let adapterState = createAdapterState('codex', {
    sessionId,
  });
  if (startAt !== null) {
    const safeMetaLine = JSON.stringify({
      timestamp: meta.timestamp || st.mtimeMs,
      type: 'session_meta',
      payload: {
        id: sessionId, session_id: sessionId, cwd: meta.cwd,
        thread_source: meta.kind === 'drone' ? 'subagent' : 'user',
        ...(meta.parentSessionId ? { parent_thread_id: meta.parentSessionId } : {}),
      },
    });
    const primed = adaptLine('codex', safeMetaLine, adapterState, { lineOffset: 0, now: st.mtimeMs });
    if (primed && primed.state) adapterState = primed.state;
  }
  return {
    provider: 'codex', path: fp, project: projectId, session: sessionId,
    offset: startAt ?? 0,
    catchup: startAt === null,
    remainder: Buffer.alloc(0),
    adapterState,
    kind: meta.kind,
    parentSessionId: meta.parentSessionId || null,
    local: meta.local,
    model: meta.model,
  };
}

/**
 * Where a new tail of a rollout a scan has read starts: at its end at startup or under a folder the
 * startup scan could not list (atStartup); for one the startup scan could not read, where it ended
 * then when the stat said and it is no shorter now, else at its end; null to read it from zero.
 * Forgets the rollout's mark from the startup scan.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {import('fs').Stats} st
 * @param {boolean} atStartup
 * @returns {number | null}
 */
function startOffset(model, fp, st, atStartup) {
  const sizeThen = model.codexUnreadAtStartup.get(fp);
  if (!model.codexUnreadAtStartup.delete(fp)) return atStartup ? st.size : null;
  return sizeThen !== null && sizeThen <= st.size ? sizeThen : st.size;
}

/**
 * @param {Iterable<string>} dirs
 * @param {string} fp
 * @returns {boolean} fp lies under one of the folders
 */
function underAny(dirs, fp) {
  for (const dir of dirs) if (relativeInside(dir, fp) !== null) return true;
  return false;
}

/**
 * The rollout's metadata and head count, cached by size and mtime; null when the file cannot be
 * read just now, which is not cached, so the next scan reads it again.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {string | null} filenameId the session id the rollout's name gives, if it gives one
 * @param {import('fs').Stats} stat
 */
function readCodexMetadata(model, fp, filenameId, stat) {
  const cached = model.codexMetaCache.get(fp);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached;
  const own = readCodexOwnMetadata(fp, filenameId);
  if (own === null) return null;
  const entry = { size: stat.size, mtimeMs: stat.mtimeMs, ...own };
  model.codexMetaCache.set(fp, entry);
  return entry;
}

/**
 * @param {string} root
 * @param {string} extension
 * @param {string[]} [unlisted] gets each folder, the root or one under it, that exists but cannot
 *   be listed
 * @returns {string[]}
 */
function listFilesRecursive(root, extension, unlisted) {
  const out = [];
  const queue = [root];
  while (queue.length) {
    const dir = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      // A folder that is not there lists nothing; one that is there but cannot be read is unlisted.
      const absent = error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
      if (unlisted && !absent) unlisted.push(dir);
      continue;
    }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(fp);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) out.push(fp);
    }
  }
  return out;
}

// The rollout's own session_meta (codexOwnMeta), and what the head showed the format canary: its
// complete lines, how many were of a kind the adapter reads, and the CLI version it names. Null
// when the file cannot be read.
function readCodexOwnMetadata(file, filenameId) {
  const head = /** @type {DriftCount} */ ({ lines: 0, recognised: 0, version: null });
  const probe = { drift: head };
  const bytes = readHead(file, HEAD_BLOCK_BYTES);
  if (bytes === null) return null;
  try {
    return { meta: codexOwnMeta(noteHead(probe, completeLines(bytes, false), codexRecordFacts), filenameId), head };
  } catch { /* a head the adapter cannot digest is no metadata */ }
  return { meta: null, head };
}

module.exports = { scanCodex };
