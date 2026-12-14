'use strict';

// src/main/live/projects.js: project ids for Codex/Signal paths, path overrides, existence, and
// the one way a project takes a path.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { namesIgnoreCase } = require('../src/main/build-buckets');
const { remapProjectPath } = require('../src/main/live/project-edits');
const {
  adoptProjectPath, createProject, ensureProjectForPath, preferredProjectPath, refreshProjectExistence, restoreProject, takeProjectPath,
} = require('../src/main/live/projects');
const { canonicalProjectPath } = require('../src/main/provider-adapters');
const { followRoot, isLocalDirectory } = require('../src/main/path-safety');
const { savedProject } = require('../src/main/live/saved-project');
const { casedCounts, KEPT_APART, KEPT_AS_ONE, KEPT_LARGER } = require('./support/bucket-cases');
const { newModel, record } = require('./support/live-model');
const { projectsById } = require('./support/live-session');
const { CODEX_SESSION, MIN, SLUG, T0, appendJsonl, claude, codex, createWorld, hex8, readState, writeState } = require('./support/transcripts');
const { WINDOWS_ONLY, windowsRenamed } = require('./support/windows-names');
const { SHARE, fakeLinks, under, watchPaths } = require('./support/fake-links');
const { realPathOf, tempDir } = require('./support/main-wiring');
const { linkTo } = require('./support/system-view');

test('live projects: a path keeps one id; a fallback id taken by another path gets a hash suffix', (t) => {
  const { model, take, dir } = newModel(t);
  const a = dir('a');
  const b = dir('b');
  const first = ensureProjectForPath(model, a, 'shared', 5, 0);
  const second = ensureProjectForPath(model, b, 'shared', 6, 0);
  const third = ensureProjectForPath(model, dir('c'), null, 7, 0);

  assert.deepEqual([first.id, first.name, first.exists, first.lastActivity], ['shared', 'a', true, 5]);
  assert.equal(second.id, `shared:${hex8(canonicalProjectPath(b))}`);
  assert.equal(third.id, `project:${hex8(canonicalProjectPath(third.path))}`);
  assert.equal(ensureProjectForPath(model, `${a}${path.sep}`, 'other', 9, 0), first, 'a known path keeps its id');
  assert.equal(first.lastActivity, 9);
  assert.equal(ensureProjectForPath(model, '\\\\host\\share\\x', 'unc', 1, 0), null);
  assert.deepEqual(take(), [['project-added', 'shared'], ['project-added', second.id], ['project-added', third.id]]);
  assert.deepEqual({ ...model.pathIds }, {
    [canonicalProjectPath(a)]: 'shared', [canonicalProjectPath(b)]: second.id,
    [canonicalProjectPath(third.path)]: third.id,
  });
});

test('live projects: a pathless Claude project whose slug matches the path adopts it', (t) => {
  const { model, take, dir } = newModel(t);
  const repo = dir('repo');
  const slug = repo.replace(/[^A-Za-z0-9]/g, '-');
  model.projects.set(slug, record(slug, null, false));

  const project = ensureProjectForPath(model, repo, 'codex-id', 7, 0);
  assert.equal(project.id, slug);
  assert.deepEqual([project.path, project.name, project.exists, project.lastActivity], [repo, 'repo', true, 7]);
  assert.deepEqual(take(), [['project-updated', slug]]);
});

test('live projects: a saved override wins over the discovered path; network paths never show', (t) => {
  const moved = path.join(os.tmpdir(), 'au-moved-project');
  const { model } = newModel(t, { persisted: { projects: {}, pathOverrides: { p1: moved, p2: 'relative', p4: '//host/share/x' } } });
  assert.equal(preferredProjectPath(model, 'p1', '/elsewhere'), path.normalize(moved));
  assert.equal(preferredProjectPath(model, 'p2', '/elsewhere'), '/elsewhere', 'a relative override is dropped on load');
  assert.equal(preferredProjectPath(model, 'p3', '\\\\host\\share\\x'), null);
  assert.deepEqual([model.pathOverrides.p4, preferredProjectPath(model, 'p4', '/elsewhere')], ['//host/share/x', '/elsewhere'], 'kept as spelled, and refused');
});

