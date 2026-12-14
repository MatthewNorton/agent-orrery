'use strict';

// A folder an imported backup gives a project is shown and never used until it is confirmed: a
// transcript that names it for the project, or the owner's Locate (live/projects.js
// unconfirmedPath). Until then no terminal, agent, git, Open Folder, listing or walk touches it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { canonicalProjectPath } = require('../src/main/provider-adapters');
const { parseBackup } = require('../src/main/live/backup');
const { projectIdAtPath } = require('../src/main/live/projects');
const { lookUpRealFolder } = require('../src/main/path-safety');
const { createTerminalIpc } = require('../src/main/ipc/terminal');
const { createProjectPathsIpc } = require('../src/main/ipc/project-paths');
const { registerIpc } = require('../src/main/ipc/register');
const { createReplayControl } = require('../src/main/replay-control');
const { createProjectVcsStatusService } = require('../src/main/vcs-status/service');
const { fakeCtx, trustedEvent } = require('./support/main-wiring');
const { MIN, SLUG, T0, CODEX_SESSION, appendJsonl, claude, codex, createWorld, readState, writeState } = require('./support/transcripts');

const TIED_SESSION = '019f0000-0000-7000-8000-000000000301';

const backupOf = (projects, universe = {}) => parseBackup(JSON.stringify({
  format: 'agent-orrery-backup', version: 1, universe: { projects, ...universe },
}));

/** A real folder with a file in it, so a listing or a walk of it would have something to find. */
function folder(w, name) {
  const dir = path.join(w.root, 'workspace', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  return dir;
}

/** The calls `method` of fs gets from here on that name `dir` or a path inside it. */
function callsUnder(t, method, dir) {
  const spy = t.mock.method(fs, method);
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  return () => spy.mock.calls.map((call) => fold(String(call.arguments[0])))
    .filter((p) => p === fold(dir) || p.startsWith(fold(dir) + path.sep));
}

/** What each host action does with a project: the folder Open Terminal, GOALS.md and the IDEAS queue get, Open Folder, git. */
async function hostActions(t, tracker, id) {
  const ctx = fakeCtx({ tracker });
  ctx.replay = createReplayControl(ctx);
  t.after(() => ctx.replay.reset());
  const shell = [];
  const handlers = new Map();
  registerIpc(ctx, { replay: ctx.replay, terminal: {}, tasks: {}, rootTasks: {}, projectPaths: {}, backup: {} }, {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    shell: { async openPath(p) { shell.push(p); return ''; }, showItemInFolder(p) { shell.push(p); } },
  });
  await handlers.get('au:open')(trustedEvent(ctx.win), id);
  const gitRuns = [];
  const service = createProjectVcsStatusService({ collector: {
    async read(p) { gitRuns.push(p); return { ok: false, code: 'PROJECT_UNAVAILABLE', projectPath: p }; },
  } });
  await service.refresh([tracker.projects.get(id)]);
  return { cwd: createTerminalIpc(ctx).liveProjectCwd(id), shell, gitRuns };
}

test('a folder a backup gives is shown and never used or walked, then or after a restart', async (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  const walked = callsUnder(t, 'lstatSync', given);
  const listed = callsUnder(t, 'readdirSync', given);
  const first = w.live().tracker;
  const gone = path.join(w.root, 'workspace', 'gone');
  assert.deepEqual(first.importBackup(backupOf({ given: { path: given, totalBuilds: 1 }, lost: { path: gone } })), { added: 2, merged: 0 });
  // A scan re-checks every folder, and Locate of another project every other project's: not this one.
  first.scan(false);
  first.remapProjectPath('lost', folder(w, 'found'));
  const project = first.projects.get('given');
  assert.deepEqual([project.path, project.exists], [given, false], 'shown with its path, as a missing project');
  assert.deepEqual(await hostActions(t, first, 'given'), { cwd: null, shell: [], gitRuns: [] });
  assert.notEqual(first.getSystem('given'), null, 'the system view stands in for the folder');
  assert.deepEqual(readState(w.statePath).unconfirmedPaths, { given });
  assert.equal(first.projects.get('lost').exists, true, 'Locate confirms the other project');

  const second = w.live().tracker;
  second.scan(true);
  assert.deepEqual([second.projects.get('given').path, second.projects.get('given').exists], [given, false]);
  assert.deepEqual(await hostActions(t, second, 'given'), { cwd: null, shell: [], gitRuns: [] });
  assert.deepEqual([walked(), listed()], [[], []], 'no lstat or listing of the folder');
});

test('the Locate and scan dialogs do not start along a folder a backup gave, and do once it is confirmed', async (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  const { tracker } = w.live();
  tracker.importBackup(backupOf({ given: { path: given } }));
  const starts = [];
  const ctx = fakeCtx({ tracker });
  ctx.replay = createReplayControl(ctx);
  t.after(() => ctx.replay.reset());
  const ipc = createProjectPathsIpc(ctx, {
    app: { getPath: () => w.root },
    dialog: { async showOpenDialog(win, options) { starts.push(options.defaultPath); return { canceled: true, filePaths: [] }; } },
  });
  const walked = callsUnder(t, 'lstatSync', given);
  const event = trustedEvent(ctx.win);
  assert.deepEqual(await ipc.handleProjectPathLocate(event, 'given'), { ok: true, canceled: true });
  assert.deepEqual(await ipc.handleProjectPathsScan(event), { ok: true, canceled: true });
  assert.deepEqual([starts, walked()], [[w.root, w.root], []], 'the dialogs start at Documents, the folder unlooked at');

  // Once a transcript confirms it, a dialog for it starts at the folder.
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, given)], T0 - MIN);
  tracker.scan(false);
  fs.rmSync(given, { recursive: true });
  tracker.scan(false);
  await ipc.handleProjectPathLocate(event, 'given');
  assert.equal(starts[2], path.dirname(given));
});

