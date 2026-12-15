// @ts-check
'use strict';

// The ship's log as the Tracker holds it: the store and the recorder that feeds it. The log must
// never break the Tracker: each hook catches its own failure and logs it once per message.

const os = require('node:os');
const path = require('node:path');
const { isCanonicalPath, isInsidePath, pathFlavor } = require('../path-safety');
const { createTrailStore } = require('./store');
const { createTrailRecorder } = require('./recorder');

/**
 * @import { LiveEvent, LiveShip } from '../../types/live-model'
 */

/**
 * The home folder in canonical form: normalized in its own path syntax, no trailing separator but
 * a root's; null when it has none.
 * @param {string} home
 * @returns {string | null}
 */
function canonicalHome(home) {
  const flavor = pathFlavor(home);
  if (!flavor) return null;
  const folder = path[flavor].normalize(home);
  const trimmed = folder.length > path[flavor].parse(folder).root.length ? folder.replace(/[\\/]+$/, '') : folder;
  return isCanonicalPath(trimmed) ? trimmed : null;
}

/**
 * @param {{ shipRecord: (shipId: string) => LiveShip | undefined,
 *   projectPath: (projectId: string) => string | null | undefined, now?: () => number }} options
 */
function createTrailLog({ shipRecord, projectPath, now = Date.now }) {
  const warned = new Set();
  const store = createTrailStore({ now });
  // Security: the home-folder rule (src/types/trail.d.ts). With no home folder in canonical form,
  // no project keeps a file.
  const home = canonicalHome(os.homedir());
  /** @type {Map<string, { folder: string | null | undefined, keepsNone: boolean }>} by project id, for the folder it was asked for */
  const answers = new Map();
  const keepsNoFiles = (/** @type {string} */ projectId) => {
    const folder = projectPath(projectId);
    const known = answers.get(projectId);
    if (known && known.folder === folder) return known.keepsNone;
    const keepsNone = !home || !isCanonicalPath(folder) || isInsidePath(folder, home);
    answers.set(projectId, { folder, keepsNone });
    return keepsNone;
  };
  const recorder = createTrailRecorder(store, shipRecord, keepsNoFiles);

  /**
   * @template {any[]} A
   * @param {(...args: A) => void} hook
   * @returns {(...args: A) => void}
   */
  const guarded = (hook) => (...args) => {
    try {
      hook(...args);
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (warned.has(message)) return;
      warned.add(message);
      console.warn(`[trail] ${message}`);
    }
  };

  return {
    /** The store the tests read. */
    store,
    observe: guarded((/** @type {LiveEvent[]} */ batch) => recorder.observe(batch)),
    /** Applies the log's limits; the Tracker calls it on its save tick. */
    save: guarded(() => store.retain()),
    forgetProject: guarded((/** @type {string} */ projectId) => store.forgetProject(projectId)),
  };
}

/** @typedef {ReturnType<typeof createTrailLog>} TrailLog */

module.exports = { createTrailLog };
