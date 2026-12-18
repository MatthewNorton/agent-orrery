// @ts-check
'use strict';

// The ship's log as the Tracker holds it: the store, the recorder that feeds it, how much it
// records (trail/settings.js) and, when the Tracker gives it a folder, the day files it is saved
// in; and the log in words for the chrome
// (trail/words.js). The log must never break the Tracker: each hook, and each event of a batch,
// catches its own failure and logs it once per message. A session is worded for the panel only
// when it changed: the worded session is kept, stamped with what its words depend on.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isCanonicalPath, isInsidePath, pathFlavor } = require('../path-safety');
const { createTrailStore, keyOf } = require('./store');
const { createTrailRecorder } = require('./recorder');
const { createTrailDisk } = require('./disk');
const { createTrailSettings } = require('./settings');
// The module, not its functions: a test counts the sessions worded.
const words = require('./words');
const { readToday } = require('./reread');
const { wholeCount } = require('../shared/values');

/**
 * @import { TrailEvent, TrailLevel } from '../../types/contract'
 * @import { ForgottenProject, LiveEvent, LiveShip } from '../../types/live-model'
 * @import { TrailSession, TrailSessionView, TrailView } from '../../types/trail'
 * @import { Running, WordOptions } from './words'
 */

// The panel's worded sessions kept: more than the panel shows of many projects, few enough to stay small.
const WORDED = 1000;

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

const SETTINGS_OUT_OF_REACH = 'The ship\'s log could not read its settings file. It records signals only, and its saved days wait ' +
  'unread and unwritten, until the file can be read, a level is chosen in Settings or a project is forgotten.';

/**
 * @param {{ dir: string | null, settingsFile?: string | null, shipRecord: (shipId: string) => LiveShip | undefined,
 *   projectPath: (projectId: string) => string | null | undefined, forgotten: () => Record<string, ForgottenProject>,
 *   notice?: (text: string) => void, now?: () => number, fsImpl?: typeof import('node:fs'),
 *   realPath?: (at: string) => string }} options
 *   `dir` null keeps the log in memory only, and `settingsFile` null its level (trail/settings.js); `notice`
 *   tells the viewer what it should see;
 *   `realPath`: how the home folder's real path is resolved (tests stub it).
 */