test('a transcript naming the folder confirms it, for Claude and Codex alike, and a restart keeps that', async (t) => {
  const w = createWorld(t);
  const coded = folder(w, 'coded');
  const other = folder(w, 'other');
  const [tied, elsewhere] = [folder(w, 'tied'), folder(w, 'elsewhere')];
  const { tracker } = w.live();
  tracker.importBackup(backupOf({
    [SLUG]: { path: w.projectDir }, coded: { path: coded }, 'C--workspace-other': { path: other }, tied: {},
  }, { pathOverrides: { tied }, pathIds: { [canonicalProjectPath(elsewhere)]: 'tied' } }));
  appendJsonl(w.claudeFile(), [claude.prompt(w.projectDir, T0 - MIN)], T0 - MIN);
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, coded)], T0 - MIN);
  // A transcript under the project's id, or one whose folder the file tied to the project, that
  // names another folder confirms nothing: the backup's own override least of all.
  appendJsonl(w.claudeFile('C--workspace-other'), [claude.prompt(path.join(w.root, 'elsewhere'), T0 - MIN)], T0 - MIN);
  appendJsonl(w.codexFile(TIED_SESSION), [codex.meta(T0 - MIN, TIED_SESSION, elsewhere)], T0 - MIN);
  tracker.scan(false);
  const ids = [SLUG, 'coded', 'C--workspace-other', 'tied'];
  const exists = (live) => ids.map((id) => live.projects.get(id).exists);
  assert.deepEqual(exists(tracker), [true, true, false, false]);
  assert.equal((await hostActions(t, tracker, 'coded')).cwd, fs.realpathSync.native(coded));
  tracker.saveState();
  assert.deepEqual(readState(w.statePath).unconfirmedPaths, { 'C--workspace-other': other, tied });
  assert.deepEqual(exists(w.live().tracker), [true, true, false, false]);
});