test('live projects: a project takes the path its key names: a restored or a new one drops the whitespace around it', (t) => {
  const { model } = newModel(t);
  const restored = restoreProject(model, 'kept', savedProject({ path: '/srv/kept ' }));
  const created = createProject(model, 'made', ' /srv/made\t', {});
  assert.deepEqual([restored.path, created.path], ['/srv/kept', '/srv/made']);
  assert.deepEqual([canonicalProjectPath(restored.path), model.pathIds['posix:/srv/kept']], ['posix:/srv/kept', 'kept']);
  // A drive path ending in a space is the folder Win32 reads; a name the trim leaves ending in a
  // dot, or a `.` or `..` name, still makes no path.
  assert.deepEqual(['C:\\work\\proj ', 'C:\\work\\proj. ', '/srv/./p'].map((p) => createProject(model, p, p, {}).path), ['C:\\work\\proj', null, null]);
  // What a project would adopt is held to the same rule, so it never adopts a path the take refuses.
  const preferred = ['/srv/p ', '/net ', 'C:\\work\\proj ', '/srv/p\n', '/srv/../p'].map((p) => preferredProjectPath(model, 'none', p));
  assert.deepEqual(preferred, ['/srv/p', null, 'C:\\work\\proj', '/srv/p', null]);
});

test('live projects: an override the take would refuse is none, and the discovered path is preferred', {
  skip: process.platform === 'win32' && 'a Windows host keeps no POSIX override (localAbsolutePath)',
}, (t) => {
  const { model } = newModel(t);
  model.pathOverrides.p1 = '/net ';
  assert.equal(preferredProjectPath(model, 'p1', '/srv/found'), '/srv/found');
});

test('live projects: a transcript path spelled through a folder that mounts network shares makes no project and is never looked at', (t) => {
  const { model, take } = newModel(t);
  const asked = [];
  for (const name of ['statSync', 'lstatSync', 'existsSync', 'readdirSync']) {
    t.mock.method(fs, name, (p) => { asked.push([name, String(p)]); throw Object.assign(new Error('not here'), { code: 'ENOENT' }); });
  }
  for (const p of ['/net/host/proj', '/Network/Servers/host/Users/alice/proj', '/srv/../net/host/proj']) {
    assert.equal(ensureProjectForPath(model, p, 'mounted', 1, 0), null, p);
    assert.equal(isLocalDirectory(p), false, p);
  }
  assert.deepEqual([asked.length, take().length], [0, 0]);
});

test('live projects: refreshProjectExistence announces a folder that disappeared', (t) => {
  const { model, take, dir } = newModel(t);
  const repo = dir('repo');
  model.projects.set('p', record('p', repo, true));
  model.systemCache.set('p', { at: 0, data: null });
  refreshProjectExistence(model);
  assert.deepEqual(take(), []);

  fs.rmSync(repo, { recursive: true });
  refreshProjectExistence(model);
  assert.deepEqual(take(), [['project-updated', 'p']]);
  assert.equal(model.projects.get('p').exists, false);
  assert.equal(model.systemCache.has('p'), false);
});

test('live projects: a project takes a path in one step, and gives it back as everything was', (t) => {
  const { model, dir } = newModel(t);
  const first = dir('first');
  const key = canonicalProjectPath(first);
  // A new project goes by its folder's name; the name it was saved under is for one with no folder.
  const created = createProject(model, 'made', first, { name: 'saved name' });
  assert.deepEqual([created.path, created.name, created.exists, model.projectPathIndex.get(key), model.pathIds[key]], [first, 'first', true, 'made', 'made']);
  assert.deepEqual([createProject(model, 'bare', null, { name: 'saved name' }).name, createProject(model, 'unnamed', null, {}).name], ['saved name', 'unnamed']);

  // Taking the folder another project holds, then giving it back: the path, the name, the very
  // buckets, whether it exists, and the index entries as they were (the other project's).
  const buckets = { Docs: 5, docs: 7 };
  const project = { ...record('p', null, false), name: 'by name', buckets };
  model.projects.set('p', project);
  const giveBack = takeProjectPath(model, project, first);
  assert.deepEqual([project.path, project.name, project.exists, model.projectPathIndex.get(key), model.pathIds[key]], [first, 'first', true, 'p', 'p']);
  assert.notEqual(project.buckets, buckets);
  giveBack();
  assert.deepEqual([project.path, project.name, project.exists, model.projectPathIndex.get(key), model.pathIds[key]], [null, 'by name', false, 'made', 'made']);
  assert.equal(project.buckets, buckets);
  assert.deepEqual(Object.entries(buckets), [['Docs', 5], ['docs', 7]]);

  // A path no project had leaves no index entry behind.
  const second = dir('second');
  takeProjectPath(model, project, second)();
  assert.deepEqual([project.path, model.projectPathIndex.has(canonicalProjectPath(second)), Object.hasOwn(model.pathIds, canonicalProjectPath(second))], [null, false, false]);
});