function createTrailLog({
  dir, settingsFile = null, shipRecord, projectPath, forgotten, notice, now = Date.now, fsImpl, realPath = (at) => fs.realpathSync.native(at),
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
  const settings = createTrailSettings({ file: settingsFile, fsImpl });
  // The log's revision counts its changes, so the chrome can tell a newer worded session from an
  // older one. The store says which session each change was in (a crumb added, merged or cut, a
  // session dropped): those go out as the next batch's updates.
  let revision = 0;
  /** @type {Set<string>} the sessions whose last wording for a batch's updates threw, by store key */
  const failed = new Set();
  /** @type {Map<string, TrailSession>} the sessions changed since `updates` last took them, by store key */
  const touched = new Map();
  /** @type {Map<string, number>} the revision of each session's last change, by store key */
  const changedAt = new Map();
  /** @type {Map<string, { stamp: string, view: TrailSessionView }>} the panel's worded sessions, oldest use first */
  const worded = new Map();
  /** A session changed at `ts`. @param {number} ts @param {TrailSession} session */
  const changed = (ts, session) => {
    revision++;
    const key = keyOf(session);
    touched.set(key, session);
    if (session.crumbs.length) changedAt.set(key, revision);
    else { changedAt.delete(key); worded.delete(key); }
    if (disk) disk.touch(ts);
  };
  const store = createTrailStore({ now, keepsTitles: () => settings.level() === 2, onChange: changed });

  /** The path of a project the log words, which reads its crumbs (trail/reread.js); null for none. @param {string | null} projectId */
  const rootOf = (projectId) => (projectId === null ? null : projectPath(projectId) ?? null);

  /**
   * A session as the panel words it, from the kept wording while nothing it depends on changed:
   * its crumbs (a day file read back adds crumbs without a change), its title, its ship in view, its
   * parent's name, its project's path.
   * @param {TrailSession} session @param {WordOptions} options
   */
  const wordFor = (session, options) => {
    const key = keyOf(session);
    const stamp = JSON.stringify([changedAt.get(key) ?? 0, session.crumbs.length, session.title, options.running, options.parent,
      options.root ?? null]);
    const kept = worded.get(key);
    worded.delete(key);
    const view = kept && kept.stamp === stamp ? kept.view : words.sessionView(session, options);
    worded.set(key, { stamp, view });
    const oldest = worded.keys().next();
    if (worded.size > WORDED && !oldest.done) worded.delete(oldest.value);
    return view;
  };

  // Security: the home-folder rule (src/types/trail.d.ts). With no home folder in canonical form,
  // no project keeps a file; a project at or above the home folder as spelled, or as its real path
  // (one reached through a link), keeps none, and neither does one whose folder is not in canonical
  // form. `atHome` is null where the rule cannot tell: no file is kept then, and the export does
  // not name the project.
  const home = canonicalHome(os.homedir());
  const homes = home ? [home, realHomeOf(home, realPath)].filter((each) => each !== null) : [];
  const atHome = (/** @type {unknown} */ folder) =>
    (home && isCanonicalPath(folder) ? homes.some((each) => isInsidePath(folder, each)) : null);
  /** @type {Map<string, { folder: string | null | undefined, keepsNone: boolean }>} by project id, for the folder it was asked for */
  const answers = new Map();
  const keepsNoFiles = (/** @type {string} */ projectId) => {
    const folder = projectPath(projectId);
    const known = answers.get(projectId);
    if (known && known.folder === folder) return known.keepsNone;
    const keepsNone = atHome(folder) !== false;
    answers.set(projectId, { folder, keepsNone });
    return keepsNone;
  };
  const recorder = createTrailRecorder(store, shipRecord, keepsNoFiles);
  let stopped = false;
  let misses = 0;
  let waits = true;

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

  /**
   * Whether the saved level is known. A settings file that could not be read (trail/settings.js)
   * is read again here, and the day files wait for it: read at level 1 they would lose, for good,
   * every title a level 2 out of reach had saved. A wait that outlasts one save is told to the viewer.
   * @param {boolean} [quiet] a miss is neither counted nor told
   */
  function levelKnown(quiet = false) {
    const code = settings.pending();
    if (code === null || !waits) return true;
    if (!settings.retry()) {
      if (quiet) return false;
      warn(`the log's settings could not be read (${code}); the log is not read or saved until they can`);
      if (++misses === 2) (notice || warn)(SETTINGS_OUT_OF_REACH);
      return false;
    }
    if (settings.level() === 2) guarded(recorder.retitle)();
    return true;
  }

  /** Every title the log holds goes, and the days that named one are written at once. */
  function untitle() {
    for (const session of store.clearTitles()) worded.delete(keyOf(session));
    if (disk && !stopped) guarded(() => disk.save(store, now()))();
  }

  return {
    /** The store the tests read. */
    store,
    /** Reads the day files; the Tracker's start calls it once, before its first scan. */
    load: guarded(() => { if (disk && levelKnown()) disk.load(store, now()); }),
    observe: guarded((/** @type {LiveEvent[]} */ batch) => recorder.observe(batch, warn)),
    /** Applies the log's limits and writes the days that changed; the Tracker's save tick. None once it stopped. */
    save: guarded(() => {
      if (stopped) return;
      if (disk && levelKnown()) disk.save(store, now());
      else store.retain();
    }),
    /**
     * Drops the project's crumbs and writes its days at once; once stopped, from memory only.
     * Security: a forget never waits: with the level still not known, the days are read at
     * level 1 for it, and the log goes on at level 1 from there.
     */
    forgetProject: guarded((/** @type {string} */ projectId) => {
      if (!levelKnown(true)) waits = false;
      if (disk && !stopped) disk.forgetProject(store, projectId, now());
      else store.forgetProject(projectId);
    }),
    /** The recording level: 1, signals only; 2, also a session's title; null while the saved one is not known and the log waits for it. */
    level: () => (settings.pending() !== null && waits ? null : settings.level()),
    /**
     * Saves the recording level, then applies it: at 2 the sessions in view are titled; at 1 every
     * title the log holds goes from memory, and from the day files at once. Either way each
     * session it changed goes out with the next updates. A save that fails throws: a move to 2
     * has then changed nothing, and a move to 1 holds all the same, until the app closes.
     * @param {TrailLevel} level
     */
    setLevel(level) {
      if (level === 2) {
        settings.set(2);
        return guarded(recorder.retitle)();
      }
      try {
        settings.set(1);
      } finally {
        untitle();
      }
    },
    /** The last save, which ends this run's span; a second stop does nothing. */
    stop: guarded(() => {
      if (stopped) return;
      stopped = true;
      if (disk && levelKnown()) disk.save(store, now(), true);
    }),
    /**
     * A project's log in words (trail/words.js), or null when it cannot be worded: the panel's, from
     * the kept wordings, or with `caps` (words.js EXPORT) every session worded afresh.
     * @param {string | null} projectId the live Tracker's; null for none
     * @param {Running} running
     * @param {{ sessions: number, rows: number, files: number, planets: number }} [caps]
     * @returns {TrailView | null}
     */
    view(projectId, running, caps) {
      try {
        return words.projectLog(store.list(), projectId, {
          running, rev: revision, root: rootOf(projectId), ...caps, word: caps ? words.sessionView : wordFor,
        });
      } catch (error) {
        warn(error);
        return null;
      }
    },
    /**
     * The surface only sees counts and relative file names from accepted build crumbs.
     * @param {string} projectId @param {string} key @param {number} through
     */
    settlement(projectId, key, through) {
      try {
        // Security: check again for projects that have moved to a protected folder.
        if (keepsNoFiles(projectId)) return undefined;
        const limit = 84, counts = new Map(), root = rootOf(projectId);
        let overflow = false;
        for (const session of store.list()) {
          if (session.project !== projectId) continue;
          for (const edit of readToday(session, root).crumbs) {
            if (edit.kind !== 'build' || edit.key !== key || !edit.file) continue;
            const n = counts.get(edit.file) || 0;
            if (!n && counts.size === limit) { overflow = true; continue; }
            counts.set(edit.file, wholeCount(n + edit.count));
          }
        }
        return { plots: [...counts], limit, overflow, through };
      } catch (error) {
        warn(error);
        return undefined;
      }
    },
    /** Whether the project's log holds a session; null when the log cannot be read. @param {string} projectId */
    holds(projectId) {
      try {
        return store.list().some((session) => session.project === projectId && session.crumbs.length > 0);
      } catch (error) {
        warn(error);
        return null;
      }
    },
    /**
     * Security: whether a folder is at or above the home folder (the home-folder rule); null when
     * that cannot be told (no home folder in canonical form, or a folder that is not).
     * @param {unknown} folder
     */
    atHome,
    /**
     * A `trail` event for each session changed since the last call: worded, or, for one the log no
     * longer holds, its id with no session. While LIVE is not shown, nothing is worded and the
     * changes are let go: coming back to LIVE fetches the system again. A session whose wording
     * throws is kept for the next call, once, and stops no other session's event.
     * @param {boolean} shown whether the window shows LIVE
     * @param {() => Running} running built only when a session changed
     * @returns {TrailEvent[]}
     */
    updates(shown, running) {
      if (!touched.size) return [];
      const changed = [...touched.values()];
      touched.clear();
      if (!shown) {
        failed.clear();
        return [];
      }
      // A wording that throws costs its own sessions alone; each gets one more try.
      const again = (/** @type {TrailSession[]} */ sessions, /** @type {unknown} */ error) => {
        warn(error);
        for (const session of sessions) {
          const key = keyOf(session);
          if (failed.delete(key)) continue;
          failed.add(key);
          touched.set(key, session);
        }
      };
      /** @type {TrailSession[]} */
      let all;
      /** @type {Running} */
      let isRunning;
      try {
        all = store.list();
        isRunning = running();
      } catch (error) {
        again(changed, error);
        return [];
      }
      /** @type {Map<string, TrailSession[]>} */
      const byProject = new Map();
      for (const session of changed) {
        const group = byProject.get(session.project);
        if (group) group.push(session);
        else byProject.set(session.project, [session]);
      }
      /** @type {TrailEvent[]} */
      const events = [];
      for (const [project, sessions] of byProject) {
        /** @type {ReturnType<typeof words.projectSessions>} */
        let listed;
        try {
          listed = words.projectSessions(all, project);
        } catch (error) {
          again(sessions, error);
          continue;
        }
        const { mine, parentOf } = listed;
        const reaches = new Map(mine.map(({ session, to }) => [session, to]));
        /** @param {TrailSession} session @param {number} to */
        const word = (session, to) => wordFor(session, {
          running: isRunning(session), parent: parentOf(session), ...words.PANEL, to, root: rootOf(project),
        });
        /** @param {TrailSession} session @param {TrailSessionView | null} view */
        const send = (session, view) => events.push({
          type: 'trail', project, rev: revision, total: mine.length, id: words.panelId(session), session: view,
        });
        for (const session of sessions) {
          try {
            const to = reaches.get(session);
            send(session, to === undefined ? null : word(session, to));
            failed.delete(keyOf(session));
          } catch (error) {
            again([session], error);
          }
        }
        // A drone is worded with its parent's ship name: one the panel was given, whose parent
        // changed, goes out again when that changed its words.
        for (const { session: drone, to } of mine) {
          const kept = drone.parent === null || sessions.includes(drone) ? undefined : worded.get(keyOf(drone));
          if (!kept || !sessions.some((each) => each.provider === drone.provider && each.session === drone.parent)) continue;
          try {
            const view = word(drone, to);
            if (view !== kept.view) send(drone, view);
          } catch (error) {
            again([drone], error);
          }
        }
      }
      return events;
    },
  };
}

/** @typedef {ReturnType<typeof createTrailLog>} TrailLog */

module.exports = { createTrailLog };