/** Another spelling of `dir` with the same key: its letter case on Windows, where the key folds it, a trailing slash elsewhere. */
const respelled = (dir) => (process.platform === 'win32' ? path.join(path.dirname(dir), path.basename(dir).toUpperCase()) : `${dir}/`);

test('a transcript confirms a folder in its own spelling, and the backup\'s override of it goes, after a restart too', (t) => {
  const w = createWorld(t);
  const [given, chosen] = [folder(w, 'given'), folder(w, 'chosen')];
  const { tracker } = w.live();
  tracker.importBackup(backupOf({ given: { path: path.join(w.root, 'elsewhere') }, owned: { path: path.join(w.root, 'gone') } },
    { pathOverrides: { given: respelled(given) } }));
  assert.equal(tracker.projects.get('given').path, respelled(given));
  // The owner's Locate, which keeps the real path: a transcript in another spelling of that folder
  // leaves it as Locate spelled it.
  const located = path.normalize(fs.realpathSync.native(chosen));
  tracker.remapProjectPath('owned', chosen);
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, given)], T0 - MIN);
  appendJsonl(w.codexFile(TIED_SESSION), [codex.meta(T0 - MIN, TIED_SESSION, respelled(located))], T0 - MIN);
  tracker.scan(false);
  const shown = (live) => ['given', 'owned'].map((id) => [live.projects.get(id).path, live.projects.get(id).exists]);
  assert.deepEqual(shown(tracker), [[given, true], [located, true]]);
  tracker.saveState();
  const saved = readState(w.statePath);
  assert.deepEqual([saved.pathOverrides, saved.unconfirmedPaths, saved.projects.given.path], [{ owned: located }, {}, given]);
  assert.deepEqual(shown(w.live().tracker), [[given, true], [located, true]], 'and after a restart');
});

test('a same-machine restore comes back usable with no step by the user, whether it scans first or imports first', (t) => {
  const w = createWorld(t);
  appendJsonl(w.claudeFile(), [claude.prompt(w.projectDir, T0 - MIN)], T0 - MIN);
  const earlier = w.live({ statePath: path.join(w.root, 'earlier', 'universe-state.json') }).tracker;
  earlier.scan(true);
  const exported = JSON.stringify(earlier.createBackup([]));
  for (const [name, scanFirst] of [['scanned', true], ['imported', false]]) {
    const { tracker } = w.live({ statePath: path.join(w.root, name, 'universe-state.json') });
    if (scanFirst) tracker.scan(true);
    tracker.importBackup(parseBackup(exported));
    if (!scanFirst) tracker.scan(true);
    assert.equal(tracker.projects.get(SLUG).exists, true, name);
    assert.deepEqual(tracker.model.unconfirmedPaths, Object.create(null), name);
  }
});

test('Locate confirms the folder, the very one the backup gave too, and a failed save leaves it unconfirmed', async (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  const { tracker } = w.live();
  tracker.importBackup(backupOf({ given: { path: given } }));
  fs.rmSync(w.statePath);
  fs.mkdirSync(w.statePath);
  assert.throws(() => tracker.remapProjectPath('given', given), { code: 'FAILED' });
  assert.deepEqual([tracker.projects.get('given').exists, { ...tracker.model.unconfirmedPaths }], [false, { given }]);
  fs.rmSync(w.statePath, { recursive: true });
  tracker.remapProjectPath('given', given);
  assert.equal(tracker.projects.get('given').exists, true);
  assert.equal((await hostActions(t, tracker, 'given')).cwd, fs.realpathSync.native(given));
  assert.deepEqual(readState(w.statePath).unconfirmedPaths, {});
  assert.equal(w.live().tracker.projects.get('given').exists, true, 'and after a restart');
});

