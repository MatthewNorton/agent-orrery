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
const { exactName } = require('../path-safety');
const { seekTitles, titleShip } = require('./claude-records');

/** @import { LiveModel, LiveTail } from '../../types/live-model' */

// A helper's (subagent's) transcript, as Claude Code names it in a session's `subagents` folder.
const HELPER_FILE = /^agent-[0-9a-f]+\.jsonl$/;

/**
 * @param {LiveModel} model
 * @param {boolean} isStartup
 */
function scanClaude(model, isStartup) {
  if (isStartup) model.claudeStartedAt = Date.now();
  let dirs;
  try {
    dirs = fs.readdirSync(model.claudeProjectsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return; // no ~/.claude/projects yet
  }
  const now = Date.now();
  const inPlace = helperFolders(model);
  const helped = new Set();
  for (const tail of model.claudeTails.values()) if (tail.helperOf) helped.add(tail.helperOf);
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

    // Tail any file fresh enough to matter; at startup, note where every file ends. Helpers are
    // looked for beside a session fresh enough to be tailed, and beside one whose helpers were
    // tailed this run: a session waiting on a long helper writes nothing meanwhile.
    for (const { fp, st } of stats) {
      const hot = now - st.mtimeMs <= HOT_WINDOW_MS;
      if (!model.files.has(fp) && (hot || isStartup)) tailSession(model, fp, st, project.id, hot, isStartup, now);
      if (hot || helped.has(fp)) tailHelpers(model, fp, project.id, isStartup, now, inPlace);
    }
  }
}

/**
 * @param {LiveModel} model
 * @param {string} fp
 * @param {import('fs').Stats} st
 * @param {string} projectId
 * @param {boolean} hot
 * @param {boolean} isStartup
 * @param {number} now
 */
function tailSession(model, fp, st, projectId, hot, isStartup, now) {
  const tail = claudeTail(model, fp, projectId, st.size, isStartup);
  if (!hot) return;
  model.files.set(fp, tail);
  // A tail begun past its file's start looks back, once, for the session's title.
  // Security: one with nothing before it opens no file for that.
  if (tail.titleSeek) seekTitles(tail, fp);
  if (isStartup && now - st.mtimeMs < ACTIVE_WINDOW_MS) {
    titleShip(ensureShip(model, projectId, tail.session, false, st.mtimeMs), tail);
  }
}

/**
 * A session hands work to helpers (subagents), and Claude Code writes each helper's transcript
 * beside the session's own: `<session>/subagents/agent-<hex id>.jsonl`; no other file there is
 * read. A fresh one is tailed as a session's is, for its edits alone (live/claude-records.js): from
 * its end when it was made before the startup scan (by its birth time), else from zero in catch-up,
 * as a session file appearing while the app runs is. A birth time of 0, or one equal to the change
 * time (libuv gives the change time where Linux has no statx), is unknown and counts as before: a
 * file whose two are equal has not been written since the clock tick it was made in, so only what
 * was written then (a helper's first record is its brief) is skipped. A cold one is not kept.
 * @param {LiveModel} model
 * @param {string} sessionFile the session's own transcript
 * @param {string} projectId
 * @param {boolean} isStartup
 * @param {number} now
 * @param {(dir: string) => boolean} inPlace helperFolders' answer for this scan
 */
function tailHelpers(model, sessionFile, projectId, isStartup, now, inPlace) {
  const dir = path.join(sessionFile.slice(0, -'.jsonl'.length), 'subagents');
  // Security: a session named `.`, `..` or nothing (`...jsonl`) names no folder of its own.
  if (path.dirname(path.dirname(dir)) !== path.dirname(sessionFile)) return;
  // Security: the folder must be where its name says (helperFolders), and each transcript a plain
  // file by lstat, not a symbolic link. Both are looked at again before each poll's read (tracker.js);
  // a swap between that check and the read is read through for that poll. A hard link passes, as a
  // session's own transcript does.
  if (!inPlace(dir)) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const fp = path.join(dir, entry.name);
    if (!entry.isFile() || !HELPER_FILE.test(entry.name) || model.files.has(fp)) continue;
    let st;
    try { st = fs.lstatSync(fp); } catch { continue; }
    if (!st.isFile() || now - st.mtimeMs > HOT_WINDOW_MS) continue;
    const born = st.birthtimeMs === st.ctimeMs ? 0 : st.birthtimeMs;
    const fromEnd = isStartup || !(born > model.claudeStartedAt);
    model.files.set(fp, claudeTail(model, fp, projectId, st.size, fromEnd, sessionFile));
  }
}

/**
 * Security: whether a helper's folder is where its name says: its real path must be the projects
 * folder's own real path with `<slug>/<session>/subagents` after it, so no symbolic link or junction
 * along the way leads elsewhere, including a junction spelled by volume id, which lstat on Windows
 * takes for a plain folder (as trail/folder.js checks its own folder). Windows names a folder in any
 * case; elsewhere the real path must match as spelled. Each folder is asked once per call to this.
 * @param {LiveModel} model
 * @returns {(dir: string) => boolean}
 */
function helperFolders(model) {
  const fold = process.platform === 'win32' ? (/** @type {string} */ at) => at.toLowerCase() : (/** @type {string} */ at) => at;
  /** @param {string} at */
  const realOf = (at) => {
    try { return exactName(fs.realpathSync.native(at, { encoding: 'buffer' })); } catch { return null; }
  };
  /** @type {Map<string, boolean>} */
  const asked = new Map();
  /** @type {string | null | undefined} */
  let root;
  return (dir) => {
    let found = asked.get(dir);
    if (found === undefined) {
      if (root === undefined) root = realOf(model.claudeProjectsDir);
      const real = realOf(dir);
      found = root !== null && real !== null &&
        fold(real) === fold(path.join(root, path.relative(model.claudeProjectsDir, dir)));
      asked.set(dir, found);
    }
    return found;
  };
}

/**
 * A transcript keeps one tail for the whole run, so a session that goes cold and resumes
 * reads on from where it stopped. Startup doesn't replay history: it tails from the end, and
 * leaves the head for the format canary to count on the first poll, and the session's title to be
 * looked for behind the tail when the file is first tailed (live/claude-records.js). A
 * file appearing while we run (or replacing a longer one) is a new session: replay it from
 * zero in catchup mode so its ship materializes with correct state. A helper's tail (`helperOf`)
 * is its session's, has neither head nor title to look for, and the canary does not count it.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {string} projectId
 * @param {number} size
 * @param {boolean} fromEnd
 * @param {string} [helperOf] for a helper's transcript, its session's own
 * @returns {LiveTail}
 */
function claudeTail(model, fp, projectId, size, fromEnd, helperOf) {
  const known = model.claudeTails.get(fp);
  if (known && known.offset <= size) {
    // A forgotten project can return under another id.
    known.project = projectId;
    return known;
  }
  const looksBack = fromEnd && !helperOf;
  const tail = {
    provider: 'claude', project: projectId, session: path.basename(helperOf || fp, '.jsonl'),
    offset: fromEnd ? size : 0, catchup: !fromEnd, remainder: '',
    headBytes: looksBack ? Math.min(HEAD_BYTES, size) : 0,
    titleSeek: looksBack ? size : 0,
    ...(helperOf ? { helperOf } : {}),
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

module.exports = { scanClaude, readCwd, helperFolders };
