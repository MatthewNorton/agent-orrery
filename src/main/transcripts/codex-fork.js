// @ts-check
'use strict';

// A forked Codex rollout's copied prefix. Codex writes a fork as the child's own session_meta, then
// the parent's records copied whole (the parent's session_meta first), then a
// thread_settings_applied event naming the child, all in one append (core/src/session/mod.rs,
// record_initial_history). That event names the child since CLI 0.152.0; 0.146 to 0.151 wrote it
// without a thread id, and earlier versions wrote none. So only a rollout whose own session_meta
// names 0.152.0 or later opens a prefix: any other is read as before.

const { plainObject, firstTrimmed, safeToken, sameId } = require('./fields');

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
 * Whether a copied prefix is open after `record`, for a rollout whose adapter state is `state`.
 * In a rollout whose CLI marks forks, a session_meta that names another thread opens one, whatever
 * else it holds and however that id string is spelled: Codex writes a rollout's own session_meta
 * once, so one naming another thread is a copy. The thread_settings_applied event that names the
 * rollout's own session closes it; a copied one names the parent, an earlier thread or none.
 * @param {Record<string, any>} record
 * @param {Record<string, any>} state
 */
function copiedPrefixAfter(record, state) {
  const payload = plainObject(record.payload) ? record.payload : {};
  const recordType = safeToken(record.type);
  if (state.copiedPrefix) {
    const named = recordType === 'event_msg' && safeToken(payload.type) === 'thread_settings_applied'
      && firstTrimmed(payload.thread_id);
    return !(named && sameId(named, state.sessionId));
  }
  if (!state.marksForks || recordType !== 'session_meta') return false;
  const metaId = firstTrimmed(payload.id, payload.session_id, record.session_id);
  return metaId !== null && !sameId(metaId, state.sessionId);
}

module.exports = { codexMarksForks, copiedPrefixAfter };
