// @ts-check
'use strict';

// One file dialog at a time for a handler factory (ipc/backup.js, ipc/trail.js): a request while
// one is out gets the handler's own busy answer. Each factory makes its own.

function createDialogFlight() {
  let out = false;

  /**
   * Runs `task` unless one is out, then answers `busy()`.
   * @template T, B
   * @param {() => Promise<T>} task @param {() => B} busy
   * @returns {Promise<T | B>}
   */
  async function oneAtATime(task, busy) {
    if (out) return busy();
    out = true;
    try {
      return await task();
    } finally {
      out = false;
    }
  }

  return oneAtATime;
}

module.exports = { createDialogFlight };
