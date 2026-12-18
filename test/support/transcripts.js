'use strict';

// Shared fixtures for the Tracker / ReplaySource characterization tests.
// Every transcript write pins the file mtime to the mocked clock, because the
// Tracker compares Date.now() against real mtimes for its 5- and 15-minute
// windows.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Tracker } = require('../../src/main/tracker');
const { ReplaySource } = require('../../src/main/replay-source');

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.UTC(2026, 6, 21, 12, 0, 0);
const SLUG = 'C--workspace-demo';
const CLAUDE_SESSION = '7c0d5f8e-1111-4222-8333-444455556666';
const CODEX_SESSION = '019f0000-0000-7000-8000-000000000201';
// A later rollout of the CODEX_SESSION thread, and the thread it was forked from.
const CODEX_LATER = '019f0000-0000-7000-8000-000000000299';
const CODEX_PARENT = '019f0000-0000-7000-8000-000000000111';
const TASK_ID = '3f2a6c1e-8b4d-4e5f-9a6b-7c8d9e0f1a2b';
const HELPER_AGENT = 'a1b2c3d4e5f600001';
const SHIP_ID = `ship:${SLUG}:${CLAUDE_SESSION}`;
const codexShipId = (sessionId) => `ship:codex:${sessionId}`;
// A build event's file with '/' between its folders, as history writes it and live does on POSIX.
const posixPath = (file) => file.replaceAll('\\', '/');
// Each ship of a snapshot as [id, builds], sorted.
const shipBuilds = (snapshot) => snapshot.ships.map((ship) => [ship.id, ship.builds]).sort();
const CODEX_SHIP_ID = codexShipId(CODEX_SESSION);

// Independent oracle for the fnv1a id/seed contract shared by both models.
function fnv1a(value) {
  const input = String(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hex8(value) {
  return fnv1a(value).toString(16).padStart(8, '0');
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function setMtime(file, ms) {
  fs.utimesSync(file, ms / 1000, ms / 1000);
}

function appendJsonl(file, records, mtimeMs = Date.now()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  setMtime(file, mtimeMs);
}

// A universe-state.json left by an earlier run.
function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

// The universe-state.json (or its .bak) as it is on disk.
function readState(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function createWorld(t, { now = T0 } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now });
  // onToolUse samples 12% of non-build tool calls into the feed.
  t.mock.method(Math, 'random', () => 0.99);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'au-characterize-'));
  const owned = [];
  // One hook, in this order: saveState() on stop() would recreate a deleted root.
  t.after(() => {
    for (const item of owned) item.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const projectDir = path.join(root, 'workspace', 'demo');
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  const claudeRoot = path.join(root, 'claude', 'projects');
  const codexRoot = path.join(root, 'codex', 'sessions');
  const codexArchive = path.join(root, 'codex', 'archived_sessions');
  const statePath = path.join(root, 'state', 'universe-state.json');
  const providerConfigPath = path.join(root, 'state', 'providers.json');

  return {
    root,
    projectDir,
    claudeRoot,
    codexRoot,
    codexArchive,
    statePath,
    providerConfigPath,
    clock: {
      now: () => Date.now(),
      set: (ms) => t.mock.timers.setTime(ms),
    },
    claudeFile(slug = SLUG, session = CLAUDE_SESSION) {
      return path.join(claudeRoot, slug, `${session}.jsonl`);
    },
    // A helper's (subagent's) transcript, beside its session's own as Claude Code writes it.
    helperFile(agentId = HELPER_AGENT, slug = SLUG, session = CLAUDE_SESSION) {
      return path.join(claudeRoot, slug, session, 'subagents', `agent-${agentId}.jsonl`);
    },
    codexFile(sessionId = CODEX_SESSION, dir = codexRoot) {
      return path.join(dir, '2026', '07', '21', `rollout-2026-07-21T12-00-00-${sessionId}.jsonl`);
    },
    live({ statePath: trackerStatePath = statePath, ...options } = {}) {
      const tracker = new Tracker(trackerStatePath, {
        claudeProjectsDir: claudeRoot,
        codexSessionDirs: [codexRoot],
        providerConfigPath,
        ...options,
      });
      owned.push(tracker);
      return { tracker, take: collect(tracker) };
    },
    replay(options = {}) {
      const source = new ReplaySource({
        claudeProjectsDir: claudeRoot,
        codexSessionDirs: [codexRoot],
        now: () => T0 + 60 * MIN,
        ...options,
      });
      owned.push(source);
      const states = [];
      source.on('state', (state) => states.push(state));
      return { source, take: collect(source), states };
    },
  };
}

// Returns a function that hands back (and forgets) every event emitted so far.
function collect(emitter) {
  const batches = [];
  emitter.on('events', (batch) => batches.push(batch));
  return () => batches.splice(0).flat();
}

function ofType(events, type) {
  return events.filter((event) => event.type === type);
}

function countTypes(events) {
  const counts = {};
  for (const event of events) counts[event.type] = (counts[event.type] || 0) + 1;
  return counts;
}

const claude = {
  prompt: (cwd, ts, text = 'private prompt') => ({
    type: 'user', timestamp: iso(ts), cwd,
    message: { role: 'user', content: text },
  }),
  tool: (cwd, ts, id, name, input = {}) => ({
    type: 'assistant', timestamp: iso(ts), cwd,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  }),
  result: (cwd, ts, id) => ({
    type: 'user', timestamp: iso(ts), cwd,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'private' }] },
  }),
  turnDone: (cwd, ts) => ({ type: 'system', subtype: 'turn_duration', timestamp: iso(ts), cwd }),
  // Claude Code 2.1's copy of one message of an API request: no timestamp, no cwd.
  blob: (record) => ({ type: 'api-request-blob', hash: 'blob-fixture', sessionId: CLAUDE_SESSION, message: record.message }),
  // A record as a helper's transcript holds it: its session's id, and the helper's own.
  helper: (record, agentId = HELPER_AGENT) => ({ ...record, isSidechain: true, sessionId: CLAUDE_SESSION, agentId }),
};