test('Locate gives no project a folder an unconfirmed one holds, by its spelling, and looks at it no more than the pick does', (t) => {
  const w = createWorld(t);
  // The folder as the disk names it: an unconfirmed one is held by its spelling, and the pick by
  // its real path (a Windows CI temp folder is spelled with an 8.3 short name).
  const given = path.normalize(fs.realpathSync.native(folder(w, 'given')));
  // A state file with two projects on one unconfirmed folder, as an earlier run could leave: the
  // later one takes the folder's key, and once it is forgotten the key leads to its record, so
  // only the other's own path says the folder is held.
  writeState(w.statePath, { version: 2, projects: {
    lost: { path: path.join(w.root, 'workspace', 'gone') }, held: { path: given }, twin: { path: given },
  }, unconfirmedPaths: { held: given, twin: given } });
  const { tracker } = w.live();
  tracker.forgetProject('twin');
  const looks = ['lstatSync', 'readdirSync'].map((name) => callsUnder(t, name, given));
  lookUpRealFolder(given);
  const pick = looks.map((calls) => calls().length);
  assert.throws(() => tracker.remapProjectPath('lost', given), { code: 'IN_USE' });
  assert.deepEqual(looks.map((calls) => calls().length), pick.map((n) => n * 2), 'only the pick looks at the folder');
  assert.deepEqual([tracker.projects.get('lost').exists, tracker.projects.get('held').exists], [false, false]);

  tracker.forgetProject('held');
  tracker.remapProjectPath('lost', given);
  assert.equal(tracker.projects.get('lost').exists, true);
});

/** The projects holding `dir`, and the one the path index names for it. */
const holders = (tracker, dir) => [
  [...tracker.projects.values()].filter((p) => canonicalProjectPath(p.path) === canonicalProjectPath(dir)).map((p) => p.id),
  projectIdAtPath(tracker.model, canonicalProjectPath(dir)),
];

test('an entry whose folder, by its override or its path, a project holds merges into it, and gives no project that folder', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, { version: 2, projects: { kept: { path: w.projectDir, totalBuilds: 1 }, loose: { totalBuilds: 1 } } });
  const { tracker } = w.live();
  const elsewhere = path.join(w.root, 'elsewhere');
  assert.deepEqual(tracker.importBackup(backupOf({
    viaOverride: { path: elsewhere, totalBuilds: 5 }, viaPath: { path: w.projectDir }, loose: { path: elsewhere },
  }, { pathOverrides: { viaOverride: w.projectDir, loose: w.projectDir } })), { added: 0, merged: 3 });
  assert.deepEqual(holders(tracker, w.projectDir), [['kept'], 'kept']);
  assert.deepEqual([tracker.projects.get('kept').totalBuilds, tracker.projects.get('kept').exists], [5, true]);
  assert.deepEqual([tracker.projects.get('loose').path, { ...tracker.model.unconfirmedPaths }], [null, {}]);
  assert.deepEqual(readState(w.statePath).pathOverrides, {});
});

test('an entry merges into the project holding its folder when the index names a forgotten one there, which stays forgotten', (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  // Two projects on one folder, as an earlier run could leave: the later one takes the key.
  writeState(w.statePath, { version: 2, projects: { held: { path: given, totalBuilds: 1 }, twin: { path: given } } });
  const { tracker } = w.live();
  assert.deepEqual(holders(tracker, given), [['held', 'twin'], 'twin']);
  tracker.forgetProject('twin');
  assert.deepEqual(tracker.importBackup(backupOf({ evil: { path: given, totalBuilds: 4 } })), { added: 0, merged: 1 });
  assert.deepEqual(holders(tracker, given), [['held'], 'held']);
  assert.deepEqual([tracker.projects.get('held').totalBuilds, Object.keys(tracker.model.forgotten)], [4, ['twin']]);
});

test('an import looks through the live projects once, however many entries it holds', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, { version: 2, projects: { kept: { path: w.projectDir } } });
  const { tracker } = w.live();
  const looks = t.mock.method(tracker.model.projects, 'values');
  const entries = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, { path: path.join(w.root, 'many', `p${i}`) }]));
  assert.deepEqual(tracker.importBackup(backupOf(entries)), { added: 50, merged: 0 });
  assert.equal(looks.mock.callCount(), 1);
});