test('live projects: a folder keeps one bucket by the rule of the path its project has', (t) => {
  const { model, file, dir } = newModel(t);
  // A temp folder is a Windows path on Windows only: there Docs and docs are one folder.
  const kept = (project) => [Object.entries(project.buckets), namesIgnoreCase(project) ? KEPT_AS_ONE : KEPT_APART];
  // From a state file or a backup: every count a whole one, and the casings a path joins added up.
  const here = restoreProject(model, 'here', savedProject({ path: dir('here'), buckets: casedCounts(), totalBuilds: 15 }));
  assert.deepEqual(...kept(here));
  // Its total is at least its largest bucket (live/saved-project.js), here a full count.
  assert.equal(here.totalBuilds, Number.MAX_SAFE_INTEGER);
  // No path tells no two names apart or together; the folder the project then gets decides. It
  // counted no build without a path, so two casings may be two records of the same builds: the
  // larger stays, by adoption and by recovery alike.
  const larger = (project) => [Object.entries(project.buckets), namesIgnoreCase(project) ? KEPT_LARGER : KEPT_APART];
  const pathless = restoreProject(model, 'pathless', savedProject({ name: 'pathless', buckets: casedCounts() }));
  assert.deepEqual(Object.entries(pathless.buckets), KEPT_APART);
  adoptProjectPath(model, pathless, dir('adopted'));
  assert.deepEqual(...larger(pathless));
  const recovered = restoreProject(model, 'recovered', savedProject({ name: 'recovered', buckets: casedCounts() }));
  remapProjectPath(model, 'recovered', dir('recovered'));
  assert.deepEqual(...larger(recovered));
  // A saved project with no path of its own that an override gives a folder.
  model.pathOverrides.overridden = dir('overridden');
  assert.deepEqual(...larger(restoreProject(model, 'overridden', savedProject({ buckets: casedCounts() }))));
  // Counted under a POSIX path, on another machine, and recovered to a folder here.
  const moved = restoreProject(model, 'moved', savedProject({ path: '/work/elsewhere', buckets: casedCounts() }));
  assert.deepEqual([moved.path, Object.entries(moved.buckets)], ['/work/elsewhere', KEPT_APART]);
  remapProjectPath(model, 'moved', dir('moved'));
  assert.deepEqual(...kept(moved));
  // Buckets that are no object count nothing.
  ['text', [3, 4], null, 7].forEach((odd, i) => {
    assert.deepEqual(restoreProject(model, 'odd' + i, savedProject({ path: dir('odd' + i), buckets: odd })).buckets, {}, String(odd));
  });
  // The state file the recovery wrote holds whole counts only: no "46", and no null for an Infinity.
  const written = Object.values(readState(file).projects).flatMap((project) => Object.values(project.buckets));
  assert.deepEqual([written.length > 0, written.filter((count) => !Number.isSafeInteger(count))], [true, []]);
});

test('live projects: a total or a time a state file holds is made a whole count', (t) => {
  const { model, dir } = newModel(t);
  // 1e400 reads as Infinity.
  const saved = () => JSON.parse('{ "totalBuilds": "9", "firstSeen": "soon", "lastActivity": 1e400 }');
  const odd = restoreProject(model, 'odd', savedProject({ path: dir('odd'), ...saved() }));
  assert.deepEqual([odd.totalBuilds, odd.lastActivity, typeof odd.firstSeen, odd.firstSeen > 0], [0, 0, 'number', true]);
  const here = restoreProject(model, 'here', savedProject({ path: dir('here'), ...saved(), totalBuilds: 9.5, firstSeen: 1700000000000.4 }));
  assert.deepEqual([here.totalBuilds, here.firstSeen, here.lastActivity], [9, 1700000000000, 1700000000000]);
});

test('live projects: a state file with entries that are not project records starts the app with the good ones', (t) => {
  // A file from before version 2 (its paths come from pathIds, through migrate) and one of today.
  const world = createWorld(t);
  for (const version of [undefined, 2]) {
    const statePath = path.join(world.root, 'state-' + version, 'universe-state.json');
    fs.mkdirSync(path.join(world.root, 'workspace', 'kept'), { recursive: true });
    const kept = realPathOf(path.join(world.root, 'workspace', 'kept'));
    const keyOf = (...parts) => canonicalProjectPath(path.join(world.root, ...parts));
    const projects = JSON.parse(`{
      "a": null, "b": 5, "c": ["src"], "d": "demo", "e": true,
      "good": { "name": "kept by name", "totalBuilds": 3, "buckets": { "src": 3 } },
      "numbered": { "name": 42 }, "listed": { "name": ["x"] }, "nested": { "name": { "toString": "x" } },
      "pathed": { "path": 7, "name": "seven" }
    }`);
    const state = { version, projects, pathIds: Object.fromEntries(['a', 'b', 'c', 'good'].map((id) => [keyOf('gone', id), id])) };
    if (version) projects.here = { path: kept, name: 'ignored for a folder' };
    else state.pathIds[keyOf('workspace', 'kept')] = 'pathed'; // the folder of an entry whose own path is not a string
    writeState(statePath, state);

    const { tracker } = world.live({ statePath });
    const shown = projectsById(tracker);
    const names = Object.fromEntries([...shown].map(([id, project]) => [id, project.name]));
    assert.deepEqual(names, version
      ? { good: 'kept by name', numbered: 'numbered', listed: 'listed', nested: 'nested', pathed: 'seven', here: 'kept' }
      : { good: 'good', numbered: 'numbered', listed: 'listed', nested: 'nested', pathed: 'kept' },
    `version ${version}: every name the renderer gets is a string`);
    assert.deepEqual([shown.get('good').totalBuilds, shown.get('good').planets, shown.get('pathed').path], [3, ['src'], version ? null : kept]);
    assert.deepEqual(Object.keys(readState(statePath + '.bak').projects).length, version ? 11 : 10, 'the file it started from is kept as the backup');
  }
});

