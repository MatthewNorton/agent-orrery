'use strict';

// Fakes for the main-process wiring tests: a window that records pushes, IPC events
// from trusted and untrusted frames, Electron's Notification, and tracker / replay
// sources that carry only the fields and methods the wiring touches.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { RENDERER_ENTRY_URL } = require('../../src/main/window');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeWindow() {
  const webContents = new EventEmitter();
  webContents.mainFrame = { url: RENDERER_ENTRY_URL };
  const win = new EventEmitter();
  win.sent = [];
  win.destroyed = false;
  win.webContents = webContents;
  win.isDestroyed = () => win.destroyed;
  webContents.send = (channel, ...args) => { win.sent.push({ channel, args }); };
  return win;
}

/** A fakeWindow that records restore, show and focus; isMinimized() says `minimized` until restore(). */
function focusableWindow() {
  const win = fakeWindow();
  Object.assign(win, { minimized: false, calls: [] });
  win.isMinimized = () => win.minimized;
  win.restore = () => { win.calls.push('restore'); win.minimized = false; };
  win.show = () => { win.calls.push('show'); };
  win.focus = () => { win.calls.push('focus'); };
  return win;
}

/**
 * Electron's Notification as src/main/attention-notifier.js uses it; each one made goes in `made`.
 * isSupported() says `supported`, show() throws while the returned `showThrows` is true, and close()
 * emits close.
 */
function fakeNotifications({ supported = true, showThrows = false } = {}) {
  const made = [];
  const fakes = { made, showThrows };
  class Notification extends EventEmitter {
    static isSupported() { return typeof supported === 'function' ? supported() : supported; }
    constructor(options) {
      super();
      Object.assign(this, { options, shown: false, closed: false });
      made.push(this);
    }
    show() {
      if (fakes.showThrows) throw new Error('no notification server');
      this.shown = true;
    }
    close() {
      this.closed = true;
      this.emit('close');
    }
  }
  return Object.assign(fakes, { Notification });
}

function sentOn(win, channel) {
  return win.sent.filter((entry) => entry.channel === channel).map((entry) => entry.args);
}

function trustedEvent(win) {
  return { sender: win.webContents, senderFrame: win.webContents.mainFrame };
}

// Same sender and URL, but not the main frame: an embedded frame must never pass.
function untrustedEvent(win) {
  return { sender: win.webContents, senderFrame: { url: RENDERER_ENTRY_URL } };
}

function fakeTracker({ projects = [], ships = [] } = {}) {
  const tracker = new EventEmitter();
  tracker.projects = new Map(projects.map((project) => [project.id, project]));
  tracker.ships = new Map(ships.map((ship) => [ship.id, ship]));
  tracker.remapped = [];
  tracker.forgotten = [];
  tracker.added = [];
  tracker.forgetProject = (id) => {
    tracker.forgotten.push(id);
    tracker.projects.delete(id);
  };
  tracker.forgetProjects = (ids) => ids.forEach(tracker.forgetProject);
  tracker.addProjectFolders = (folders) => {
    tracker.added.push(...folders);
    const added = folders.map((folder) => liveProject(`added:${path.basename(folder)}`, folder));
    for (const project of added) tracker.projects.set(project.id, project);
    return { added, skipped: [], joined: [] };
  };
  tracker.snapshot = () => ({
    projects: [...tracker.projects.values()], ships: [...tracker.ships.values()], feed: [], eventSequence: 3,
  });
  tracker.getSystem = (id) => ({ source: 'live', project: tracker.projects.get(id) || null, planets: [] });
  tracker.getPlanet = (id, name) => ({ source: 'live', id, name });
  // The ship's log a getSystem answer carries: which project it was asked for, and from where.
  tracker.trailView = (project, live) => ({ rev: 0, total: 0, sessions: [], asked: [project && project.id, live] });
  tracker.trailProjectId = (project, live) => (project && live && tracker.projects.has(project.id) ? project.id : null);
  tracker.hasUnconfirmedPath = () => false;
  // The log's recording level: each level set, in order.
  tracker.levels = [];
  tracker.trailLevel = (level) => {
    if (level !== undefined) tracker.levels.push(level);
    return tracker.levels.at(-1) ?? 1;
  };
  tracker.remapProjectPath = (id, projectPath) => {
    tracker.remapped.push({ id, path: projectPath });
    const project = { ...tracker.projects.get(id), path: projectPath, exists: true };
    tracker.projects.set(id, project);
    return project;
  };
  return tracker;
}

