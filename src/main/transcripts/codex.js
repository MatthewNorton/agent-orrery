// @ts-check
'use strict';

const { plainObject, safeId, safePath, firstTrimmed, fileLeaf } = require('./fields');
const { codexProviderIsLocal, modelName } = require('./model');
const { codexMarksForks } = require('./codex-fork');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(UUID, 'ig');
const LATER_ROLLOUT_RE = new RegExp(`^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(${UUID})_(${UUID})\\.jsonl$`, 'i');
const STRICT_UUID_RE = new RegExp(`^${UUID}$`, 'i');
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The most files one record of a build gives here, and the most of them live and history count.
const MAX_BUILD_FILES = 256;
const TASK_MARKER_RE = /(?:^|\s)agent-universe:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?=\s|$)/i;
const RECORD_TYPES = new Set(['session_meta', 'turn_context', 'response_item', 'event_msg']);

/**
 * What a Codex rollout's POSIX or Windows filename gives. Codex names a thread's rollout
 * `rollout-<time>-<thread id>.jsonl` and a later rollout of the same thread (thread/revert writes
 * one) `rollout-<time>-<thread id>_<rollout id>.jsonl`; the thread id is the session. Any other
 * name gives the last UUID in its leaf, or none. `rolloutKey` tells the file apart from the others
 * both models find. A name that gives an id makes the key alone: a later rollout's thread and own
 * id (the slash keeps it apart from every thread id), else the session id. For a name that gives
 * none, the key is the leaf in lower case and the session the file's own session_meta names, so the
 * file keeps its key when it moves between session folders; the `file:` prefix keeps it apart from
 * every key a name makes.
 * @param {string} filename
 * @returns {{ sessionId: string | null, rolloutKey: (ownSessionId: string) => string }}
 */
function codexRolloutName(filename) {
  const leaf = fileLeaf(filename);
  const later = LATER_ROLLOUT_RE.exec(leaf);
  if (later) {
    const key = `${later[1]}/${later[2]}`.toLowerCase();
    return { sessionId: later[1].toLowerCase(), rolloutKey: () => key };
  }
  const sessionId = lastUuid(leaf);
  return { sessionId, rolloutKey: (ownSessionId) => sessionId || `file:${leaf.toLowerCase()}:${ownSessionId}` };
}

/**
 * The session id a Codex rollout's filename gives (codexRolloutName).
 * @param {unknown} filename
 * @returns {string | null}
 */
function codexSessionIdFromFilename(filename) {
  return typeof filename === 'string' && filename ? codexRolloutName(filename).sessionId : null;
}

/**
 * A rollout's own id, from its filename, when it is a UUIDv7: the thread id that names a thread's
 * first rollout, or a later rollout's own id. Codex makes both with `Uuid::now_v7()`
 * (`ThreadId::new`), whose first 48 bits are the UTC time in ms, so such ids sort by the time
 * their rollouts were made. Null for any other id.
 * @param {unknown} filename
 * @returns {{ id: string, madeAt: number } | null}
 */
function codexRolloutV7Id(filename) {
  const id = typeof filename === 'string' ? lastUuid(fileLeaf(filename)) : null;
  return id && UUID_V7_RE.test(id) ? { id, madeAt: parseInt(id.slice(0, 8) + id.slice(9, 13), 16) } : null;
}

/**
 * The session a session_meta gives its rollout when it is the rollout's own: the id the rollout is
 * expected to have (from its name), matched without regard to case, or the meta's id when none is
 * expected. Null for a meta that names another session.
 * @param {string} metaId
 * @param {string | null | undefined} expectedId
 * @returns {string | null}
 */
function codexOwnSessionId(metaId, expectedId) {
  if (!expectedId) return sessionIdOf(metaId);
  return sameId(metaId, expectedId) ? expectedId : null;
}

/**
 * A rollout's own session_meta among the records of its head, read as its session: when the
 * rollout's name gives an id, the first meta whose id is that id (codexOwnSessionId), else the
 * first meta, which Codex's own reader takes as the rollout's (later ones are copied from fork
 * history; rollout/src/recorder.rs). Reads `records` only as far as that meta.
 * @param {Iterable<unknown>} records
 * @param {string | null} filenameId
 */
function codexOwnMeta(records, filenameId) {
  for (const record of records) {
    if (!plainObject(record) || record.type !== 'session_meta') continue;
    const session = codexRecordToSignals(record).find((signal) => signal.type === 'session');
    const sessionId = session ? codexOwnSessionId(session.sessionId, filenameId) : null;
    if (!session || !sessionId) continue;
    return {
      sessionId, cwd: session.cwd, kind: session.kind, parentSessionId: codexParentSessionId(record.payload),
      local: session.local, model: session.model || null, timestamp: session.ts || 0,
      cliVersion: firstTrimmed(record.payload.cli_version),
    };
  }
  return null;
}

/**
 * A session id as every reference to it is kept: a UUID in lower case, as Codex writes them and
 * as a rollout's name gives them, and any other id as it is.
 * @param {string} id
 */
