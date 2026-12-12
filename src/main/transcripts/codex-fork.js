// @ts-check
'use strict';

// A forked Codex rollout's copied prefix. Codex writes a fork as the child's own session_meta, then
// the parent's records copied whole (the parent's session_meta first), then a
// thread_settings_applied event naming the child, all in one append (core/src/session/mod.rs,
// record_initial_history). That event names the child since CLI 0.152.0; 0.146 to 0.151 wrote it
// without a thread id, and earlier versions wrote none. So only a rollout whose own session_meta
// names 0.152.0 or later opens a prefix: any other is read as before.

const { firstTrimmed } = require('./fields');

const MARKED_SINCE = [0, 152, 0];

/**
 * Whether the Codex CLI version a rollout's own session_meta names closes each copied prefix with
 * an event naming the rollout's thread: 0.152.0 or later, not counting a 0.152.0 prerelease.
 * @param {unknown} version
 */
function codexMarksForks(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(firstTrimmed(version) || '');
  if (!match) return false;
  for (let part = 0; part < 3; part++) {
    const value = Number(match[part + 1]);
    if (value !== MARKED_SINCE[part]) return value > MARKED_SINCE[part];
  }
  return !match[4];
}

/**
 * After a record read inside a copied prefix: the prefix closes at the event that names the
 * rollout's own session. A copied one names the parent or an earlier thread, or none.
 * @param {string} recordType
 * @param {Record<string, any>} payload
 * @param {Record<string, any>} state
 */
function leaveCopiedPrefix(recordType, payload, state) {
  const named = recordType === 'event_msg' && typeof payload.type === 'string'
    && payload.type.toLowerCase() === 'thread_settings_applied' ? firstTrimmed(payload.thread_id) : null;
  if (named && typeof state.sessionId === 'string' && named.toLowerCase() === state.sessionId.toLowerCase()) {
    state.copiedPrefix = false;
  }
  return state;
}

module.exports = { codexMarksForks, leaveCopiedPrefix };
