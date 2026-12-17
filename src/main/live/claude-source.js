// @ts-check
'use strict';

// Discovers Claude Code projects (one ~/.claude/projects/<slug> folder each) and decides which
// of their transcripts to tail.

const fs = require('fs');
const path = require('path');
const { canonicalProjectPath } = require('../provider-adapters');
const { keyedProjectPath } = require('../path-rule');
const { pushFeed } = require('./events');
const { ACTIVE_WINDOW_MS, HOT_WINDOW_MS, HEAD_BYTES } = require('./model');
const {
  createProject, adoptProjectPath, preferredProjectPath, projectIdAtPath,
  unconfirmedPath, confirmProjectPath,
} = require('./projects');
const { ensureShip } = require('./ships');
const { stillForgotten } = require('./forgotten');
const { readHead } = require('../history/jsonl');
const { seekTitles, titleShip } = require('./claude-records');

/** @import { LiveModel, LiveTail } from '../../types/live-model' */

/**
 * @param {LiveModel} model
 * @param {boolean} isStartup
 */
function scanClaude(model, isStartup) {
  let dirs;
  try {
    dirs = fs.readdirSync(model.claudeProjectsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return; // no ~/.claude/projects yet
  }
  const now = Date.now();
  for (const d of dirs) {
    const slug = d.name;
    const dirPath = path.join(model.claudeProjectsDir, slug);
    let entries;
    try {
      entries = fs.readdirSync(dirPath).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    if (entries.length === 0) continue;

    let project = model.projects.get(slug);
    let totalBytes = 0;
    let newest = 0;
    let newestFile = null;
    const stats = [];
    for (const f of entries) {
      const fp = path.join(dirPath, f);
      let st;
      try { st = fs.statSync(fp); } catch { continue; }
      totalBytes += st.size;
      stats.push({ fp, st });
      if (st.mtimeMs > newest) { newest = st.mtimeMs; newestFile = fp; }
    }

    // A forgotten project's folder is skipped before its head is read again.
    if (!project && stillForgotten(model, model.forgottenSlugs.get(slug) || slug, newest)) continue;

    if (!project || (!project.path && newest > project.lastActivity)) {
      const discoveredPath = newestFile ? readCwd(newestFile) : null;
      const pathKey = canonicalProjectPath(discoveredPath);
      const mappedId = projectIdAtPath(model, pathKey);
      if (mappedId) project = model.projects.get(mappedId);
      const forgotten = !project && stillForgotten(model, mappedId || slug, newest);
      if (forgotten) {
        model.forgottenSlugs.set(slug, forgotten);
        continue;
      }
      const projectId = project ? project.id : (mappedId || slug);
      const projPath = preferredProjectPath(model, projectId, discoveredPath);
      if (!project) {
        project = createProject(model, projectId, projPath, { lastActivity: newest, totalBytes, claudeBytes: totalBytes });
        if (!isStartup) pushFeed(model, 'discover', `New system discovered: ${project.name}`, project.id);
      } else if (projPath && !project.path) {
        // Security: the scan never re-points a project that has a path; the owner's Locate
        // (remapProjectPath) does. An imported backup gives a path only to a project with none.
        adoptProjectPath(model, project, projPath);
      }
      // Security: the transcript's own folder confirms the project's, one just created or adopted too.
      confirmProjectPath(model, project, discoveredPath);
      if (pathKey) {
        model.projectPathIndex.set(pathKey, project.id);
        model.pathIds[pathKey] = project.id;
      }
    } else if (totalBytes !== project.claudeBytes && unconfirmedPath(model, project)) {
      // A folder a backup gave is confirmed by the transcripts' own, read again when they grow.
      confirmProjectPath(model, project, newestFile ? readCwd(newestFile) : null);
    }
    project.claudeBytes = totalBytes;
    project.totalBytes = totalBytes + (project.codexBytes || 0);
    if (newest > project.lastActivity) project.lastActivity = newest;

    // Tail any file fresh enough to matter; at startup, note where every file ends.
    for (const { fp, st } of stats) {
      const hot = now - st.mtimeMs <= HOT_WINDOW_MS;
      if (model.files.has(fp) || !(hot || isStartup)) continue;
      const tail = claudeTail(model, fp, project.id, st.size, isStartup);
      if (!hot) continue;
      model.files.set(fp, tail);
      // A tail begun past its file's start looks back, once, for the session's title.
      // Security: one with nothing before it opens no file for that.
      if (tail.titleSeek) seekTitles(tail, fp);
      if (isStartup && now - st.mtimeMs < ACTIVE_WINDOW_MS) {
        titleShip(ensureShip(model, project.id, tail.session, false, st.mtimeMs), tail);
      }
    }
  }
}

/**
 * A transcript keeps one tail for the whole run, so a session that goes cold and resumes
 * reads on from where it stopped. Startup doesn't replay history: it tails from the end, and
 * leaves the head for the format canary to count on the first poll, and the session's title to be
 * looked for behind the tail when the file is first tailed (live/claude-records.js). A
 * file appearing while we run (or replacing a longer one) is a new session: replay it from
 * zero in catchup mode so its ship materializes with correct state.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {string} projectId
 * @param {number} size
 * @param {boolean} isStartup
 * @returns {LiveTail}
 */
function claudeTail(model, fp, projectId, size, isStartup) {
  const known = model.claudeTails.get(fp);
  if (known && known.offset <= size) {
    // A forgotten project can return under another id.
    known.project = projectId;
    return known;
  }
  const tail = {
    provider: 'claude', project: projectId, session: path.basename(fp, '.jsonl'),
    offset: isStartup ? size : 0, catchup: !isStartup, remainder: '',
    headBytes: isStartup ? Math.min(HEAD_BYTES, size) : 0,
    titleSeek: isStartup ? size : 0,
  };
  model.claudeTails.set(fp, tail);
  return tail;
}

// Reads the head of a transcript to find the project's real cwd.
/** @param {string} file */
function readCwd(file) {
  const head = readHead(file, HEAD_BYTES);
  const m = (head === null ? '' : head.toString('utf8')).match(/"cwd":"((?:[^"\\]|\\.)*)"/);
  if (!m) return null;
  try {
    // Security: the path its key names, without the whitespace around it (keyedProjectPath).
    return keyedProjectPath(JSON.parse(`"${m[1]}"`));
  } catch { return null; }
}

module.exports = { scanClaude, readCwd };
