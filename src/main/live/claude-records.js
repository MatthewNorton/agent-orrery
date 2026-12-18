// @ts-check
'use strict';

// Claude Code transcripts: read new text, parse complete lines, and apply each record to its
// project and ship.

const fs = require('fs');
const path = require('path');
const { keyedProjectPath } = require('../path-rule');
const { claudeRecordToSignals, claudeRecordFacts, claudeTitle, claudeTool, mayBeClaudeTitle } = require('../transcripts/claude');
const { plainObject } = require('../transcripts/fields');
const { oneLine } = require('../shared/ids');
const { relativeInside } = require('../path-safety');
const { liveShip } = require('../universe/public-shape');
const { queue, pushFeed } = require('./events');
const { READ_LIMIT_BYTES, LINE_LIMIT_BYTES, TITLE_SEEK_BYTES } = require('./model');
const { adoptProjectPath, confirmProjectPath } = require('./projects');
const { ensureShip, claudeShipId, spawnDrone, setModel, addPending, departShip } = require('./ships');
const { addBuild } = require('./builds');
const { projectFileOf } = require('../build-buckets');
const { noteRecord, noteHead, checkDrift } = require('./drift');
const { completeLines, parseJsonLine, readHead, readSpan, safeTimestamp } = require('../history/jsonl');

/**
 * @import { LiveModel, LiveProject, LiveShip, LiveTail } from '../../types/live-model'
 * @import { ClaudeMessage, ClaudeSession, ClaudeToolStart } from '../transcripts/claude'
 */

const FEED_SAMPLE_RATE = 0.12;

// Live reads a typed prompt, assistant blocks, or user blocks that answer no tool call as the
// agent working again. History has its own rule (historicalClaudeSignals).
/** @param {ClaudeMessage} message */
function resumesTurn(message) {
  return (message.user && message.prompt) ||
    (message.blocks && (message.assistant || (message.user && !message.toolResult)));
}

/**
 * Reads what a transcript gained since the last poll and parses its complete lines. A tail begun
 * past its head counts the head first.
 * @param {LiveModel} model
 * @param {string} fp
 * @param {LiveTail} tail
 * @param {import('fs').Stats} st
 */
