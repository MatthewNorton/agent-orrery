// @ts-check
'use strict';

const { plainCut } = require('../shared/ids');
const { plainLine } = require('../shared/values');
const { plainObject, safePath } = require('./fields');
const { claudeModel } = require('./model');

const TOOL_STATUS = Object.freeze({
  Edit: 'Building', Write: 'Building', NotebookEdit: 'Building', MultiEdit: 'Building',
  Read: 'Exploring', Grep: 'Exploring', Glob: 'Exploring', LSP: 'Exploring',
  Bash: 'Gathering Resources', PowerShell: 'Gathering Resources', BashOutput: 'Gathering Resources',
  WebSearch: 'Scanning', WebFetch: 'Scanning',
  Agent: 'Delegating', Task: 'Delegating', Workflow: 'Delegating',
  TodoWrite: 'Planning', TaskCreate: 'Planning', EnterPlanMode: 'Planning', ExitPlanMode: 'Planning',
});
const BUILD_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
// A tool call's detail on a ship: this many characters of its pattern or description.
const DETAIL_LIMIT = 60;
const SPAWN_TOOLS = new Set(['Agent', 'Task']);
// Records Claude Code writes beside a session's messages, which the format canary counts as
// recognised. Seen in Claude Code 2.1 transcripts (November 2026), where about half of the records
// are of these kinds. Only api-request-blob carries a message: a copy of one message of an API
// request, tool calls included, which the adapter never reads (it reads user and assistant only).
// Of the rest only the two titles are read (claudeTitle).
const BOOKKEEPING_KINDS = new Set([
  'agent-name', 'ai-title', 'api-request', 'api-request-blob', 'api-request-shape', 'artifact-autoreact-ledger',
  'artifact-comment-monitor', 'atis-latch', 'attachment', 'continued-in', 'cost-state', 'custom-title',
  'file-history-delta', 'file-history-snapshot', 'fork-context-ref', 'frame-link', 'last-prompt', 'mode',
  'permission-mode', 'pr-link', 'progress', 'queue-operation', 'relocated', 'session-owner', 'summary',
  'tools-used', 'worktree-state',
]);
// A session's title as the ship's log keeps it, in characters; and how much of a title is looked at
// before it is cut, since a transcript line can hold a megabyte.
const TITLE_CHARS = 120;
const TITLE_SCAN = 4096;
/** @type {Record<string, ['ai' | 'custom', string]>} a title record's kind and the field it is in */
const TITLE_RECORDS = { 'ai-title': ['ai', 'aiTitle'], 'custom-title': ['custom', 'customTitle'] };

/**
 * @typedef {object} ClaudeSession Every record restates its session envelope.
 * @property {'session'} type
 * @property {string | null} cwd As written.
 * @property {'main' | 'drone'} kind 'drone' for a sidechain record.
 *
 * @typedef {object} ClaudeTurnEnd
 * @property {'turn-end'} type
 *
 * @typedef {object} ClaudeMessage The shape of the record's message; each model decides
 *   which shapes start a turn.
 * @property {'message'} type
 * @property {boolean} assistant An `assistant` record.
 * @property {boolean} user A `user` record.
 * @property {boolean} prompt The content is a plain string.
 * @property {boolean} blocks The content is an array of blocks.
 * @property {boolean} text A block is text.
 * @property {boolean} toolResult A block is a tool result.
 * @property {boolean | null} local An assistant message from a non-Claude (local) model; null
 *   when the message names no model.
 * @property {string | null} model The assistant message's model as written; null when absent.
 *
 * @typedef {object} ClaudeToolStart
 * @property {'tool-start'} type
 * @property {string | null} callId The tool_use id when it is text; none for any other value.
 * @property {any} tool The tool name as written.
 * @property {string | null} filePath input.file_path, trimmed, when safePath keeps it.
 * @property {string | null} detail When the input names no file_path at all: the pattern or
 *   description as one plain line, cut to 60 characters; null when that leaves nothing. Only the live view shows it.
 *
 * @typedef {object} ClaudeToolEnd
 * @property {'tool-end'} type
 * @property {string | null} callId The tool_use_id when it is text; none for any other value.
 *
 * @typedef {ClaudeSession | ClaudeTurnEnd | ClaudeMessage | ClaudeToolStart | ClaudeToolEnd} ClaudeSignal
 */

/**
 * The structural facts in one parsed Claude Code transcript record that shows work, in record
 * order: the session first, then a turn end, the message shape, and one signal per tool call or
 * result. A record that shows no work gives none, so neither model applies it: only a record that
 * shows work moves a ship's time or makes its ship. Claude Code also writes records of its own,
 * dated, after a turn ends: attachments, queue operations, system notes, links.
 * @param {unknown} value
 * @returns {ClaudeSignal[]}
 */
function claudeRecordToSignals(value) {
  const facts = structuralFacts(value);
  return showsWork(facts) ? facts : [];
}

/**
 * A message is read only from a user or assistant record; any other gives its session alone (and a
 * turn end). Any JSON value is accepted; a non-object is an empty record.
 * @param {unknown} value
 * @returns {ClaudeSignal[]}
 */
