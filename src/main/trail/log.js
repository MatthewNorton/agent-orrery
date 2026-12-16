// @ts-check
'use strict';

// The ship's log as the Tracker holds it: the store, the recorder that feeds it and, when the
// Tracker gives it a folder, the day files it is saved in; and the log in words for the chrome
// (trail/words.js). The log must never break the Tracker: each hook, and each event of a batch,
// catches its own failure and logs it once per message.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isCanonicalPath, isInsidePath, pathFlavor } = require('../path-safety');
const { createTrailStore } = require('./store');
const { createTrailRecorder } = require('./recorder');
const { createTrailDisk } = require('./disk');
const { projectLog, sessionUpdate } = require('./words');

/**
 * @import { TrailEvent } from '../../types/contract'
 * @import { ForgottenProject, LiveEvent, LiveShip } from '../../types/live-model'
 * @import { TrailSession, TrailView } from '../../types/trail'
 * @import { TrailStore } from './store'
 * @import { Running } from './words'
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
 * @param {{ dir: string | null, shipRecord: (shipId: string) => LiveShip | undefined,
 *   projectPath: (projectId: string) => string | null | undefined, forgotten: () => Record<string, ForgottenProject>,
 *   notice?: (text: string) => void, now?: () => number, fsImpl?: typeof import('node:fs'),
 *   realPath?: (at: string) => string }} options
 *   `dir` null keeps the log in memory only; `notice` tells the viewer what it should see;
 *   `realPath`: how the home folder's real path is resolved (tests stub it).
 */
function createTrailLog({
  dir, shipRecord, projectPath, forgotten, notice, now = Date.now, fsImpl, realPath = (at) => fs.realpathSync.native(at),
}) {
  const warned = new Set();
  /** @param {unknown} error */
  const warn = (error) => {
    const message = String((error instanceof Error && error.message) || error);
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(`[trail] ${message}`);
  };
  const disk = dir === null ? null : createTrailDisk(dir, { forgotten, log: warn, notice, fsImpl });
  // The log's revision counts its changes, so the chrome can tell a newer worded session from an
  // older one; `changed` says whether the store call under way changed anything.
  let revision = 0;
  let changed = false;
  const store = createTrailStore({ now, onChange: (ts) => {
    revision++;
    changed = true;
    if (disk) disk.touch(ts);
  } });
  /** @type {Set<TrailSession>} the sessions the recorder changed since `updates` last took them */
  const touched = new Set();
  // The store as the recorder sees it: a call that changes a session marks it for the batch's
  // updates. Each call finds the store's method when it runs, so a test can still stub one.
  const marked = /** @type {TrailStore} */ (Object.create(store));
  for (const name of /** @type {const} */ (['describe', 'enter', 'build', 'work', 'drone', 'openWait', 'closeWait', 'end'])) {
    /** @param {TrailSession} target @param {unknown[]} args */
    const change = (target, ...args) => {
      changed = false;
      /** @type {(target: TrailSession, ...args: unknown[]) => void} */ (store[name])(target, ...args);
      if (changed) touched.add(target);
    };
    Object.defineProperty(marked, name, { value: change });
  }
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
  const recorder = createTrailRecorder(marked, shipRecord, keepsNoFiles);
  let stopped = false;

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
    /** Reads the day files; the Tracker's start calls it once, before its first scan. */
    load: guarded(() => { if (disk) disk.load(store, now()); }),
    observe: guarded((/** @type {LiveEvent[]} */ batch) => recorder.observe(batch, warn)),
    /** Applies the log's limits and writes the days that changed; the Tracker's save tick. None once it stopped. */
    save: guarded(() => {
      if (stopped) return;
      if (disk) disk.save(store, now());
      else store.retain();
    }),
    /** Drops the project's crumbs and writes its days at once; once stopped, from memory only. */
    forgetProject: guarded((/** @type {string} */ projectId) => {
      if (disk && !stopped) disk.forgetProject(store, projectId, now());
      else store.forgetProject(projectId);
    }),
    /** The last save, which ends this run's span; a second stop does nothing. */
    stop: guarded(() => {
      if (stopped) return;
      stopped = true;
      if (disk) disk.save(store, now(), true);
    }),
    /**
     * A project's log in words (trail/words.js), or null when it cannot be worded.
     * @param {string | null} projectId the live Tracker's; null for none
     * @param {Running} running
     * @param {{ sessions: number, rows: number, files: number }} [caps] the panel's (words.js PANEL) unless given
     * @returns {TrailView | null}
     */
    view(projectId, running, caps) {
      try {
        return projectLog(store.list(), projectId, { running, rev: revision, ...caps });
      } catch (error) {
        warn(error);
        return null;
      }
    },
    /**
     * A `trail` event for each session the recorder changed since the last call, worded.
     * @param {Running} running
     * @returns {TrailEvent[]}
     */
    updates(running) {
      const sessions = [...touched].filter((session) => session.crumbs.length > 0);
      touched.clear();
      if (!sessions.length) return [];
      try {
        const all = store.list();
        return sessions.map((session) => sessionUpdate(all, session, running, revision));
      } catch (error) {
        warn(error);
        return [];
      }
    },
  };
}

/** @typedef {ReturnType<typeof createTrailLog>} TrailLog */

module.exports = { createTrailLog };
