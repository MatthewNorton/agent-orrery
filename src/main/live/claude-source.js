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

// A helper's (subagent's) transcript in a session's `subagents` folder: Claude Code 2.1 names it
// `agent-a` and 16 hex digits (`agent-a02ab282db8d747be.jsonl`); any run of hex digits is taken.
// Security: no file there by any other name is read.
const HELPER_FILE = /^agent-[0-9a-f]+\.jsonl$/;
// A session waiting on a long helper may write nothing meanwhile: its `subagents` folder is looked in
// for this long after a scan last tailed one of its helpers or a poll last read one (`polledAt`).
const HELPER_WAIT_MS = 4 * 60 * 60 * 1000;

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
  if (isStartup) model.claudeStartedAt = now;
  const inPlace = helperFolders(model);
  const helped = new Set(model.claudeHelpersUnnoted);
  // Sessions with helpers still to note or helpers' tails kept, with those tails, till this scan
  // finds their transcripts.
  /** @type {Map<string, string[]>} */
  const unseen = new Map([...model.claudeHelpersUnnoted].map((file) => [file, []]));
  for (const [fp, tail] of model.claudeTails) {
    if (!tail.helperOf) continue;
    if (tail.polledAt !== undefined && now - tail.polledAt <= HELPER_WAIT_MS) helped.add(tail.helperOf);
    const kept = unseen.get(tail.helperOf);
    if (kept) kept.push(fp);
    else unseen.set(tail.helperOf, [fp]);
  }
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
      unseen.delete(fp);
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

    // Tail any file fresh enough to matter; at startup, note where each file it reaches ends,
    // helpers' too. Later, helpers are looked for beside a session fresh enough to be tailed, beside
    // one with a helper handed to the poller or read in the last HELPER_WAIT_MS, and beside one
    // whose helpers the startup scan could not note.
    for (const { fp, st } of stats) {
      const hot = now - st.mtimeMs <= HOT_WINDOW_MS;
      if (!model.files.has(fp) && (hot || isStartup)) tailSession(model, fp, st, project.id, hot, isStartup, now);
      if (hot || isStartup || helped.has(fp)) tailHelpers(model, fp, project.id, isStartup, now, inPlace);
    }
  }
  // A session whose transcript is gone has no helpers left to note; its helpers' tails go, and one
  // being read is read no more.
  for (const [file, kept] of unseen) {
    if (!absent(file)) continue;
    model.claudeHelpersUnnoted.delete(file);
    for (const fp of kept) { model.claudeTails.delete(fp); model.files.delete(fp); }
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
 * read. A helper's transcript is tailed as a session's is, for its edits alone
 * (live/claude-records.js): the startup scan looks beside each session it reaches (not one of a
 * forgotten project) and notes where each helper ends, so a helper on disk then reads on from there
 * whenever it is next written; one a later scan finds with no tail kept is taken as made while the
 * app runs, and is read from zero in catch-up, as a session file appearing then is. A later scan
 * keeps no tail for a cold one, except where the startup scan could not resolve or list a session's
 * folder, or lstat a transcript in it: the first scan that can notes the ends there instead, of the
 * helpers written before the startup scan.
 * @param {LiveModel} model
 * @param {string} sessionFile the session's own transcript
 * @param {string} projectId
 * @param {boolean} isStartup
 * @param {number} now
 * @param {ReturnType<typeof helperFolders>} inPlace helperFolders' answer for this scan
 */
function tailHelpers(model, sessionFile, projectId, isStartup, now, inPlace) {
  const dir = path.join(sessionFile.slice(0, -'.jsonl'.length), 'subagents');
  // Security: a session named `.`, `..` or nothing (`...jsonl`) names no folder of its own.
  if (path.dirname(path.dirname(dir)) !== path.dirname(sessionFile)) return;
  // Security: the folder must be where its name says (helperFolders), and each transcript a plain
  // file by lstat, not a symbolic link. Both are looked at again before each poll's read (tracker.js);
  // a swap between that check and the read is read through for that poll. A hard link passes, as a
  // session's own transcript does.
  const noting = isStartup || model.claudeHelpersUnnoted.has(sessionFile);
  const place = inPlace(dir);
  let entries = null;
  if (place === 'here') {
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* looked at below */ }
  }
  // Only a look that failed just now is tried again: a folder gone or elsewhere has nothing to note.
  let missed = noting && (place === 'unknown' ? !absent(dir) : place === 'here' && !entries);
  for (const entry of entries || []) {
    const fp = path.join(dir, entry.name);
    if (!entry.isFile() || !HELPER_FILE.test(entry.name) || model.files.has(fp)) continue;
    let st;
    try { st = fs.lstatSync(fp); } catch { missed = noting; continue; }
    const hot = now - st.mtimeMs <= HOT_WINDOW_MS;
    // A helper written since the startup scan was made while the app runs, and is read from zero.
    const fromEnd = isStartup || (noting && st.mtimeMs <= model.claudeStartedAt);
    if (!st.isFile() || !(hot || fromEnd)) continue;
    const tail = claudeTail(model, fp, projectId, st.size, fromEnd, sessionFile);
    if (!hot) continue;
    tail.polledAt = now;
    model.files.set(fp, tail);
  }
  if (missed) model.claudeHelpersUnnoted.add(sessionFile);
  else model.claudeHelpersUnnoted.delete(sessionFile);
}

/** @param {string} at */
function absent(at) {
  try { return !fs.lstatSync(at, { throwIfNoEntry: false }); } catch { return false; }
}

/**
 * Security: whether a helper's folder is where its name says: its real path must be the projects
 * folder's own real path with `<slug>/<session>/subagents` after it, so no symbolic link or junction
 * along the way leads elsewhere, including a junction spelled by volume id, which lstat on Windows
 * takes for a plain folder (as trail/folder.js checks its own folder). Windows names a folder in any
 * case; elsewhere the real path must match as spelled. Each folder is asked once per call to this.
 * The answer: 'here'; 'elsewhere' (it resolves to another folder); 'gone' (it, or a folder on its
 * path, is not there); 'unknown' (the folder or the projects folder could not be resolved just now).
 * @param {LiveModel} model
 * @returns {(dir: string) => 'here' | 'elsewhere' | 'gone' | 'unknown'}
 */
function helperFolders(model) {
  const fold = process.platform === 'win32' ? (/** @type {string} */ at) => at.toLowerCase() : (/** @type {string} */ at) => at;
  /** @param {string} at @returns {{ real: string | null, code: string | null }} */
  const realOf = (at) => {
    try {
      return { real: exactName(fs.realpathSync.native(at, { encoding: 'buffer' })), code: null };
    } catch (error) {
      return { real: null, code: String((error && error.code) || 'unknown') };
    }
  };
  /** @type {Map<string, 'here' | 'elsewhere' | 'gone' | 'unknown'>} */
  const asked = new Map();
  /** @type {string | null | undefined} */
  let root;
  return (dir) => {
    let place = asked.get(dir);
    if (place === undefined) {
      if (root === undefined) root = realOf(model.claudeProjectsDir).real;
      if (root === null) {
        place = 'unknown';
      } else {
        const { real, code } = realOf(dir);
        if (code) place = code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : 'unknown';
        else place = real !== null && fold(real) === fold(path.join(root, path.relative(model.claudeProjectsDir, dir))) ? 'here' : 'elsewhere';
      }
      asked.set(dir, place);
    }
    return place;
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
