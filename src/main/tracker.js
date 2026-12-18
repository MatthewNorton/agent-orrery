// @ts-check
// Watches ~/.claude/projects transcript JSONL files and turns them into
// universe events: projects (solar systems), sessions (ships), tool calls
// (activity), file edits (planet growth). Zero-config: works with any
// terminal because Claude Code always writes transcripts there.
// The Tracker owns the timers and the public API; the work lives in src/main/live/.
'use strict';

const { snapshotHistogram } = require('./shared/build-histogram');

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { deriveGalaxy } = require('./universe/galaxy');
const { liveProject, liveShip } = require('./universe/public-shape');
const { HOT_WINDOW_MS, createLiveModel } = require('./live/model');
const { queue, flush, recentFeed } = require('./live/events');
const { classifyAttention, evaluateAttention } = require('./live/attention');
const { saveState } = require('./live/state-file');
const { getSystem, getPlanet } = require('./live/system-view');
const {
  refreshProjectExistence, preferredProjectPath, ensureProjectForPath,
  restoreRememberedProjects, unconfirmedPath, projectIdAtPath,
} = require('./live/projects');
const { canonicalProjectPath } = require('./provider-adapters');
const { remapProjectPath, addProjectFolders, forgetProjects } = require('./live/project-edits');
const { createBackup, importProjects } = require('./live/backup');
const { departIdleShips } = require('./live/ships');
const { pollProviderFile, applyProviderSignals } = require('./live/provider-records');
const { pollClaudeFile, parseLine } = require('./live/claude-records');
const { scanClaude, readCwd, helperFolders } = require('./live/claude-source');
const { scanCodex } = require('./live/codex-source');
const { scanSignals } = require('./live/signal-source');
const { pollOllama, stopOllama } = require('./live/ollama-source');
const { warnOnce } = require('./live/events');
const { createTrailLog } = require('./trail/log');
const { keyOf: trailKeyOf } = require('./trail/store');
const { SETTINGS_FILE: TRAIL_SETTINGS_FILE } = require('./trail/settings');

/**
 * @import { BuildHistogram, FeedEntry, PlanetData, Project, RootTaskItem, Ship, SystemData } from '../types/contract'
 * @import { LiveModel, LiveModelOptions } from '../types/live-model'
 * @import { TrailSession, TrailView } from '../types/trail'
 * @import { ParsedBackup } from './live/backup'
 */

const SCAN_INTERVAL_MS = 3000;   // discover new projects / session files
const POLL_INTERVAL_MS = 1000;   // tail active session files
const TICK_INTERVAL_MS = 5000;   // ship departure sweep
const SAVE_INTERVAL_MS = 60000;  // write universe-state.json
const TRAIL_SAVE_INTERVAL_MS = 30000;  // write the ship's log days that changed
const OLLAMA_POLL_MS = 5000;    // ask the local model server which models are loaded

class Tracker extends EventEmitter {
  /**
   * @param {string} statePath
   * @param {LiveModelOptions} [options]
   */
  constructor(statePath, options = {}) {
    super();
    this.statePath = statePath;
    /** Whether the window shows LIVE (app-context.js says): the log words its changes only then. */
    this.trailShown = options.trailShown || (() => true);
    // The ship's log is saved in day files beside the state file (trail/disk.js), and its level
    // beside them (trail/settings.js), only when asked: test runs and other Trackers keep both in memory.
    this.trail = createTrailLog({
      dir: options.trail ? path.join(path.dirname(statePath), 'trail') : null,
      settingsFile: options.trail ? path.join(path.dirname(statePath), TRAIL_SETTINGS_FILE) : null,
      // A ship that came and went inside one batch is read from the records that left in it.
      shipRecord: (shipId) => this.model.ships.get(shipId) ?? this.model.departed.get(shipId),
      projectPath: (projectId) => this.model.projects.get(projectId)?.path,
      forgotten: () => this.model.forgotten,
      notice: (text) => warnOnce(this.model, text, 'trail'),
    });
    /** @type {LiveModel} */
    this.model = createLiveModel(statePath, options, (batch) => {
      this.trail.observe(batch);
      // The catch-up mark is the log's alone: the page never sees it.
      for (const event of batch) if (event.type === 'ship-updated') delete event.catchup;
      this.emit('events', batch);
      // The log's sessions the batch changed follow it, worded, so an open SHIP'S LOG keeps up
      // without asking for the whole log again: apart from the model's batch and its sequence,
      // which the other listeners read (the chrome orders them by the log's revision). Only while
      // the window shows LIVE.
      this.sendTrail();
    });
    // Other main-process modules read these: the model's own Maps, never replaced.
    this.projects = this.model.projects;
    this.ships = this.model.ships;
    this.files = this.model.files;
    this.persisted = this.model.persisted;
    this.timers = [];
    restoreRememberedProjects(this.model);
  }