// A Codex patch's `changes`: every file under the same change.
const changesFor = (files, change) => Object.fromEntries(files.map((file) => [file, change]));

const codex = {
  meta: (ts, id, cwd, extra = {}) => ({
    timestamp: iso(ts), type: 'session_meta',
    payload: { id, session_id: id, cwd, thread_source: 'user', ...extra },
  }),
  // A later rollout's session_meta as Codex writes it: the thread's own id, the thread it was forked
  // from, and the prefix of the thread's earlier rollout it keeps.
  laterMeta: (ts, cwd, extra = {}) => codex.meta(ts, CODEX_SESSION, cwd, {
    forked_from_id: CODEX_PARENT, history_mode: 'paginated',
    history_base: { thread_id: CODEX_SESSION, end_ordinal_exclusive: 885, end_byte_offset: 4096 }, ...extra,
  }),
  turnContext: (ts, model) => ({ timestamp: iso(ts), type: 'turn_context', payload: { model } }),
  call: (ts, callId, name) => ({
    timestamp: iso(ts), type: 'response_item',
    payload: { type: 'function_call', call_id: callId, name, arguments: '{"cmd":"private"}' },
  }),
  output: (ts, callId) => ({
    timestamp: iso(ts), type: 'response_item',
    payload: { type: 'function_call_output', call_id: callId, output: 'private' },
  }),
  patchCall: (ts, callId) => ({
    timestamp: iso(ts), type: 'response_item',
    payload: { type: 'custom_tool_call', call_id: callId, name: 'apply_patch', input: 'private' },
  }),
  patchOutput: (ts, callId) => ({
    timestamp: iso(ts), type: 'response_item',
    payload: { type: 'custom_tool_call_output', call_id: callId, output: 'private' },
  }),
  // An applied patch as a legacy rollout records it. `payload` overrides its fields (success, changes).
  patched: (ts, callId, files, payload = {}) => ({
    timestamp: iso(ts), type: 'event_msg',
    payload: {
      type: 'patch_apply_end', call_id: callId, success: true,
      changes: changesFor(files, { type: 'update', content: 'private' }),
      ...payload,
    },
  }),
  // The same applied patch as a paginated rollout records it: a completed FileChange item. `item`
  // overrides its fields (status, changes).
  fileChanged: (ts, id, files, item = {}) => ({
    timestamp: iso(ts), type: 'event_msg',
    payload: {
      type: 'item_completed', thread_id: 'private-thread', turn_id: 'private-turn',
      started_at_ms: ts, completed_at_ms: ts,
      item: {
        type: 'FileChange', id, status: 'completed', stdout: 'private', stderr: 'private',
        changes: changesFor(files, { type: 'update', unified_diff: 'private', move_path: null }),
        ...item,
      },
    },
  }),
  userText: (ts, text) => ({
    timestamp: iso(ts), type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  }),
  event: (ts, type) => ({ timestamp: iso(ts), type: 'event_msg', payload: { type } }),
  // The event Codex writes after a fork's copied prefix, naming the child (CLI 0.152.0 on), and
  // on a settings change; with no thread id as 0.146 to 0.151 wrote it.
  applied: (ts, threadId) => ({
    timestamp: iso(ts), type: 'event_msg',
    payload: { type: 'thread_settings_applied', ...(threadId ? { thread_id: threadId } : {}), thread_settings: { model: 'private' } },
  }),
};

// A Codex CLI that closes each copied fork prefix with an event naming the child.
const CODEX_FORKING_CLI = '0.174.0-alpha.17';

// The file of the CODEX_SESSION thread's later rollout in a world.
const codexLaterFile = (world) => world.codexFile(`${CODEX_SESSION}_${CODEX_LATER}`);

// pick(keys)(item): the item's `keys` only, to compare a few fields of an event or a record.
const pick = (keys) => (item) => Object.fromEntries(keys.map((key) => [key, item[key]]));

/** A UUIDv7 made at `ms`, as Codex makes a thread's id and a later rollout's own id. */
const v7 = (ms, node = '000000000001') => {
  const hex = ms.toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${node}`;
};

module.exports = {
  SEC,
  MIN,
  T0,
  SLUG,
  CLAUDE_SESSION,
  CODEX_SESSION,
  CODEX_LATER,
  CODEX_PARENT,
  CODEX_FORKING_CLI,
  TASK_ID,
  SHIP_ID,
  CODEX_SHIP_ID,
  codexShipId,
  v7,
  posixPath,
  shipBuilds,
  codexLaterFile,
  fnv1a,
  hex8,
  iso,
  setMtime,
  appendJsonl,
  writeState,
  readState,
  createWorld,
  ofType,
  countTypes,
  pick,
  claude,
  codex,
};
