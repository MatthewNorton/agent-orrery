// @ts-check
'use strict';

/**
 * Runs `run` at most once per interval, trailing: a burst of calls is answered by one run. The
 * first call after a quiet interval runs on the next turn.
 * @param {() => void} run
 * @param {number} intervalMs
 */
function createThrottle(run, intervalMs) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let pending = null;
  let last = -Infinity;
  return {
    schedule() {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        last = Date.now();
        run();
      }, Math.max(0, last + intervalMs - Date.now()));
      if (typeof pending.unref === 'function') pending.unref();
    },
    cancel() {
      if (pending) clearTimeout(pending);
      pending = null;
    },
  };
}

module.exports = { createThrottle };
