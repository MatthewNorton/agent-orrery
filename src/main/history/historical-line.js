// @ts-check
'use strict';

// How one transcript line becomes history signals. Codex lines go through the shared
// adapter; Claude records get history's own reading below.

const { classifyTool, createAdapterState, normalizeProvider } = require('../provider-adapters');
const { fnv1a } = require('../shared/hash');
const { claudeRecordToSignals } = require('../transcripts/claude');
const { adaptCodexRecord } = require('../transcripts/codex');
const { copiedPrefixAfter } = require('../transcripts/codex-fork');
const { plainObject, safeId } = require('../transcripts/fields');
const { parseJsonLine } = require('./jsonl');

/**
 * @import { IndexEntry } from './index-builder'
 * @import { TimestampGuard } from './jsonl'
 */

/**
 * @typedef {object} ParsedLine
 * @property {Record<string, any>[]} signals each stamped with the record's timestamp
 * @property {Record<string, any> | null} adapterState
 * @property {boolean} claudeSessionEmitted
 * @property {number | null} recordTs
 */

/**
 * @param {IndexEntry} entry
 * @param {Buffer} line
 * @param {number} lineOffset
 * @param {Record<string, any> | null} adapterState
 * @param {boolean} claudeSessionEmitted
 * @param {TimestampGuard} safeTimestamp
 * @returns {ParsedLine}
 */
function parseHistoricalLine(entry, line, lineOffset, adapterState, claudeSessionEmitted, safeTimestamp) {
  const record = parseJsonLine(line);
  const ts = record ? safeTimestamp(record.timestamp) : null;
  if (!record || ts === null) {
    // A Codex record dropped for its timestamp still opens or closes a fork's copied prefix, as live reads it.
    const flips = record && adapterState && entry.provider === 'codex'
      && copiedPrefixAfter(record, adapterState) !== Boolean(adapterState.copiedPrefix);
    const state = flips ? { ...adapterState, copiedPrefix: !adapterState.copiedPrefix } : adapterState;
    return { signals: [], adapterState: state, claudeSessionEmitted, recordTs: ts };
  }
  if (entry.provider === 'codex') {
    const adapted = adaptParsedCodexRecord(record, adapterState, ts);
    const signals = (adapted && Array.isArray(adapted.signals) ? adapted.signals : [])
      .filter((signal) => signal && Number.isFinite(signal.ts))
      .map((signal) => ({ ...signal, ts }));
    return {
      signals,
      adapterState: adapted && adapted.state ? adapted.state : adapterState,
      claudeSessionEmitted,
      recordTs: ts,
    };
  }
  const signals = historicalClaudeSignals(entry, record, lineOffset, ts, claudeSessionEmitted);
  return { signals, adapterState, claudeSessionEmitted: claudeSessionEmitted || signals.length > 0, recordTs: ts };
}

/**
 * What adaptLine('codex', line, state, { now }) does for a line that parses to `record`: the
 * same state check and copy and the same reducer, without parsing the line again.
 * @param {Record<string, any>} record
 * @param {Record<string, any> | null} state
 * @param {number} now
 */
function adaptParsedCodexRecord(record, state, now) {
  const base = plainObject(state) && normalizeProvider(state.provider) === 'codex'
    ? state : createAdapterState('codex');
  return adaptCodexRecord(record, { ...base, provider: 'codex' }, now);
}

/**
 * History's reading of one Claude record, which yields nothing unless the record shows work
 * (claudeRecordToSignals). The session is announced once per source, with the first record that
 * does, at its indexed project path. A prompt, any assistant message and user text each start a turn.
 * Only assistant tool calls and user tool results count, named in the cross-provider
 * vocabulary. The merge orders signals by position, so their order and count are part of
 * the contract.
 * @param {IndexEntry} entry
 * @param {Record<string, any>} record
 * @param {number} lineOffset
 * @param {number} ts
 * @param {boolean} sessionEmitted
 */
function historicalClaudeSignals(entry, record, lineOffset, ts, sessionEmitted) {
  const signal = (type, fields = {}) => ({ type, provider: 'claude', sessionId: entry.sessionId, ...fields, ts });
  const signals = [];
  let message = null;
  let calls = 0;
  for (const fact of claudeRecordToSignals(record)) {
    if (fact.type === 'session') {
      if (!sessionEmitted) {
        signals.push(signal('session', {
          cwd: entry.projectPath, kind: fact.kind === 'drone' ? 'drone' : entry.kind,
        }));
      }
    } else if (fact.type === 'turn-end') {
      signals.push(signal('turn-end'));
    } else if (fact.type === 'message') {
      message = fact;
      const facts = fact.assistant ? { local: fact.local, model: fact.model } : {};
      if ((fact.user && fact.prompt) || fact.assistant) signals.push(signal('turn-start', facts));
      if (fact.blocks && fact.user && fact.text) signals.push(signal('turn-start'));
    } else if (fact.type === 'tool-start' && message.assistant) {
      const own = carriedId(fact.callId);
      // A call with no id gets one of its own, by its place in its record, so its build counts once.
      const callId = own || `line-${lineOffset.toString(16)}-${calls}`;
      calls += 1;
      const classified = classifyTool(fact.tool);
      signals.push(signal('tool-start', {
        callId, tool: classified.tool, status: classified.status, ...(own ? {} : { unnamed: true }),
      }));
      if (classified.build && fact.filePath) {
        signals.push(signal('build', { callId, files: [fact.filePath], success: true }));
      }
    } else if (fact.type === 'tool-end' && message.user) {
      const callId = carriedId(fact.callId);
      if (callId) signals.push(signal('tool-end', { callId }));
    }
  }
  return signals;
}

/**
 * The id history carries a Claude call under: its own when history carries it exactly as written,
 * else a hash of it, so a call and its result meet exactly where they do in live, by the same text.
 * An id spelled like one history makes up (`line-…`, `id-…`) is hashed too, so no written id
 * meets a made-up one. The hash is 32 bits: two texts with one hash would meet in history alone.
 * @param {string | null} id
 */
const carriedId = (id) => {
  if (!id) return null;
  return safeId(id) === id && !/^(line|id)-/.test(id) ? id : `id-${fnv1a(id).toString(16)}`;
};

module.exports = { parseHistoricalLine, historicalClaudeSignals };
