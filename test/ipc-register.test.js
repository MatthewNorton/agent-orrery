'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerIpc } = require('../src/main/ipc/register');
const { createReplayControl } = require('../src/main/replay-control');
const { createTerminalIpc } = require('../src/main/ipc/terminal');
const { createTasksIpc } = require('../src/main/ipc/tasks');
const { createRootTasksIpc } = require('../src/main/ipc/root-tasks');
const { createProjectPathsIpc } = require('../src/main/ipc/project-paths');
const { createBackupIpc } = require('../src/main/ipc/backup');
const { createTrailIpc } = require('../src/main/ipc/trail');
const {
  callNames, fakeCtx, fakeTracker, liveProject, tempDir, trustedEvent, untrustedEvent,
} = require('./support/main-wiring');
const { WINDOWS_ONLY, windowsRenamed } = require('./support/windows-names');
const { linkTo } = require('./support/system-view');
const { SHARE, fakeLinks, under, watchPaths } = require('./support/fake-links');

const TASK_ID = '123e4567-e89b-42d3-a456-426614174000';
const INVALID = { ok: false, code: 'INVALID' };
const NO_TASKS = { ok: false, items: [] };

// Channel -> [args, what an untrusted frame gets back]. Table order is call order;
// au:replay comes last because a seek leaves LIVE.
const CALLS = {
  'au:snapshot': [[], null],
  'au:system': [['alpha'], null],
  'au:planet': [['alpha', 'src'], null],
  'au:open': [['alpha'], ''],
  'au:open-external': [['https://github.com/example/project'], { ok: false, code: 'INVALID_URL' }],
  'au:open-terminal': [['alpha'], INVALID],
  'au:tasks-get': [['alpha'], null],
  'au:task-add': [['alpha', 'second goal'], NO_TASKS],
  'au:task-set-done': [['alpha', { line: 0, text: 'goal', done: true }], NO_TASKS],
  'au:task-remove': [['alpha', { line: 0, text: 'goal' }], NO_TASKS],
  'au:root-tasks-get': [[], { items: [] }],
  'au:root-task-create': [['idea'], INVALID],
  'au:root-task-remove': [[TASK_ID], INVALID],
  'au:root-task-assign': [[TASK_ID, 'alpha'], INVALID],
  'au:root-task-retry': [[TASK_ID], INVALID],
  'au:project-paths-scan': [[], INVALID],
  'au:project-path-locate': [['lost'], INVALID],
  'au:project-path-apply': [['lost', 'token'], INVALID],
  'au:project-forget': [['alpha'], INVALID],
  'au:project-forget-many': [[['lost']], INVALID],
  'au:project-add': [[], INVALID],
  'au:universe-export': [[], INVALID],
  'au:universe-import': [[], INVALID],
  'au:trail-export': [['alpha'], INVALID],
  'au:trail-settings': [[{ level: 2 }], INVALID],
  'au:replay': [[{ action: 'seek', ts: 5_000 }], null],
};

function preloadChannels() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  return [...source.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1]);
}

function fakeElectron(documents) {
  const recorded = { handles: [], shell: [], dialogs: [] };
  const handlers = new Map();
  return {
    recorded,
    handlers,
    ipcMain: {
      handle(channel, handler) {
        recorded.handles.push(channel);
        handlers.set(channel, handler);
      },
    },
    // Every call lands in one log, so each exact check of `shell` below also says au:open never calls openPath.
    shell: {
      async openExternal(url) { recorded.shell.push(['openExternal', url]); },
      async openPath(target) { recorded.shell.push(['openPath', target]); return ''; },
      showItemInFolder(target) { recorded.shell.push(['showItemInFolder', target]); },
    },
    app: { getPath: () => documents },
    dialog: {
      async showOpenDialog(...args) {
        recorded.dialogs.push(args);
        return { canceled: true, filePaths: [] };
      },
      async showSaveDialog(...args) {
        recorded.dialogs.push(args);
        return { canceled: true, filePath: '' };
      },
      async showMessageBox(...args) {
        recorded.dialogs.push(args);
        return { response: 1 };
      },
    },
  };
}