function pollClaudeFile(model, fp, tail, st) {
  // A head still to count is tried each poll until it reads; the tail is read either way.
  if (tail.headBytes && countHead(tail, fp)) checkDrift(model, tail);
  if (st.size <= tail.offset) return;
  let chunk;
  try {
    const fd = fs.openSync(fp, 'r');
    const len = st.size - tail.offset;
    const buf = Buffer.alloc(Math.min(len, READ_LIMIT_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, tail.offset);
    fs.closeSync(fd);
    chunk = buf.toString('utf8', 0, n);
    tail.offset += n;
    if (tail.helperOf) tail.polledAt = Date.now();
  } catch {
    return;
  }
  if (tail.discardOversized) {
    const newline = chunk.indexOf('\n');
    if (newline < 0) return;
    chunk = chunk.slice(newline + 1);
    tail.discardOversized = false;
  }
  const text = tail.remainder + chunk;
  const lines = text.split('\n');
  tail.remainder = lines.pop();
  if (Buffer.byteLength(tail.remainder, 'utf8') > LINE_LIMIT_BYTES) {
    tail.remainder = '';
    tail.discardOversized = true;
  }
  for (const line of lines) {
    if (Buffer.byteLength(line, 'utf8') <= LINE_LIMIT_BYTES && line.trim()) parseLine(model, line, tail);
  }
  checkDrift(model, tail);
  if (tail.catchup && tail.offset >= st.size) tail.catchup = false;
}

/**
 * A tail that begins at the end of its file (startup, or a session cold at startup that resumes)
 * would see a long run of bookkeeping records as format drift, so the canary (live/drift.js) counts
 * the head first: a session opens with its first message, which says whether this version reads
 * the format. The head is the file's first HEAD_BYTES at most, up to where the tail began; a first
 * line longer than that leaves nothing to count, and the tail is judged on its own.
 * @param {LiveTail} tail
 * @param {string} file
 * @returns {boolean} false when the file cannot be read just now
 */
function countHead(tail, file) {
  const head = readHead(file, tail.headBytes || 0);
  if (head === null) return false;
  noteHead(tail, completeLines(head, false), claudeRecordFacts);
  tail.headBytes = 0;
  return true;
}

/**
 * Keeps a title record's title on its tail, the newest of each kind.
 * @param {Pick<LiveTail, 'titles'>} tail
 * @param {unknown} record
 * @returns {boolean} whether the record was a title
 */
function keepTitle(tail, record) {
  const title = claudeTitle(record);
  if (title) (tail.titles || (tail.titles = { ai: null, custom: null }))[title.kind] = title.text;
  return title !== null;
}

/**
 * Gives a ship its session's title, which the ship's log reads there: the name the person gave the
 * session before Claude's own. A tail that has read none leaves the ship's as it is.
 * @param {LiveShip} ship @param {Pick<LiveTail, 'titles'>} tail
 */
function titleShip(ship, tail) {
  if (tail.titles) ship.title = tail.titles.custom || tail.titles.ai;
}

/**
 * A tail begun at the end of its file (startup, or a session cold at startup that resumes) is past
 * the session's title, which Claude Code writes again only as the session goes on. So the newest
 * of each kind is read once, as the tail's file is first tailed, from the TITLE_SEEK_BYTES before
 * where the tail began (`titleSeek`); the canary counts none of it. A file that cannot be read just
 * then is not tried again: the next title its tail reads names the session.
 * @param {Pick<LiveTail, 'titles' | 'titleSeek'>} tail
 * @param {string} file
 */
function seekTitles(tail, file) {
  const end = tail.titleSeek || 0;
  tail.titleSeek = 0;
  const from = Math.max(0, end - TITLE_SEEK_BYTES);
  const span = readSpan(file, from, end - from);
  if (span === null) return;
  for (const line of completeLines(span, from > 0)) {
    if (mayBeClaudeTitle(line)) keepTitle(tail, parseJsonLine(line));
  }
}

/** @param {string} file */
function plainFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/**
 * @param {LiveModel} model
 * @param {string} line
 * @param {Pick<LiveTail, 'project' | 'session' | 'catchup' | 'drift' | 'titles' | 'helperOf'>} tail
 */
function parseLine(model, line, tail) {
  if (tail.helperOf) {
    applyHelperLine(model, line, tail);
    return;
  }
  const record = noteRecord(tail, line, claudeRecordFacts);
  // Only a JSON object is a record; the canary has counted any other line.
  if (!plainObject(record)) return;
  // A title is undated, and its ship may not be made yet: the tail keeps it for the record that
  // makes one. A ship already there is named now: no work may follow its last title.
  if (keepTitle(tail, record)) {
    const ship = model.ships.get(claudeShipId(tail.project, tail.session));
    if (ship) titleShip(ship, tail);
    return;
  }
  const project = model.projects.get(tail.project);
  if (!project) return;
  // A record is applied only when history's own test dates it, with the clock for history's index
  // time. Claude Code writes undated bookkeeping after a turn ends, sometimes days later.
  const ts = safeTimestamp(record.timestamp, Date.now());
  if (ts === null) return;
  let ship = null;
  let message = null;
  for (const signal of claudeRecordToSignals(record)) {
    if (signal.type === 'session') {
      ship = applyClaudeSession(model, project, tail, signal, ts);
    } else if (signal.type === 'turn-end') {
      ship.turnDone = true;
    } else if (signal.type === 'message') {
      message = signal;
      if (resumesTurn(signal)) ship.turnDone = false;
      setModel(model, ship, signal);
    } else if (signal.type === 'tool-start') {
      if (message.assistant && signal.callId) {
        // A tool_use id belongs to the ship that issued it last.
        const previousOwnerId = model.pendingIndex.get(signal.callId);
        if (previousOwnerId && previousOwnerId !== ship.id) {
          const previousOwner = model.ships.get(previousOwnerId);
          if (previousOwner) previousOwner.pending.delete(signal.callId);
        }
        addPending(model, ship, signal.callId, signal.tool, ts);
      }
      onToolUse(model, project, ship, signal, ts, tail.catchup);
    } else if (signal.type === 'tool-end' && signal.callId) {
      onToolResult(model, signal.callId, ts);
    }
  }
}

/**
 * A line of a helper's (subagent's) transcript. Only its verified edits inside the project count,
 * each as the session's own would, on the session's ship, made as the session's own records make it
 * when there is none (a main ship, though a helper's records say `isSidechain`) and titled from the
 * session's tail; one made after the session's turn ended leaves the ship's `lastEvent`, and so its
 * 'done', as they are. Nothing else in it touches the ship or the project, and the format canary
 * counts none of it: the session's own transcript, in the same format, is what it counts.
 * @param {LiveModel} model
 * @param {string} line
 * @param {Pick<LiveTail, 'project' | 'session' | 'catchup' | 'helperOf'>} tail
 */
function applyHelperLine(model, line, tail) {
  const record = parseJsonLine(line);
  const project = model.projects.get(tail.project);
  const ts = record && project ? safeTimestamp(record.timestamp, Date.now()) : null;
  if (ts === null) return;
  for (const signal of claudeRecordToSignals(record)) {
    if (signal.type !== 'tool-start' || !claudeTool(signal.tool).build) continue;
    // Security: a helper's record can only count an edit inside the project's own folder; its
    // cwd is never adopted, so it cannot give a project a folder or move one.
    const rel = signal.filePath && relativeInside(project.path, signal.filePath);
    if (!rel) continue;
    const ship = ensureShip(model, tail.project, tail.session, false, ts, tail.catchup === true);
    const session = model.claudeTails.get(tail.helperOf || '');
    if (session) {
      // A session cold at startup has not yet looked for its title behind its tail.
      // Security: its transcript is opened only when a stat just before finds a plain file at its
      // path (a pipe there would block the open, and the app with it); one swapped in between still
      // blocks it, as on every read of a session's transcript, which takes a process that can write there.
      if (session.titleSeek && plainFile(tail.helperOf || '')) seekTitles(session, tail.helperOf || '');
      session.titleSeek = 0;
      titleShip(ship, session);
    }
    // The edit is the session's work: its ship stays while its helpers edit. A helper left at work
    // after the turn ended does not undo or announce again the turn's 'done' (helperEditAt).
    if (ship.turnDone === true) ship.helperEditAt = Math.max(ship.helperEditAt || 0, ts);
    else ship.lastEvent = Math.max(ship.lastEvent, ts);
    if (ts > project.lastActivity) project.lastActivity = ts;
    addBuild(model, project, ship, rel, ts, tail.catchup);
  }
}

/**
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {Pick<LiveTail, 'project' | 'session' | 'catchup' | 'titles'>} tail
 * @param {ClaudeSession} session
 * @param {number} ts
 * @returns {LiveShip}
 */
function applyClaudeSession(model, project, tail, session, ts) {
  // Security: a cwd by the rule the take holds it to (keyedProjectPath), so one it would refuse is
  // not adopted again on each record.
  const cwd = project.path ? null : keyedProjectPath(session.cwd);
  if (cwd) {
    adoptProjectPath(model, project, cwd);
    // Security: the record's own folder confirms the one just adopted, as a scanned transcript's does.
    confirmProjectPath(model, project, cwd);
  }
  if (ts > project.lastActivity) project.lastActivity = ts;
  const ship = ensureShip(model, tail.project, tail.session, session.kind === 'drone', ts, tail.catchup === true);
  ship.lastEvent = Math.max(ship.lastEvent, ts);
  titleShip(ship, tail);
  return ship;
}

/**
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {LiveShip} ship
 * @param {ClaudeToolStart} signal
 * @param {number} ts
 * @param {boolean} catchup
 */
function onToolUse(model, project, ship, signal, ts, catchup) {
  const tool = signal.tool || '?';
  const { status, build, spawn } = claudeTool(tool);
  ship.status = status;
  const { filePath } = signal;
  const rel = filePath && relativeInside(project.path, filePath);
  // Security: a file's name is a transcript's text too; the detail is shown as one plain line.
  ship.detail = filePath === null ? signal.detail
    : oneLine(rel ? projectFileOf(project, rel, path.sep) : path.basename(filePath)) || null;
  queue(model, { type: 'ship-updated', ship: liveShip(ship) });

  if (build && rel) {
    addBuild(model, project, ship, rel, ts, catchup);
  } else if (!catchup) {
    queue(model, {
      type: 'activity',
      project: project.id, shipId: ship.id, tool, status: ship.status, detail: ship.detail, ts,
    });
    if (spawn) {
      spawnDrone(model, project, ship, signal.callId, ts);
    } else if (Math.random() < FEED_SAMPLE_RATE) {
      // Sample non-build activity into the feed so it stays readable.
      pushFeed(model, 'info', `${ship.name} ${ship.status.toLowerCase()} in ${project.name}`, project.id);
    }
  }
}

/**
 * Closes a tool call; the drone it launched, if any, docks again.
 * @param {LiveModel} model
 * @param {any} toolUseId
 * @param {number} ts
 */
function onToolResult(model, toolUseId, ts) {
  const ownerId = model.pendingIndex.get(toolUseId);
  if (ownerId) {
    const owner = model.ships.get(ownerId);
    if (owner) owner.pending.delete(toolUseId);
    model.pendingIndex.delete(toolUseId);
  }

  const drone = model.ships.get(`drone:${toolUseId}`);
  if (!drone) return;
  drone.returned = true;
  departShip(model, drone, ts, `returned to ${drone.parentName}`);
}

module.exports = { pollClaudeFile, parseLine, seekTitles, titleShip };