function structuralFacts(value) {
  const record = plainObject(value) ? value : {};
  /** @type {ClaudeSignal[]} */
  const signals = [{
    type: 'session',
    cwd: typeof record.cwd === 'string' ? record.cwd : null,
    kind: record.isSidechain === true ? 'drone' : 'main',
  }];
  if (record.type === 'system' && record.subtype === 'turn_duration') signals.push({ type: 'turn-end' });
  if (record.type !== 'user' && record.type !== 'assistant') return signals;

  const message = record.message;
  if (!message || typeof message !== 'object') return signals;
  const content = message.content;
  const blocks = Array.isArray(content) ? content.filter(plainObject) : [];
  const assistant = record.type === 'assistant';
  signals.push({
    type: 'message',
    assistant,
    user: !assistant,
    prompt: typeof content === 'string',
    blocks: Array.isArray(content),
    text: blocks.some((block) => block.type === 'text'),
    toolResult: blocks.some((block) => block.type === 'tool_result'),
    ...(assistant ? claudeModel(message.model) : { local: null, model: null }),
  });
  for (const block of blocks) {
    if (block.type === 'tool_use') signals.push(toolStart(block));
    else if (block.type === 'tool_result') signals.push({ type: 'tool-end', callId: callId(block.tool_use_id) });
  }
  return signals;
}

/**
 * What the format canary (live/drift.js) asks of a record: whether it is of a kind this adapter
 * recognises (a user or assistant message, a system record, or a bookkeeping record it skips), and
 * the Claude Code version it names. A record of any other kind is unknown, a message or not.
 * @param {unknown} value
 * @returns {{ known: boolean, version: string | null }}
 */
function claudeRecordFacts(value) {
  const record = plainObject(value) ? value : {};
  return {
    known: ((record.type === 'user' || record.type === 'assistant') && plainObject(record.message)) ||
      record.type === 'system' || (typeof record.type === 'string' && BOOKKEEPING_KINDS.has(record.type)),
    version: typeof record.version === 'string' ? record.version : null,
  };
}

/** Whether a transcript line can be a title record: it names one of their kinds. @param {Buffer | string} line */
const mayBeClaudeTitle = (line) => Object.keys(TITLE_RECORDS).some((type) => line.includes(`"${type}"`));

/**
 * A session's title, from a record Claude Code writes beside its messages, undated and many times
 * over: `ai-title` (Claude's own words for the session) or `custom-title` (the name the person
 * gave it). Null for any other record, and for a title that is not text or leaves nothing.
 * Security: whatever the person typed can be in it: a transcript's text, kept as one plain line
 * with a cap (`plainLine`).
 * @param {unknown} value
 * @returns {{ kind: 'ai' | 'custom', text: string } | null}
 */
function claudeTitle(value) {
  if (!plainObject(value) || typeof value.type !== 'string' || !Object.hasOwn(TITLE_RECORDS, value.type)) return null;
  const [kind, field] = TITLE_RECORDS[value.type];
  const title = value[field];
  const text = typeof title === 'string' ? plainLine(title.slice(0, TITLE_SCAN), TITLE_CHARS) : '';
  return text ? { kind, text } : null;
}

/**
 * Whether a record shows work, from its facts: a turn end, an assistant message, a prompt or text
 * from the user, or a user's tool result with an id.
 * @param {ClaudeSignal[]} facts
 * @returns {boolean}
 */
function showsWork(facts) {
  // A tool-end fact comes only after its message's fact, so an assistant's has already counted.
  return facts.some((fact) => fact.type === 'turn-end' ||
    (fact.type === 'message' && (fact.assistant || fact.prompt || fact.text)) ||
    (fact.type === 'tool-end' && fact.callId));
}

/**
 * A call's id in both models: its text as written. Any other value is no id, so the call is one a
 * result cannot meet: it opens no call in live and launches no drone in either model.
 * @param {unknown} id
 */
const callId = (id) => (typeof id === 'string' && id ? id : null);

/**
 * @param {Record<string, any>} block
 * @returns {ClaudeToolStart}
 */
function toolStart(block) {
  const input = block.input || {};
  // Security: one check of the path for both models (fields.js). A path it refuses names no file,
  // so no build and no ship detail is made of it.
  const named = typeof input.file_path === 'string';
  const filePath = named ? safePath(input.file_path) : null;
  // Security: what a tool call says it looks for or does is a transcript's text, shown as one line.
  let detail = null;
  if (!named && typeof input.pattern === 'string') detail = plainCut(input.pattern, DETAIL_LIMIT) || null;
  else if (!named && typeof input.description === 'string') detail = plainCut(input.description, DETAIL_LIMIT) || null;
  return { type: 'tool-start', callId: callId(block.id), tool: block.name, filePath, detail };
}

/**
 * Claude Code's own reading of a tool name, which the live view keeps. History maps every
 * provider's tools through classifyTool instead.
 * @param {any} tool
 * @returns {{ status: string, build: boolean, spawn: boolean }}
 */
function claudeTool(tool) {
  return { status: TOOL_STATUS[tool] || 'Working', build: BUILD_TOOLS.has(tool), spawn: SPAWN_TOOLS.has(tool) };
}

module.exports = { TITLE_CHARS, claudeRecordToSignals, claudeRecordFacts, claudeTitle, claudeTool, mayBeClaudeTitle };