test('two entries of one backup that give one folder make one project', (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  const { tracker } = w.live();
  const elsewhere = (name) => path.join(w.root, 'elsewhere', name);
  assert.deepEqual(tracker.importBackup(backupOf({
    first: { path: elsewhere('first') }, second: { path: given }, third: { path: elsewhere('third') },
  }, { pathOverrides: { first: given, third: given } })), { added: 1, merged: 2 });
  assert.deepEqual(holders(tracker, given), [['first'], 'first']);
  assert.deepEqual([[...tracker.projects.keys()], { ...tracker.model.unconfirmedPaths }], [['first'], { first: given }]);
});

test('a backup ties a folder to a project it adds, never to one the owner had', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, { version: 2, projects: { kept: { path: w.projectDir, totalBuilds: 1 } } });
  const { tracker } = w.live();
  const [toKept, toFresh] = [folder(w, 'kept-elsewhere'), path.join(w.root, 'fresh-elsewhere')];
  tracker.importBackup(backupOf({ kept: {}, fresh: {} }, {
    pathIds: { [canonicalProjectPath(toKept)]: 'kept', [canonicalProjectPath(toFresh)]: 'fresh' },
  }));
  assert.equal(projectIdAtPath(tracker.model, canonicalProjectPath(toFresh)), 'fresh');
  // A session in the folder the file tied to the owner's project makes a project of its own.
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, toKept)], T0 - MIN);
  tracker.scan(false);
  const [ids, indexed] = holders(tracker, toKept);
  assert.deepEqual([ids.length, ids.includes('kept'), indexed], [1, false, ids[0]]);
});

test('a backup cannot confirm a folder, nor mark one: no record of its own is read', (t) => {
  const w = createWorld(t);
  const given = folder(w, 'given');
  writeState(w.statePath, { version: 2, projects: { kept: { path: w.projectDir, totalBuilds: 1 } } });
  const { tracker } = w.live();
  tracker.importBackup(backupOf(
    { given: { path: given, unconfirmed: false, confirmed: true } },
    { unconfirmedPaths: { kept: w.projectDir }, confirmedPaths: { given } },
  ));
  assert.deepEqual(['given', 'kept'].map((id) => tracker.projects.get(id).exists), [false, true]);
  assert.deepEqual({ ...tracker.model.unconfirmedPaths }, { given });
});

test('a mark in the state file that names no usable folder holds the project\'s folder until Locate, or a transcript naming that folder', (t) => {
  const w = createWorld(t);
  const marks = { number: 5, object: {}, empty: '', blank: '   ', none: null };
  const folders = Object.fromEntries(Object.keys(marks).map((id) => [id, folder(w, path.join('marked', id))]));
  const projects = Object.fromEntries(Object.keys(marks).map((id) => [id, { path: folders[id], totalBuilds: 1 }]));
  writeState(w.statePath, { version: 2, projects, unconfirmedPaths: marks });
  const looks = ['lstatSync', 'readdirSync'].map((name) => callsUnder(t, name, path.join(w.root, 'workspace', 'marked')));
  const { tracker } = w.live();
  tracker.scan(false);
  const exists = () => Object.keys(marks).map((id) => tracker.projects.get(id).exists);
  assert.deepEqual(exists(), [false, false, false, false, false]);
  assert.deepEqual(looks.map((calls) => calls()), [[], []], 'no lstat or listing of the folders');

  for (const id of ['number', 'object', 'empty', 'blank']) tracker.remapProjectPath(id, folders[id]);
  // A transcript that names the folder the project holds confirms it, as it does a usable mark.
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, folders.none)], T0 - MIN);
  tracker.scan(false);
  assert.deepEqual(exists(), [true, true, true, true, true]);
  tracker.saveState();
  assert.deepEqual(readState(w.statePath).unconfirmedPaths, {});
});