function fakeReplaySource(status = {}) {
  const source = new EventEmitter();
  source.calls = [];
  source.raw = {
    available: true, indexing: false, minTs: 1_000, maxTs: 9_000, cursorTs: null,
    playing: false, speed: 1, sourceCount: 2, truncated: false, ...status,
  };
  // Tests swap these for deferred promises to hold a command in flight.
  source.gates = { index: null, seek: null, advanceTo: null };
  const record = (name, ...args) => { source.calls.push([name, ...args]); };
  const gated = async (name, done) => {
    if (source.gates[name]) await source.gates[name];
    done();
  };
  source.status = () => ({ ...source.raw });
  source.index = (...args) => {
    record('index', ...args);
    return gated('index', () => { source.raw.available = true; });
  };
  source.seek = (ts) => {
    record('seek', ts);
    return gated('seek', () => { source.raw.cursorTs = ts; });
  };
  source.advanceTo = (ts, options) => {
    record('advanceTo', ts, options);
    return gated('advanceTo', () => { source.raw.cursorTs = ts; });
  };
  source.pause = () => { record('pause'); source.raw.playing = false; };
  source.play = () => { record('play'); source.raw.playing = true; };
  source.setSpeed = (speed) => { record('setSpeed', speed); source.raw.speed = speed; };
  source.snapshot = () => ({ projects: [], ships: [], feed: [], eventSequence: 11 });
  source.getSystem = (id) => ({ source: 'replay', project: { id }, planets: [] });
  source.getPlanet = (id, name) => ({ source: 'replay', id, name });
  source.stop = () => record('stop');
  return source;
}

function callNames(source) {
  return source.calls.map(([name]) => name);
}

// The ctx fields the replay and ipc factories read; tests attach the real factories.
function fakeCtx(overrides = {}) {
  const tracker = overrides.tracker || fakeTracker();
  return {
    flags: {},
    win: fakeWindow(),
    tracker,
    replaySource: fakeReplaySource(),
    activeSource: tracker,
    streamEpoch: 1,
    terminalLauncher: null,
    taskRuns: null,
    rootTaskCoordinator: null,
    projectVcsStatusController: null,
    harness: { openedProjects: [] },
    replay: { replayBoundaryOperations: 0 },
    ipc: {},
    ...overrides,
  };
}

// Removes a temp folder a test may have put links in. Every link goes first, by itself, and a
// folder that still holds one is left where it is: a recursive remove goes into what lstat calls
// a folder, and lstat calls some junctions folders (one to a volume), so a link left in place
// could take the remove out of the temp folder. A folder's listing marks every link as one.
function removeTree(dir) {
  let linksLeft = false;
  const unlinkIn = (folder) => {
    let entries = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) { unlinkIn(full); continue; }
      if (!entry.isSymbolicLink()) continue;
      try { fs.rmdirSync(full); } catch { try { fs.unlinkSync(full); } catch { linksLeft = true; } }
    }
  };
  unlinkIn(dir);
  if (!linksLeft) fs.rmSync(dir, { recursive: true, force: true });
}

/** A path as the disk names it: Windows CI temp dirs are 8.3 short names the app expands. */
const realPathOf = (p) => path.normalize(fs.realpathSync.native(p));

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => removeTree(dir));
  return realPathOf(dir);
}

// Electron's app and dialog for the IPC that opens dialogs: `next` answers each folder dialog (by
// default the user dismisses it), `confirm` each message box (by default the user confirms);
// `dialogs` lists what was opened.
function fakeDialogs(documents) {
  const electron = {
    dialogs: [], next: async () => ({ canceled: true, filePaths: [] }), confirm: async () => ({ response: 0 }),
  };
  electron.app = { getPath: (name) => (name === 'documents' ? documents : null) };
  electron.dialog = {
    async showOpenDialog(win, options) {
      electron.dialogs.push({ win, options });
      return electron.next();
    },
    async showMessageBox(win, options) {
      electron.dialogs.push({ win, options });
      return electron.confirm();
    },
  };
  return electron;
}

function liveProject(id, projectPath, extra = {}) {
  return { id, name: id, path: projectPath, exists: true, lastActivity: 0, ...extra };
}

function setPlatform(t, platform) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  t.after(() => Object.defineProperty(process, 'platform', original));
}

module.exports = {
  RENDERER_ENTRY_URL,
  deferred,
  fakeDialogs,
  fakeWindow,
  focusableWindow,
  fakeNotifications,
  sentOn,
  trustedEvent,
  untrustedEvent,
  fakeTracker,
  fakeReplaySource,
  callNames,
  fakeCtx,
  tempDir,
  realPathOf,
  liveProject,
  setPlatform,
};