  /** The sessions the log changed since the last call, worded, as one `trail` batch. */
  sendTrail() {
    const updates = this.trail.updates(this.trailShown(), () => this.trailRunning());
    if (updates.length) this.emit('trail', updates);
  }

  // ---------- lifecycle ----------

  start() {
    // The ship's log is read before the first scan, so the sessions it finds add to their trails.
    this.trail.load();
    this.scan(true);
    this.timers.push(setInterval(() => this.scan(false), SCAN_INTERVAL_MS));
    this.timers.push(setInterval(() => this.pollFiles(), POLL_INTERVAL_MS));
    this.timers.push(setInterval(() => this.sweepShips(), TICK_INTERVAL_MS));
    this.timers.push(setInterval(() => this.saveState(), SAVE_INTERVAL_MS));
    // What the log's limits cut on a save goes to an open SHIP'S LOG then, not with the next batch.
    this.timers.push(setInterval(() => { this.trail.save(); this.sendTrail(); }, TRAIL_SAVE_INTERVAL_MS));
    if (this.model.ollama) {
      this.pollOllama();
      this.timers.push(setInterval(() => this.pollOllama(), OLLAMA_POLL_MS));
    }
  }

  stop() {
    this.timers.forEach(clearInterval);
    stopOllama(this.model);
    this.saveState();
    this.trail.stop();
  }

  saveState(throwOnError = false) {
    return saveState(this.model, throwOnError);
  }

  // ---------- ticks ----------

  scan(isStartup) {
    scanClaude(this.model, isStartup);
    scanCodex(this.model, isStartup);
    scanSignals(this.model, isStartup);
    refreshProjectExistence(this.model);
    flush(this.model);
  }

  pollFiles() {
    const now = Date.now();
    const helperInPlace = helperFolders(this.model);
    for (const [fp, tail] of this.files) {
      // Security: a helper's transcript is read only while its folder is where its name says
      // (helperFolders), and below only while lstat finds a plain file there, not a symbolic link; a
      // swap between these checks and the read is read through for that poll. A helper's tail is
      // kept while its folder is elsewhere or cannot be resolved or lstat'ed just then, and while it
      // is cold, so it reads on from where it stopped once a scan finds it in place again (a scan
      // drops it once its session's transcript is gone). Once dropped, here (folder or file gone, or
      // not a plain file) or by a scan, a transcript there again, the same one moved back included,
      // is taken for a helper not seen before (claude-source.js tailHelpers): read from its start,
      // its edits counting again, as for a session's own transcript; or from its end where the
      // startup look could not note the session's helpers.
      const place = tail.helperOf ? helperInPlace(path.dirname(fp)) : 'here';
      if (place !== 'here') {
        this.files.delete(fp);
        // Security: a folder that is not there (ENOENT, ENOTDIR on the way) takes its helpers'
        // tails with it; one that resolves elsewhere or could not be resolved just now keeps them here.
        if (place === 'gone') this.model.claudeTails.delete(fp);
        continue;
      }
      let st;
      try {
        st = tail.helperOf ? fs.lstatSync(fp) : fs.statSync(fp);
      } catch (error) {
        this.files.delete(fp);
        // Security: a tail goes when its file is gone (ENOENT, ENOTDIR; a helper's from a folder
        // found in place just above); a transcript there again, the same one moved back included, is
        // taken for one not seen before. Any other error (EBUSY, say) keeps it, so the next scan reads
        // on from where it stopped.
        const gone = error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
        if (gone) this.model.claudeTails.delete(fp);
        continue;
      }
      if (tail.helperOf && !st.isFile()) {
        // Security: what is at the path is no longer the transcript, so its tail goes too.
        this.files.delete(fp);
        this.model.claudeTails.delete(fp);
        continue;
      }
      if (now - st.mtimeMs > HOT_WINDOW_MS) {
        this.files.delete(fp);
        continue;
      }
      if (tail.provider && tail.provider !== 'claude') pollProviderFile(this.model, fp, tail, st);
      else pollClaudeFile(this.model, fp, tail, st);
    }
    evaluateAttention(this.model, now);
    flush(this.model);
  }

  sweepShips() {
    const now = Date.now();
    evaluateAttention(this.model, now);
    departIdleShips(this.model, now);
    flush(this.model);
  }

  // ---------- views ----------

  /** @returns {{ projects: Project[], ships: Ship[], feed: FeedEntry[], eventSequence: number, buildHistogram: BuildHistogram, warnings: string[] }} */
  snapshot() {
    return {
      projects: [...this.projects.values()].map(liveProject),
      ships: [...this.ships.values()].map(liveShip),
      feed: recentFeed(this.model),
      eventSequence: this.model.eventSequence,
      buildHistogram: snapshotHistogram(this.model.buildHistogram, Date.now()),
      warnings: [...this.model.providerWarnings],
    };
  }

  /**
   * @param {string} projectId
   * @returns {SystemData | null}
   */
  getSystem(projectId) {
    return getSystem(this.model, projectId);
  }