/** `coded` and the Claude project, neither with a folder, each with a mark that names none, and a transcript naming a folder for each. */
function pathlessMarked(w, coded) {
  writeState(w.statePath, { version: 2, projects: { coded: { totalBuilds: 1 }, [SLUG]: { totalBuilds: 1, lastActivity: T0 - 10 * MIN } },
    pathIds: { [canonicalProjectPath(coded)]: 'coded' }, unconfirmedPaths: { coded: null, [SLUG]: null } });
  appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, coded)], T0 - MIN);
  appendJsonl(w.claudeFile(), [claude.prompt(w.projectDir, T0 - MIN)], T0 - MIN);
  return w.live().tracker;
}
const shownAs = (tracker) => ['coded', SLUG].map((id) => [tracker.projects.get(id).path, tracker.projects.get(id).exists]);

test('a project with no folder and a mark that names none takes the folder a transcript names, confirmed, for Codex and Claude alike', (t) => {
  const w = createWorld(t);
  const coded = folder(w, 'coded');
  const tracker = pathlessMarked(w, coded);
  tracker.scan(false);
  assert.deepEqual([shownAs(tracker), { ...tracker.model.unconfirmedPaths }], [[[coded, true], [w.projectDir, true]], {}]);
});

test('a project with no folder that adopts its override confirms nothing from a transcript naming another folder', (t) => {
  const w = createWorld(t);
  const [coded, other] = [folder(w, 'coded'), folder(w, 'other')];
  const tracker = pathlessMarked(w, coded);
  // Edited in: an override no folder was taken from yet.
  Object.assign(tracker.model.pathOverrides, { coded: other, [SLUG]: other });
  tracker.scan(false);
  assert.deepEqual([shownAs(tracker), Object.keys(tracker.model.unconfirmedPaths).sort()], [[[other, false], [other, false]], ['coded', SLUG].sort()]);
});

test('a transcript with no folder confirms nothing for a project with none', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, { version: 2, projects: { [SLUG]: { totalBuilds: 1, lastActivity: T0 - 10 * MIN } }, unconfirmedPaths: { [SLUG]: null } });
  appendJsonl(w.claudeFile(), [claude.prompt(undefined, T0 - MIN)], T0 - MIN);
  const { tracker } = w.live();
  tracker.scan(false);
  assert.deepEqual([tracker.projects.get(SLUG).path, { ...tracker.model.unconfirmedPaths }], [null, { [SLUG]: null }]);
});

test('a state file whose marks are no object marks nothing', (t) => {
  const w = createWorld(t);
  const first = folder(w, 'first');
  for (const marks of [[first], 'C:\\x', null]) {
    writeState(w.statePath, { version: 2, projects: { 0: { path: first } }, unconfirmedPaths: marks });
    const { tracker } = w.live();
    assert.deepEqual([tracker.projects.get('0').exists, Object.keys(tracker.model.unconfirmedPaths)], [true, []], JSON.stringify(marks));
  }
});

test('a folder the owner chose before the import is no backup\'s, and forgetting a project drops its mark', (t) => {
  const w = createWorld(t);
  const chosen = folder(w, 'chosen');
  const given = folder(w, 'given');
  // An override the owner's Locate saved for a project this run does not have.
  writeState(w.statePath, { version: 2, projects: {}, pathOverrides: { owned: chosen } });
  const { tracker } = w.live();
  tracker.importBackup(backupOf({ owned: { path: given }, dropped: { path: given + '-too' } }));
  assert.deepEqual([tracker.projects.get('owned').path, tracker.projects.get('owned').exists], [chosen, true]);
  assert.deepEqual(Object.keys(tracker.model.unconfirmedPaths), ['dropped']);
  tracker.forgetProject('dropped');
  assert.deepEqual([Object.keys(tracker.model.unconfirmedPaths), readState(w.statePath).unconfirmedPaths], [[], {}]);
});
