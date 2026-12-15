// @ts-check
'use strict';

// The ship's log as the Tracker holds it: the store and the recorder that feeds it. The log must
// never break the Tracker: each hook, and each event of a batch, catches its own failure and logs
// it once per message.

const fs = require('node:fs');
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
 * The home folder's real path in canonical form, or null when it cannot be resolved.
 * @param {string} home
 * @param {(at: string) => string} realPath
 */
function realHomeOf(home, realPath) {
  try {
    return canonicalHome(realPath(home));
  } catch {
    return null;
  }
}

/**
 * @param {{ shipRecord: (shipId: string) => LiveShip | undefined,
 *   projectPath: (projectId: string) => string | null | undefined, now?: () => number,
 *   realPath?: (at: string) => string }} options
 *   `realPath`: how the home folder's real path is resolved (tests stub it).
 */
function createTrailLog({ shipRecord, projectPath, now = Date.now, realPath = (at) => fs.realpathSync.native(at) }) {
  const warned = new Set();
  const store = createTrailStore({ now });
  // Security: the home-folder rule (src/types/trail.d.ts). With no home folder in canonical form,
  // no project keeps a file; a project at or above the home folder as spelled, or as its real path
  // (one reached through a link), keeps none.
  const home = canonicalHome(os.homedir());
  const homes = home ? [home, realHomeOf(home, realPath)].filter((each) => each !== null) : [];
  /** @type {Map<string, { folder: string | null | undefined, keepsNone: boolean }>} by project id, for the folder it was asked for */
  const answers = new Map();
  const keepsNoFiles = (/** @type {string} */ projectId) => {
    const folder = projectPath(projectId);
    const known = answers.get(projectId);
    if (known && known.folder === folder) return known.keepsNone;
    const keepsNone = !home || !isCanonicalPath(folder) || homes.some((each) => isInsidePath(folder, each));
    answers.set(projectId, { folder, keepsNone });
    return keepsNone;
  };
  const recorder = createTrailRecorder(store, shipRecord, keepsNoFiles);

  /** @param {unknown} error */
  const warn = (error) => {
    const message = String((error instanceof Error && error.message) || error);
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(`[trail] ${message}`);
  };

  /**
   * @template {any[]} A
   * @param {(...args: A) => void} hook
   * @returns {(...args: A) => void}
   */
  const guarded = (hook) => (...args) => {
    try {
      hook(...args);
    } catch (error) {
      warn(error);
    }
  };

  return {
    /** The store the tests read. */
    store,
    observe: guarded((/** @type {LiveEvent[]} */ batch) => recorder.observe(batch, warn)),
    /** Applies the log's limits; the Tracker calls it every 30 seconds. */
    save: guarded(() => store.retain()),
    forgetProject: guarded((/** @type {string} */ projectId) => store.forgetProject(projectId)),
  };
}

/** @typedef {ReturnType<typeof createTrailLog>} TrailLog */

module.exports = { createTrailLog };