function fakeCoordinator() {
  const calls = [];
  const ok = (name) => (...args) => { calls.push([name, ...args]); return { ok: true }; };
  return {
    calls,
    snapshot() { calls.push(['snapshot']); return { items: [{ id: TASK_ID }] }; },
    create: ok('create'),
    remove: ok('remove'),
    assign: ok('assign'),
    retry: ok('retry'),
  };
}

// The same wiring main.js does, over fakes.
function wired(t, { flags = {} } = {}) {
  const dir = tempDir(t, 'au-ipc-register-');
  fs.writeFileSync(path.join(dir, 'GOALS.md'), '- [ ] goal\n');
  const tracker = fakeTracker({
    projects: [liveProject('alpha', dir), liveProject('lost', path.join(dir, 'gone'), { exists: false })],
  });
  const ctx = fakeCtx({ tracker, flags, rootTaskCoordinator: fakeCoordinator() });
  const launches = [];
  ctx.terminalLauncher = { async open(request) { launches.push(request); return { ok: true }; } };
  const electron = fakeElectron(dir);
  ctx.replay = createReplayControl(ctx);
  ctx.ipc = {
    terminal: createTerminalIpc(ctx),
    tasks: createTasksIpc(ctx),
    rootTasks: createRootTasksIpc(ctx),
    projectPaths: createProjectPathsIpc(ctx, electron),
    backup: createBackupIpc(ctx, electron),
    trail: createTrailIpc(ctx, electron),
  };
  registerIpc(ctx, { replay: ctx.replay, ...ctx.ipc }, electron);
  t.after(() => ctx.replay.reset());
  const invoke = (channel, event, ...args) => electron.handlers.get(channel)(event, ...args);
  return { ctx, electron, invoke, launches, dir };
}

test('registers every channel the preload bridge invokes, each exactly once', (t) => {
  const { electron } = wired(t);
  const channels = preloadChannels();
  assert.equal(new Set(channels).size, channels.length, 'preload invokes each channel once');
  assert.deepEqual([...electron.recorded.handles].sort(), [...channels].sort());
  assert.deepEqual(Object.keys(CALLS).sort(), [...channels].sort(), 'this test covers every channel');
});

test('every handler rejects a call from any frame but the trusted main frame, with no side effect', async (t) => {
  const { ctx, electron, invoke, launches, dir } = wired(t);
  const event = untrustedEvent(ctx.win);
  for (const [channel, [args, rejected]] of Object.entries(CALLS)) {
    assert.deepEqual(await invoke(channel, event, ...args), rejected, channel);
  }
  assert.deepEqual(electron.recorded.shell, []);
  assert.deepEqual(electron.recorded.dialogs, []);
  assert.deepEqual(launches, []);
  assert.deepEqual(ctx.rootTaskCoordinator.calls, []);
  assert.deepEqual(ctx.tracker.remapped, []);
  assert.deepEqual(ctx.tracker.forgotten, []);
  assert.deepEqual(ctx.tracker.levels, []);
  assert.deepEqual(ctx.replaySource.calls, []);
  assert.deepEqual(ctx.harness.openedProjects, []);
  assert.equal(ctx.activeSource, ctx.tracker);
  assert.equal(fs.readFileSync(path.join(dir, 'GOALS.md'), 'utf8'), '- [ ] goal\n');
});