function sessionIdOf(id) {
  return STRICT_UUID_RE.test(id) ? id.toLowerCase() : id;
}

/** @param {string} leaf */
function lastUuid(leaf) {
  let last = null;
  for (const match of leaf.matchAll(UUID_RE)) last = match[0];
  return last ? last.toLowerCase() : null;
}

/**
 * Convert one already-parsed Codex record into privacy-safe structural facts.
 * This function is deliberately stateless; adaptCodexRecord adds source ownership and
 * skips the records a fork copied from its parent (CLI 0.152.0 on) when tailing a concrete rollout.
 * @param {unknown} record
 * @returns {Array<Record<string, any>>}
 */
function codexRecordToSignals(record) {
  if (!plainObject(record)) return [];
  const payload = plainObject(record.payload) ? record.payload : {};
  const recordType = safeToken(record.type);
  const payloadType = safeToken(payload.type);
  const parsedTs = recordTimestamp(record.timestamp, payload.timestamp, null);
  const withTs = (signal) => {
    if (parsedTs !== null) signal.ts = parsedTs;
    return signal;
  };

  if (recordType === 'session_meta') {
    // Subagent rollouts keep the root session in `session_id` but assign the
    // child thread its own `id`; the rollout filename and ship identity use id.
    const sessionId = safeId(firstTrimmed(payload.id, payload.session_id, record.session_id));
    const cwd = safePath(payload.cwd);
    if (!sessionId || !cwd) return [];
    const threadSource = typeof payload.thread_source === 'string'
      ? payload.thread_source.trim().toLowerCase()
      : null;
    const source = payload.source;
    const nestedSubagent = plainObject(source)
      && (plainObject(source.subagent) || source.thread_source === 'subagent');
    const fallbackDrone = threadSource === null
      && Boolean(safePath(payload.agent_path) || safeId(payload.parent_thread_id) || nestedSubagent);
    const kind = threadSource === 'subagent' || fallbackDrone ? 'drone' : 'main';
    const local = codexProviderIsLocal(payload.model_provider);
    const model = modelName(payload.model);
    return [withTs({
      type: 'session', sessionId, cwd, kind,
      ...(local === null ? {} : { local }), ...(model === null ? {} : { model }),
    })];
  }

  // Each turn restates the model, which the user may switch mid-session.
  if (recordType === 'turn_context') {
    const model = modelName(payload.model);
    return model === null ? [] : [withTs({ type: 'turn-context', model })];
  }

  if (recordType === 'response_item') {
    if (payloadType === 'message' && safeToken(payload.role) === 'user') {
      const taskId = taskMarkerFromContent(payload.content);
      return taskId ? [withTs({ type: 'task-claim', taskId })] : [];
    }
    if (payloadType === 'function_call' || payloadType === 'custom_tool_call') {
      const callId = safeId(firstTrimmed(payload.call_id, payload.id));
      if (!callId) return [];
      return [withTs({
        type: 'tool-start',
        callId,
        tool: safeToolName(payload.name),
      })];
    }
    if (payloadType === 'function_call_output' || payloadType === 'custom_tool_call_output') {
      const callId = safeId(firstTrimmed(payload.call_id, payload.id));
      return callId ? [withTs({ type: 'tool-end', callId })] : [];
    }
    return [];
  }

  if (recordType !== 'event_msg') return [];
  const patch = appliedPatch(payloadType, payload);
  if (patch) {
    const files = safeChangedPaths(patch.changes);
    if (files.length === 0) return [];
    const callId = safeId(patch.callId);
    return [withTs({ type: 'build', files, ...(callId ? { callId } : {}) })];
  }
  if (payloadType === 'task_started') return [withTs({ type: 'turn-start' })];
  if (payloadType === 'task_complete') return [withTs({ type: 'turn-end' })];
  if (payloadType === 'turn_aborted') return [withTs({ type: 'turn-aborted' })];
  return [];
}

/**
 * What the format canary (live/drift.js) asks of a record: whether its type is one this adapter
 * reads, before any ownership or path check, and the CLI version it names.
 * @param {unknown} record
 * @returns {{ known: boolean, version: string | null }}
 */
function codexRecordFacts(record) {
  if (!plainObject(record)) return { known: false, version: null };
  const payload = plainObject(record.payload) ? record.payload : {};
  return { known: RECORD_TYPES.has(safeToken(record.type)), version: firstTrimmed(payload.cli_version) };
}

/**
 * Adapt one parsed record for a tailed rollout. `state` is the caller's private copy of the
 * adapter cursor; it is updated in place and returned with the signals.
 * @param {Record<string, any>} record
 * @param {Record<string, any>} state
 * @param {number} now
 */
