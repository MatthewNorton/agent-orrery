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

module.exports = { codexMarksForks };