test('the same calls from the trusted main frame reach their services', async (t) => {
  const { ctx, electron, invoke, launches } = wired(t);
  const event = trustedEvent(ctx.win);
  for (const [channel, [args, rejected]] of Object.entries(CALLS)) {
    const result = await invoke(channel, event, ...args);
    if (channel !== 'au:open') assert.notDeepEqual(result, rejected, channel);
  }
  assert.deepEqual(electron.recorded.shell.map(([name]) => name), ['showItemInFolder', 'openExternal']);
  // Scan, locate, forget and forget-many confirmations, add, export and import; each dismissed.
  assert.equal(electron.recorded.dialogs.length, 7);
  assert.deepEqual(ctx.rootTaskCoordinator.calls.map(([name]) => name), [
    'snapshot', 'create', 'remove', 'assign', 'retry',
  ]);
  assert.equal(launches.length, process.platform === 'win32' || process.platform === 'darwin' ? 1 : 0);
  assert.deepEqual(callNames(ctx.replaySource), ['seek', 'pause']);
  assert.deepEqual(ctx.tracker.levels, [2]);
  assert.equal(ctx.activeSource, ctx.replaySource);
});

test('au:open-external opens only canonical GitHub repository URLs', async (t) => {
  const { ctx, electron, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  assert.deepEqual(await invoke('au:open-external', event, 'git@github.com:example/project.git'), { ok: true });
  assert.deepEqual(electron.recorded.shell, [['openExternal', 'https://github.com/example/project']]);

  for (const url of ['https://example.com/example/project', 'javascript:alert(1)', 'https://github.com/a/b/c', 42]) {
    assert.deepEqual(await invoke('au:open-external', event, url), { ok: false, code: 'INVALID_URL' }, String(url));
  }
  electron.shell.openExternal = async () => { throw new Error('no browser'); };
  assert.deepEqual(await invoke('au:open-external', event, 'https://github.com/example/project'), {
    ok: false, code: 'OPEN_FAILED',
  });
  assert.equal(electron.recorded.shell.length, 1);
});

test('au:open shows a present local project folder in the file manager, never opens it; harness runs only record it', async (t) => {
  const { ctx, electron, invoke, dir } = wired(t);
  const event = trustedEvent(ctx.win);
  ctx.tracker.projects.set('unc', liveProject('unc', '\\\\server\\share\\project'));
  for (const id of ['lost', 'unc', 'unknown']) assert.equal(await invoke('au:open', event, id), '', id);
  assert.deepEqual(electron.recorded.shell, []);
  assert.equal(await invoke('au:open', event, 'alpha'), '');
  assert.deepEqual(electron.recorded.shell, [['showItemInFolder', dir]]);

  for (const flag of ['polishTest', 'providerTest', 'historyTest', 'controlTest']) {
    const harness = wired(t, { flags: { [flag]: true } });
    assert.equal(await harness.invoke('au:open', trustedEvent(harness.ctx.win), 'alpha'), '');
    assert.deepEqual(harness.ctx.harness.openedProjects, ['alpha'], flag);
    assert.deepEqual(harness.electron.recorded.shell, [], flag);
  }
});

// A link to a file needs a privilege on Windows that a test run may not have; null when it cannot be made.
function fileLink(file, link) {
  try {
    fs.symlinkSync(file, link, 'file');
    return link;
  } catch (error) {
    if (error && error.code === 'EPERM') return null;
    throw error;
  }
}

test('au:open hands the shell a folder only, whatever says the project exists', async (t) => {
  const { ctx, electron, invoke, dir } = wired(t);
  const event = trustedEvent(ctx.win);
  const file = path.join(dir, 'run.cmd');
  fs.writeFileSync(file, 'x');
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  linkTo(folder, path.join(dir, 'folder-link'));
  const refused = {
    file, 'file-slash': `${file}${path.sep}`, missing: path.join(dir, 'gone'),
    unc: '\\\\server\\share\\project', relative: 'folder',
  };
  const linked = fileLink(file, path.join(dir, 'file-link'));
  if (linked) refused['file-link'] = linked;
  for (const [id, p] of Object.entries(refused)) ctx.tracker.projects.set(id, liveProject(id, p));
  for (const id of Object.keys(refused)) assert.equal(await invoke('au:open', event, id), '', id);
  assert.equal(electron.recorded.shell.length, 0, 'no file, missing path or network path reaches the shell');

  const opened = { folder, 'folder-slash': `${folder}${path.sep}`, 'folder-link': path.join(dir, 'folder-link') };
  for (const [id, p] of Object.entries(opened)) {
    ctx.tracker.projects.set(id, liveProject(id, p));
    await invoke('au:open', event, id);
  }
  assert.deepEqual(electron.recorded.shell, Object.values(opened).map((p) => ['showItemInFolder', p]));
});

test('au:open never opens a file that history calls a present project', async (t) => {
  const { ctx, electron, invoke, dir } = wired(t);
  const event = trustedEvent(ctx.win);
  const file = path.join(dir, 'run.cmd');
  fs.writeFileSync(file, 'x');
  const projects = [liveProject('file', file), liveProject('folder', dir)];
  ctx.activeSource = { snapshot: () => ({ projects, ships: [], feed: [], eventSequence: 0 }) };
  assert.equal(await invoke('au:open', event, 'file'), '');
  assert.equal(electron.recorded.shell.length, 0);
  await invoke('au:open', event, 'folder');
  assert.deepEqual(electron.recorded.shell, [['showItemInFolder', dir]]);
});

test('au:open never hands the shell a folder whose name Windows reads as another', WINDOWS_ONLY, async (t) => {
  const { ctx, electron, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  const { dotted, spaced, plain } = windowsRenamed(t);
  for (const p of [dotted, spaced, `${dotted}${path.sep}`]) {
    ctx.tracker.projects.set('renamed', liveProject('renamed', p));
    assert.equal(await invoke('au:open', event, 'renamed'), '', p);
  }
  assert.equal(electron.recorded.shell.length, 0);
  ctx.tracker.projects.set('plain', liveProject('plain', plain));
  await invoke('au:open', event, 'plain');
  assert.deepEqual(electron.recorded.shell, [['showItemInFolder', plain]]);
});

test('au:open on Windows never hands the shell a POSIX-spelled path, which Windows reads on the current drive', WINDOWS_ONLY, async (t) => {
  const { ctx, electron, invoke } = wired(t);
  const { dotted } = windowsRenamed(t);
  const { root } = path.parse(dotted);
  if (root.toLowerCase() !== path.parse(process.cwd()).root.toLowerCase()) return t.skip('the temp folder is on another drive');
  // `/…/run.cmd.`: Node finds the folder as spelled; the shell would open the file `run.cmd`.
  const posix = `/${path.relative(root, dotted).split(path.sep).join('/')}`;
  assert.equal(fs.statSync(posix).isDirectory(), true);
  ctx.tracker.projects.set('posix', liveProject('posix', posix));
  assert.equal(await invoke('au:open', trustedEvent(ctx.win), 'posix'), '');
  assert.equal(electron.recorded.shell.length, 0);
});

test('au:open shows a folder macOS takes as a package, by its ending or its layout, as it shows any folder', async (t) => {
  const { ctx, electron, invoke, dir } = wired(t);
  const [bundle, laidOut] = [path.join(dir, 'Tool.APP'), path.join(dir, 'packaged')];
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.mkdirSync(path.join(laidOut, 'Contents'), { recursive: true });
  for (const p of [bundle, laidOut]) fs.writeFileSync(path.join(p, 'Contents', 'Info.plist'), '');
  linkTo(bundle, path.join(dir, 'project'));
  const shown = { bundle, laidOut, linked: path.join(dir, 'project') };
  for (const [id, p] of Object.entries(shown)) {
    ctx.tracker.projects.set(id, liveProject(id, p));
    assert.equal(await invoke('au:open', trustedEvent(ctx.win), id), '', id);
  }
  assert.deepEqual(electron.recorded.shell, Object.values(shown).map((p) => ['showItemInFolder', p]));
});

test('au:open never opens, nor stats, a folder whose path holds a link to a share', async (t) => {
  const { ctx, electron, invoke, dir } = wired(t);
  const shared = path.join(dir, 'share-link');
  fakeLinks(t, { [shared]: SHARE });
  const asked = ['statSync', 'realpathSync'].map((name) => watchPaths(t, fs, name));
  for (const p of [shared, path.join(shared, 'proj')]) {
    ctx.tracker.projects.set('linked', liveProject('linked', p));
    assert.equal(await invoke('au:open', trustedEvent(ctx.win), 'linked'), '', p);
  }
  assert.deepEqual([electron.recorded.shell.length, under(asked.flat(), shared).length], [0, 0]);
});

test('the path watcher sees realpath and realpath.native alike, and both still answer', (t) => {
  const dir = tempDir(t, 'au-watch-');
  const asked = watchPaths(t, fs, 'realpathSync');
  assert.deepEqual([fs.realpathSync(dir), fs.realpathSync.native(dir)].map((p) => path.normalize(p)), [dir, dir]);
  assert.deepEqual(asked, [dir, dir]);
});

test('au:planet checks its arguments and reads the visible source', async (t) => {
  const { ctx, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  for (const args of [[7, 'src'], ['alpha', null], ['alpha', 'x'.repeat(256)]]) {
    assert.equal(await invoke('au:planet', event, ...args), null, JSON.stringify(args));
  }
  assert.deepEqual(await invoke('au:planet', event, 'alpha', 'x'.repeat(255)), {
    source: 'live', id: 'alpha', name: 'x'.repeat(255),
  });
  ctx.activeSource = ctx.replaySource;
  assert.equal((await invoke('au:planet', event, 'alpha', 'src')).source, 'replay');
});

test('au:planet asks neither LIVE nor history for a name that is no plain path segment', async (t) => {
  const { ctx, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  for (const active of [null, ctx.replaySource]) {
    ctx.activeSource = active;
    const mode = active ? 'replay' : 'live';
    for (const name of ['a/b', '..', 'a\\b', '.', '', 'a\0b']) {
      assert.equal(await invoke('au:planet', event, 'alpha', name), null, `${mode}: ${JSON.stringify(name)}`);
    }
    assert.equal((await invoke('au:planet', event, 'alpha', '(root)')).source, mode);
  }
});

test('au:snapshot and au:system serve what replay control makes visible', async (t) => {
  const { ctx, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  assert.deepEqual(await invoke('au:snapshot', event), ctx.replay.visibleSnapshot());
  assert.deepEqual(await invoke('au:system', event, 'alpha'), ctx.replay.visibleSystem('alpha'));
  ctx.activeSource = ctx.replaySource;
  assert.equal((await invoke('au:snapshot', event)).playback.mode, 'replay');
  assert.equal((await invoke('au:system', event, 'alpha')).source, 'replay');
});

test('au:system accepts only trusted session requests for a visible project and maps replay to the live log', async (t) => {
  const { ctx, invoke } = wired(t);
  const event = trustedEvent(ctx.win);
  const query = { projectId: 'alpha', sessionId: '0123456789abcdef' };
  const calls = [];
  const history = { edits: [], cut: false };
  ctx.tracker.trail = { orbitalHistory(...args) { calls.push(args); return history; } };
  assert.equal(await invoke('au:system', untrustedEvent(ctx.win), query), null);
  for (const invalid of [null, [query], { ...query, extra: 1 }, { ...query, projectId: 'hidden' },
    { ...query, sessionId: ['0123456789abcdef'] }, { ...query, sessionId: '../private' }, { ...query, projectId: 'a\0b' }]) {
    assert.equal(await invoke('au:system', event, invalid), null);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await invoke('au:system', event, query), history);
  ctx.activeSource = ctx.replaySource;
  assert.equal(await invoke('au:system', event, query), null, 'not visible in replay');
  ctx.replaySource.snapshot = () => ({ projects: [liveProject('past', '/srv/orion')] });
  ctx.tracker.trailProjectId = (project, live) => (!live && project.id === 'past' ? 'alpha' : null);
  assert.deepEqual(await invoke('au:system', event, { ...query, projectId: 'past' }), history);
  assert.deepEqual(calls, [['alpha', query.sessionId], ['alpha', query.sessionId]]);
});