  /**
   * @param {string} projectId
   * @param {string} planetName
   * @returns {Promise<PlanetData | null>}
   */
  getPlanet(projectId, planetName) {
    return getPlanet(this.model, projectId, planetName).then((planet) => {
      if (planet && !planet.procedural) {
        // Trail observes a batch when it is published. Pending edits will arrive in the window later.
        const through = this.model.eventSequence - this.model.pending.length;
        const settlement = this.trail.settlement(projectId, planet.key, through);
        if (settlement) planet.settlement = settlement;
      }
      return planet;
    });
  }

  // ---------- the ship's log ----------

  /**
   * The id under which this Tracker's log keeps a project the window shows: LIVE, its own id;
   * from history, the live project at its path, since history numbers projects apart
   * (src/types/trail.d.ts). Null for none.
   * @param {{ id: string, path: string | null } | null} project
   * @param {boolean} live
   * @returns {string | null}
   */
  trailProjectId(project, live) {
    if (!project) return null;
    if (live) return this.projects.has(project.id) ? project.id : null;
    return projectIdAtPath(this.model, canonicalProjectPath(project.path));
  }

  /**
   * Whether a ship in view flies a session of the log now, in the session's project.
   * @returns {(session: TrailSession) => boolean}
   */
  trailRunning() {
    const flying = new Set();
    for (const ship of this.ships.values()) if (ship.session) flying.add(trailKeyOf(ship));
    return (session) => flying.has(trailKeyOf(session));
  }

  /**
   * The project's log in words (trail/words.js), as a getSystem answer carries it.
   * @param {{ id: string, path: string | null } | null} project
   * @param {boolean} live
   * @returns {TrailView | null}
   */
  trailView(project, live) {
    return this.trail.view(this.trailProjectId(project, live), this.trailRunning());
  }

  /**
   * The log's recording level (trail/settings.js); given one, it is saved and applied first, and
   * what that changed in the log goes to the window. Throws when the save fails, after sending
   * what a move to level 1 changed all the same. Null: the saved level is not known yet.
   * @param {1 | 2} [level]
   * @returns {1 | 2 | null}
   */
  trailLevel(level) {
    if (level !== undefined) {
      try {
        this.trail.setLevel(level);
      } finally {
        this.sendTrail();
      }
    }
    return this.trail.level();
  }

  // ---------- projects ----------

  remapProjectPath(projectId, nextPath) {
    return remapProjectPath(this.model, projectId, nextPath);
  }

  /** Whether the project's folder is one a backup gave it that nothing has confirmed (live/projects.js). */
  hasUnconfirmedPath(projectId) {
    const project = this.projects.get(projectId);
    return Boolean(project && unconfirmedPath(this.model, project));
  }

  /** @param {string[]} folders the owner chose, added in one save; each arrives as a project-added event */
  addProjectFolders(folders) {
    return addProjectFolders(this.model, folders);
  }

  // Events queued so far go out first, in the stream the forget then ends.
  forgetProject(projectId) {
    this.forgetProjects([projectId]);
  }

  /** @param {string[]} projectIds forgotten in one save, or none of them */
  forgetProjects(projectIds) {
    flush(this.model);
    this.trail.forgetProjects(forgetProjects(this.model, projectIds));
  }

  /**
   * The viewer clicked the notification raised for this agent (attention-notifier.js). It goes out
   * now, with whatever was queued before it, not at the next poll.
   * @param {string} shipId @param {string} name
   */
  answerAttention(shipId, name) {
    queue(this.model, { type: 'attention-answer', shipId, name });
    flush(this.model);
  }

  /** @param {RootTaskItem[]} ideas */
  createBackup(ideas) {
    return createBackup(this.model, ideas);
  }

  /** @param {ParsedBackup} backup */
  importBackup(backup) {
    const counts = importProjects(this.model, backup);
    this.saveState();
    flush(this.model);
    return counts;
  }

  ensureProjectForPath(projectPath, fallbackId, activity, totalBytes = 0) {
    return ensureProjectForPath(this.model, projectPath, fallbackId, activity, totalBytes);
  }

  preferredProjectPath(projectId, discoveredPath) {
    return preferredProjectPath(this.model, projectId, discoveredPath);
  }

  // ---------- single steps (path-safety tests, galaxy gate) ----------

  scanSignals(isStartup) {
    scanSignals(this.model, isStartup);
  }

  /** One poll of the local model server (live/ollama-source.js); start() runs it every 5 s. */
  pollOllama() {
    return pollOllama(this.model);
  }

  readCwd(file) {
    return readCwd(file);
  }

  applyProviderSignals(signals, tail) {
    applyProviderSignals(this.model, signals, tail);
  }

  parseLine(line, tail) {
    parseLine(this.model, line, tail);
  }

  flush() {
    flush(this.model);
  }
}

module.exports = { Tracker, classifyAttention, deriveGalaxy };