test('live projects: a path Windows reads as another one makes no project, and a remembered one is missing', WINDOWS_ONLY, (t) => {
  const { dotted } = windowsRenamed(t);
  const { model } = newModel(t);
  assert.deepEqual([ensureProjectForPath(model, dotted, null, 1, 0), ensureProjectForPath(model, path.join(dotted, 'src'), null, 1, 0)], [null, null]);
  model.projects.set('kept', record('kept', dotted, true));
  refreshProjectExistence(model);
  assert.equal(model.projects.get('kept').exists, false);
});

test('live projects: a root that is, or sits under, a link to a share is missing and never stat\'d; a link to a local folder is found', (t) => {
  const base = tempDir(t, 'au-live-links-');
  const shared = path.join(base, 'share-link');
  fakeLinks(t, { [shared]: SHARE });
  fs.mkdirSync(path.join(base, 'real'));
  linkTo(path.join(base, 'real'), path.join(base, 'local-link'));
  const stat = watchPaths(t, fs, 'statSync');
  const { model } = newModel(t);
  const present = [shared, path.join(shared, 'proj'), path.join(base, 'local-link')]
    .map((p) => ensureProjectForPath(model, p, null, 1, 0).exists);
  refreshProjectExistence(model);
  assert.deepEqual(present, [false, false, true]);
  assert.deepEqual(under(stat, shared), [], 'nothing past the link is stat\'d');
  assert.equal(followRoot(path.join(shared, 'proj')), 'refused', 'refused for the link, not found missing');
});

test('live projects: a scan looks at each folder along its project roots once', (t) => {
  const w = createWorld(t);
  const parent = path.join(w.root, 'workspace');
  for (const name of ['a', 'b', 'c']) {
    fs.mkdirSync(path.join(parent, name));
    appendJsonl(w.claudeFile(`slug-${name}`), [claude.prompt(path.join(parent, name), T0)], T0);
  }
  const { tracker } = w.live();
  tracker.scan(true);
  const looked = watchPaths(t, fs, 'lstatSync');
  tracker.scan(false);
  assert.deepEqual([...projectsById(tracker).values()].filter((p) => p.exists).map((p) => path.basename(p.path)).sort(), ['a', 'b', 'c']);
  assert.equal(looked.filter((p) => p === parent).length, 1);
});

test('live projects: a transcript that creates a project confirms the folder a kept mark holds for it, for Codex and Claude alike', async (t) => {
  for (const named of [false, true]) {
    await t.test(named ? 'a mark naming the folder' : 'a mark naming none', (st) => {
      const w = createWorld(st);
      const coded = path.join(w.root, 'coded');
      fs.mkdirSync(coded);
      // Marks for ids the state file keeps no project for, so none is restored to hold them.
      writeState(w.statePath, { version: 2, projects: {}, pathIds: { [canonicalProjectPath(coded)]: 'coded' },
        unconfirmedPaths: named ? { coded, [SLUG]: w.projectDir } : { coded: null, [SLUG]: null } });
      appendJsonl(w.codexFile(), [codex.meta(T0 - MIN, CODEX_SESSION, coded)], T0 - MIN);
      appendJsonl(w.claudeFile(), [claude.prompt(w.projectDir, T0 - MIN)], T0 - MIN);
      const { tracker } = w.live();
      tracker.scan(false);
      const shown = ['coded', SLUG].map((id) => [tracker.model.projects.get(id).path, tracker.model.projects.get(id).exists]);
      assert.deepEqual([shown, { ...tracker.model.unconfirmedPaths }], [[[coded, true], [w.projectDir, true]], {}]);
    });
  }
});