function adaptCodexRecord(record, state, now) {
  const payload = plainObject(record.payload) ? record.payload : {};
  const recordType = safeToken(record.type);
  // A fork's copied prefix (transcripts/codex-fork.js) holds the parent's records, not this rollout's,
  // up to the event that names this rollout; a copied one names the parent, an earlier thread or none.
  if (state.copiedPrefix) {
    const named = recordType === 'event_msg' && safeToken(payload.type) === 'thread_settings_applied'
      && firstTrimmed(payload.thread_id);
    if (named && sameId(named, state.sessionId)) state.copiedPrefix = false;
    return { state, signals: [] };
  }
  const rawSignals = codexRecordToSignals(record);
  const ts = recordTimestamp(record.timestamp, payload.timestamp, now);

  if (recordType === 'session_meta') {
    const session = rawSignals.find((signal) => signal.type === 'session');
    if (!session) return { state, signals: [] };
    const ownId = codexOwnSessionId(session.sessionId, state.expectedSessionId);
    if (!ownId) {
      if (state.marksForks) state.copiedPrefix = true;
      return { state, signals: [] };
    }

    state.sessionId = ownId;
    state.expectedSessionId = ownId;
    state.ownSessionSeen = true;
    state.marksForks = codexMarksForks(payload.cli_version);
    state.cwd = session.cwd || state.cwd;
    state.kind = session.kind;
    state.parentSessionId = codexParentSessionId(payload);

    const sessionSignal = {
      ...session,
      provider: 'codex',
      sessionId: state.sessionId,
      ts: Number.isFinite(session.ts) ? session.ts : ts,
    };
    return { state, signals: [sessionSignal] };
  }

  // Nothing before the rollout's own session_meta is its own.
  if (!state.ownSessionSeen || !state.sessionId) {
    return { state, signals: [] };
  }

  const signals = rawSignals.map((signal) => ({
    ...signal,
    provider: 'codex',
    sessionId: state.sessionId,
    ts: Number.isFinite(signal.ts) ? signal.ts : ts,
  }));
  return { state, signals };
}

/**
 * The parent thread of a forked or subagent rollout, from its session_meta payload, kept as the
 * parent's own session id is (sessionIdOf).
 * @param {Record<string, any>} payload
 * @returns {string | null}
 */
function codexParentSessionId(payload) {
  const id = parentReference(payload);
  return id ? sessionIdOf(id) : null;
}

/** @param {Record<string, any>} payload */
function parentReference(payload) {
  const direct = safeId(firstTrimmed(payload.parent_thread_id, payload.forked_from_id));
  if (direct) return direct;
  const source = payload.source;
  if (!plainObject(source)) return null;

  const sourceDirect = safeId(firstTrimmed(source.parent_thread_id, source.forked_from_id));
  if (sourceDirect) return sourceDirect;
  if (!plainObject(source.subagent)) return null;

  const subagentDirect = safeId(firstTrimmed(
    source.subagent.parent_thread_id,
    source.subagent.forked_from_id
  ));
  if (subagentDirect) return subagentDirect;
  if (!plainObject(source.subagent.thread_spawn)) return null;
  return safeId(firstTrimmed(
    source.subagent.thread_spawn.parent_thread_id,
    source.subagent.thread_spawn.forked_from_id
  ));
}

function taskMarkerFromContent(content) {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (!plainObject(part) || safeToken(part.type) !== 'input_text' || typeof part.text !== 'string') {
      continue;
    }
    const match = TASK_MARKER_RE.exec(part.text);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

/**
 * The changes and call id of a patch Codex applied, or null. A legacy rollout records it as a
 * successful patch_apply_end, a paginated one as a completed FileChange item. Codex's own
 * conversions between the two copy the call id to the item id and back, so that id is the dedupe
 * key in either form.
 * @param {string} payloadType
 * @param {Record<string, any>} payload
 * @returns {{ changes: unknown, callId: unknown } | null}
 */
function appliedPatch(payloadType, payload) {
  if (payloadType === 'patch_apply_end') {
    return payload.success === true ? { changes: payload.changes, callId: payload.call_id } : null;
  }
  if (payloadType !== 'item_completed' || !plainObject(payload.item)) return null;
  const { item } = payload;
  return safeToken(item.type) === 'filechange' && safeToken(item.status) === 'completed'
    ? { changes: item.changes, callId: item.id } : null;
}

function safeChangedPaths(changes) {
  let candidates = [];
  if (plainObject(changes)) {
    candidates = Object.keys(changes);
  } else if (Array.isArray(changes)) {
    candidates = changes.map((entry) => plainObject(entry) ? entry.path : null);
  }

  const files = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const file = safePath(candidate);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    if (files.length >= MAX_BUILD_FILES) break;
  }
  return files;
}

function safeToolName(value) {
  if (typeof value !== 'string') return 'unknown';
  const name = value.trim().slice(0, 64);
  return name && /^[A-Za-z0-9_.:-]+$/.test(name) ? name : 'unknown';
}

function safeToken(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_]*$/i.test(value) ? value.toLowerCase() : '';
}

function sameId(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

/** A finite number, or a parseable date string, from the first value that has one. */
function recordTimestamp(primary, secondary, fallback) {
  for (const value of [primary, secondary]) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

module.exports = {
  codexSessionIdFromFilename,
  codexRolloutName,
  codexRolloutV7Id,
  codexOwnMeta,
  codexRecordToSignals,
  codexRecordFacts,
  adaptCodexRecord,
  codexParentSessionId,
  MAX_BUILD_FILES,
};
