'use strict';

// src/main/live/project-edits.js: a missing project pointed at the folder it moved to, a folder
// put on the map by hand, and projects forgotten together. How a forgotten project stays away
// and comes back is test/live-forgotten.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { remapProjectPath, addProjectFolders, forgetProjects } = require('../src/main/live/project-edits');
const { ensureProjectForPath, leadPathKey } = require('../src/main/live/projects');
const { serializeState } = require('../src/main/live/state-file');
const { canonicalProjectPath } = require('../src/main/provider-adapters');
const { hex8 } = require('../src/main/shared/hash');
const { newModel, record } = require('./support/live-model');
const { SHARE, fakeLinks, mountAtSrv, under, virtualDisk, watchPaths } = require('./support/fake-links');
const { realPathOf, setPlatform, tempDir } = require('./support/main-wiring');
const {
  CODEX_SESSION, MIN, T0, appendJsonl, claude, codex, createWorld, readState,
} = require('./support/transcripts');

// A folder and a junction to it, outside the model's temp folder: tempDir removes links first,
// never through them.
function linked(t) {
  const dir = tempDir(t, 'au-live-link-');
  const target = path.join(dir, 'target');
  const link = path.join(dir, 'link');
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, 'junction');
  return { target: realPathOf(target), link, linkKey: canonicalProjectPath(link) };
}

// A state file under a plain file, so every save fails.
const blocked = (root) => {
  fs.writeFileSync(path.join(root, 'blocker'), 'x');
  return path.join(root, 'blocker', 'universe-state.json');
};

test('live projects: remapProjectPath refuses with a code, then recovers and saves the new path', (t) => {
  const { root, file, model, take, dir } = newModel(t);
  const moved = dir('moved');
  const here = dir('here');
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  model.projects.set('here', record('here', here, true));
  const code = (id, next) => {
    try { remapProjectPath(model, id, next); return 'OK'; } catch (error) { return error.code; }
  };

  assert.deepEqual([
    code('nope', moved), code('here', moved), code('missing', 'relative/dir'),
    code('missing', path.join(root, 'absent')), code('missing', path.join(root, 'file.txt')), code('missing', here),
  ], ['NOT_FOUND', 'NOT_MISSING', 'INVALID', 'NOT_FOUND', 'INVALID', 'IN_USE']);
  assert.deepEqual(take(), []);

  const real = path.normalize(fs.realpathSync.native(moved));
  const visible = remapProjectPath(model, 'missing', moved);
  assert.deepEqual([visible.path, visible.name, visible.exists], [real, 'moved', true]);
  assert.deepEqual(take(), [['project-updated', 'missing'], ['feed', 'Project path recovered: moved']]);
  assert.equal(readState(file).pathOverrides.missing, real);
  assert.equal(code('missing', moved), 'NOT_MISSING');
});

test('live projects: remapProjectPath rolls everything back when the state file cannot be saved', (t) => {
  const { model, take, dir } = newModel(t, { statePath: blocked });
  const moved = dir('moved');
  const gone = path.join(path.dirname(moved), 'gone');
  const buckets = { Docs: 5, docs: 7 };
  model.projects.set('missing', { ...record('missing', gone, false), buckets });

  assert.throws(() => remapProjectPath(model, 'missing', moved), { code: 'FAILED' });
  const project = model.projects.get('missing');
  assert.deepEqual([project.path, project.name, project.exists], [gone, 'gone', false]);
  assert.equal(project.buckets, buckets, 'the counts as they were');
  assert.deepEqual(Object.entries(buckets), [['Docs', 5], ['docs', 7]]);
  assert.deepEqual([{ ...model.pathOverrides }, model.projectPathIndex.size, { ...model.pathIds }], [{}, 0, {}]);
  assert.deepEqual(take(), []);
});

test('live projects: remapProjectPath refuses a chosen folder whose path holds a link to a share before realpath opens it', (t) => {
  const { root, model } = newModel(t);
  const shared = path.join(tempDir(t, 'au-remap-links-'), 'share-link');
  fakeLinks(t, { [shared]: SHARE });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  for (const p of [shared, path.join(shared, 'proj')]) {
    assert.throws(() => remapProjectPath(model, 'missing', p), { code: 'INVALID' }, p);
  }
  assert.deepEqual(under(asked, shared), []);
});

test('live projects: remapProjectPath never realpaths a chosen folder whose walk ends at no folder', (t) => {
  const { root, model, dir } = newModel(t);
  const chosen = dir('chosen');
  fakeLinks(t, { [chosen]: `${chosen}-gone` });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  assert.throws(() => remapProjectPath(model, 'missing', chosen), { code: 'NOT_FOUND' });
  assert.deepEqual(under(asked, chosen), []);
});

test('live projects: remapProjectPath looks at each folder along the other projects\' roots once', (t) => {
  const { root, model, dir } = newModel(t);
  const others = path.join(root, 'others');
  for (const name of ['a', 'b', 'c']) model.projects.set(name, record(name, dir(path.join('others', name)), true));
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  const moved = dir('moved');
  const looked = watchPaths(t, fs, 'lstatSync');
  remapProjectPath(model, 'missing', moved);
  assert.equal(looked.filter((p) => p === others).length, 1);
});

test('live projects: remapProjectPath finds no chosen folder under a folder it cannot read, or one realpath cannot read, in one walk', (t) => {
  const { root, model, dir, take } = newModel(t);
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  const locked = dir('locked');
  const chosen = dir(path.join('locked', 'proj'));
  const lstat = fs.lstatSync;
  let looks = 0;
  t.mock.method(fs, 'lstatSync', function (p, ...rest) {
    if (p === locked && ++looks) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return lstat.call(this, p, ...rest);
  });
  assert.throws(() => remapProjectPath(model, 'missing', chosen), { code: 'NOT_FOUND' });
  assert.equal(looks, 1, 'the walk says why; no second walk picks the code');
  const other = dir('other');
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => {
    if (p === other) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return native(p, ...rest);
  });
  assert.throws(() => remapProjectPath(model, 'missing', other), { code: 'NOT_FOUND' });
  assert.deepEqual(take(), []);
});

test('live projects: remapProjectPath refuses a chosen folder whose real path is a network path, and opens nothing there', (t) => {
  const { root, model, dir, take } = newModel(t);
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  const mapped = dir('mapped');
  const real = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (p === mapped ? `${SHARE}${path.sep}mapped` : real(p, ...rest)));
  // A stat of the share is recorded and refused here, so no test run reaches a network.
  const stat = fs.statSync;
  const asked = [];
  t.mock.method(fs, 'statSync', (p, ...rest) => {
    if (!String(p).startsWith(SHARE)) return stat(p, ...rest);
    asked.push(String(p));
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  });
  assert.throws(() => remapProjectPath(model, 'missing', mapped), { code: 'INVALID' });
  assert.deepEqual([asked, take()], [[], []]);
});

test('live projects: remapProjectPath refuses a folder an unconfirmed project holds in another letter case, on every host', (t) => {
  setPlatform(t, 'linux');
  mountAtSrv(t, virtualDisk());
  const { model } = newModel(t);
  model.projects.set('lost', record('lost', '/srv/lost', false));
  model.projects.set('held', record('held', '/srv/Proj', false));
  model.unconfirmedPaths.held = '/srv/Proj';
  // A confirmed holder is compared by its real path, which tells the two apart on this disk.
  model.projects.set('other', record('other', '/srv/Other', true));
  assert.throws(() => remapProjectPath(model, 'lost', '/srv/proj'), { code: 'IN_USE' });
  assert.equal(remapProjectPath(model, 'lost', '/srv/other').path, '/srv/other');
});

test('live projects: remapProjectPath refuses a folder whose real name ends in a space, which its key takes for its sibling', (t) => {
  setPlatform(t, 'linux');
  // A POSIX disk under /srv: the chosen folder's real path is `/srv/proj `.
  mountAtSrv(t, virtualDisk({}, { real: { '/srv/chosen': '/srv/proj ' } }));
  const { model, take } = newModel(t);
  model.projects.set('lost', record('lost', '/srv/lost', false));
  assert.throws(() => remapProjectPath(model, 'lost', '/srv/chosen'), { code: 'INVALID' });
  assert.deepEqual([model.projects.get('lost').path, take()], ['/srv/lost', []]);
});

test('live projects: addProjectFolders adds the folders in one save and passes over the ones it cannot take', (t) => {
  const { root, file, model, take, dir } = newModel(t);
  const [one, two, here, legacy] = ['one', 'two', 'here', 'legacy'].map(dir);
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  model.projects.set('here', record('here', here, true));
  // On the map for a folder it no longer has: the folder's key still leads to it.
  model.projects.set('moved', record('moved', path.join(root, 'moved-away'), false));
  model.pathIds[canonicalProjectPath(realPathOf(legacy))] = 'moved';
  const saves = t.mock.method(fs, 'renameSync');

  const picks = ['relative/dir', 42, path.join(root, 'absent'), path.join(root, 'file.txt'), here, legacy, one, two, one];
  const { added, skipped } = addProjectFolders(model, picks, 5_000);
  const idOf = (folder) => `project:${hex8(canonicalProjectPath(realPathOf(folder)))}`;
  assert.deepEqual(added.map((p) => [p.id, p.path, p.name, p.exists, p.lastActivity, p.firstSeen]), [
    [idOf(one), realPathOf(one), 'one', true, 5_000, 5_000], [idOf(two), realPathOf(two), 'two', true, 5_000, 5_000],
  ]);
  assert.deepEqual(skipped.map((skip) => [skip.name, skip.code]), [
    ['dir', 'INVALID'], ['42', 'INVALID'], ['absent', 'NOT_FOUND'], ['file.txt', 'INVALID'],
    ['here', 'IN_USE'], ['legacy', 'IN_USE'], ['one', 'IN_USE'],
  ]);
  assert.equal(saves.mock.callCount(), 1, 'one save for the whole pick');
  assert.deepEqual(take(), [
    ['project-added', idOf(one)], ['feed', 'Project added: one'], ['project-added', idOf(two)], ['feed', 'Project added: two'],
  ]);
  const saved = readState(file);
  for (const id of [idOf(one), idOf(two)]) assert.deepEqual(saved.projects[id], serializeState(model).projects[id], 'saved as the model made it');
  assert.deepEqual([saved.projects[idOf(one)].path, saved.pathIds[canonicalProjectPath(realPathOf(two))]], [realPathOf(one), idOf(two)]);
  assert.deepEqual(addProjectFolders(model, [one]).skipped.map((skip) => skip.code), ['IN_USE'], 'once on the map');
  assert.equal(saves.mock.callCount(), 1, 'nothing to add, nothing saved');
});

test('live projects: a project on the map with no folder takes the folder added for it', (t) => {
  const { file, model, take, dir } = newModel(t);
  const legacy = realPathOf(dir('legacy'));
  // A Claude project whose transcripts never named a folder goes by the folder's legacy slug.
  const slug = legacy.replace(/[^A-Za-z0-9]/g, '-');
  model.projects.set(slug, { ...record(slug, null, false), totalBuilds: 3, buckets: { src: 3 } });

  const { added, skipped, joined } = addProjectFolders(model, [legacy], 5_000);
  assert.deepEqual([added.map((p) => [p.id, p.path, p.name, p.exists, p.totalBuilds]), skipped], [[[slug, legacy, 'legacy', true, 3]], []]);
  assert.deepEqual(joined, [{ projectId: slug, name: slug }], 'named as it went by before it took the folder');
  assert.deepEqual(take(), [['project-updated', slug], ['feed', 'Project folder added: legacy']]);
  assert.deepEqual([readState(file).projects[slug].path, readState(file).pathIds[canonicalProjectPath(legacy)]], [legacy, slug]);
  assert.deepEqual(addProjectFolders(model, [legacy]).skipped.map((skip) => skip.code), ['IN_USE'], 'it has a folder now');
});

test('live projects: a project with no folder named for the link a folder is added through takes it', (t) => {
  const { model, take } = newModel(t);
  const { target, link } = linked(t);
  // Claude Code ran through the link, so its folder name for the project is the link's.
  const slug = link.replace(/[^A-Za-z0-9]/g, '-');
  model.projects.set(slug, { ...record(slug, null, false), totalBuilds: 3, buckets: { src: 3 } });

  const { added, joined } = addProjectFolders(model, [link], 5_000);
  assert.deepEqual(added.map((p) => [p.id, p.path, p.totalBuilds]), [[slug, target, 3]], 'no second system beside it');
  assert.deepEqual(joined, [{ projectId: slug, name: slug }]);
  assert.deepEqual(take(), [['project-updated', slug], ['feed', 'Project folder added: target']]);
});

test('live projects: addProjectFolders passes over a code it does not know as FAILED', (t) => {
  const { model, dir } = newModel(t);
  const get = model.projects.get;
  let thrown = false;
  t.mock.method(model.projects, 'get', function (id) {
    if (!thrown) { thrown = true; throw Object.assign(new Error('denied'), { code: 'EPERM' }); }
    return get.call(this, id);
  });
  const { added, skipped } = addProjectFolders(model, [dir('one'), dir('two')], 5_000);
  assert.deepEqual([added.map((p) => p.name), skipped.map((skip) => [skip.name, skip.code])], [['two'], [['one', 'FAILED']]]);
});

test('live projects: no two picks lead one path, so a failed save leaves none led', (t) => {
  const { link, linkKey } = linked(t);
  const other = realPathOf(tempDir(t, 'au-live-other-'));
  // A second spelling of the link that leads to another folder, as `Link` and `LINK` can in a
  // case-sensitive Windows folder, whose key folds them together.
  const spelled = link + path.sep;
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (p === spelled ? Buffer.from(other) : native(p, ...rest)));
  assert.equal(canonicalProjectPath(spelled), linkKey);

  const { model } = newModel(t);
  const { added, skipped } = addProjectFolders(model, [link, spelled], 5_000);
  assert.deepEqual([added.length, skipped.map((skip) => skip.code)], [1, ['IN_USE']]);
  assert.equal(model.pathIds[linkKey], added[0].id);

  const blockedModel = newModel(t, { statePath: blocked }).model;
  assert.throws(() => addProjectFolders(blockedModel, [link, spelled], 5_000), { code: 'FAILED' });
  assert.deepEqual([{ ...blockedModel.pathIds }, [...blockedModel.projectPathIndex]], [{}, []]);
});

test('live projects: Add and Locate refuse a link whose path an unconfirmed project holds in another letter case', (t) => {
  const { model, root } = newModel(t);
  const { link } = linked(t);
  // A backup gave `held` the link's own path, spelled in capitals, and nothing has confirmed it.
  const spelled = path.join(path.dirname(link), 'LINK');
  model.projects.set('held', record('held', spelled, false));
  model.unconfirmedPaths.held = spelled;
  model.projects.set('lost', record('lost', path.join(root, 'gone'), false));
  assert.deepEqual(addProjectFolders(model, [link], 5_000).skipped.map((skip) => skip.code), ['IN_USE']);
  assert.throws(() => remapProjectPath(model, 'lost', link), { code: 'IN_USE' });
});

test('live projects: a folder added through a link is the project agents working through the link join', (t) => {
  const { file, model, take } = newModel(t);
  const { target, link, linkKey } = linked(t);

  const [added] = addProjectFolders(model, [link], 5_000).added;
  assert.deepEqual([added.path, added.name], [target, 'target'], 'kept by its real path');
  assert.deepEqual(readState(file).pathIds, { [canonicalProjectPath(target)]: added.id, [linkKey]: added.id });
  take();
  assert.equal(ensureProjectForPath(model, link, null, 6_000), model.projects.get(added.id), 'no second system');
  assert.deepEqual(take(), []);
  assert.deepEqual(addProjectFolders(model, [target, link]).skipped.map((skip) => skip.code), ['IN_USE', 'IN_USE']);
});

test('live projects: Locate through a link leads the link to the project too, and gives it back when the save fails', (t) => {
  const { file, model, root } = newModel(t);
  const { target, link, linkKey } = linked(t);
  model.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  model.projects.set('other', record('other', path.join(root, 'elsewhere'), false));
  model.pathIds[linkKey] = 'other';
  assert.throws(() => remapProjectPath(model, 'missing', link), { code: 'IN_USE' }, 'the link leads to another project');

  delete model.pathIds[linkKey];
  assert.equal(remapProjectPath(model, 'missing', link).path, target);
  assert.deepEqual([model.pathIds[linkKey], readState(file).pathIds[linkKey]], ['missing', 'missing']);
  assert.equal(ensureProjectForPath(model, link, null, 6_000).id, 'missing');

  const blockedModel = newModel(t, { statePath: blocked }).model;
  blockedModel.projects.set('missing', record('missing', path.join(root, 'gone'), false));
  assert.throws(() => remapProjectPath(blockedModel, 'missing', link), { code: 'FAILED' });
  assert.deepEqual([{ ...blockedModel.pathIds }, blockedModel.projectPathIndex.size], [{}, 0]);
});

test("live projects: a forgotten project's folder comes back under its id and is no longer forgotten", (t) => {
  const { file, model, take, dir } = newModel(t);
  const demo = realPathOf(dir('demo'));
  model.projects.set('old', { ...record('old', demo, true), totalBuilds: 4, buckets: { src: 4 } });
  leadPathKey(model, canonicalProjectPath(demo), 'old');
  forgetProjects(model, ['old'], 1_000);
  model.forgottenSlugs.set('C--demo', 'old');

  const [back] = addProjectFolders(model, [demo], 2_000).added;
  assert.deepEqual([back.id, back.totalBuilds], ['old', 0], 'a new system: the old build history stays forgotten');
  assert.deepEqual([{ ...model.forgotten }, model.forgottenSlugs.size], [{}, 0]);
  assert.deepEqual(readState(file).forgotten, {});
  assert.deepEqual(take(), [['project-added', 'old'], ['feed', 'Project added: demo']]);
});

test('live projects: addProjectFolders changes nothing when the state file cannot be saved', (t) => {
  const { model, take, dir } = newModel(t, { statePath: blocked });
  const demo = realPathOf(dir('demo'));
  const fresh = realPathOf(dir('fresh'));
  const key = canonicalProjectPath(demo);
  model.forgotten.old = { at: 1_000, path: demo };
  model.pathIds[key] = 'old';
  model.projectPathIndex.set(key, 'old');
  model.forgottenSlugs.set('C--demo', 'old');
  const legacy = realPathOf(dir('legacy'));
  const slug = legacy.replace(/[^A-Za-z0-9]/g, '-');
  model.projects.set(slug, record(slug, null, false));
  const { link, linkKey } = linked(t);
  const sequence = model.eventSequence;

  assert.throws(() => addProjectFolders(model, [demo, fresh, legacy, link], 2_000), { code: 'FAILED' });
  const pathless = model.projects.get(slug);
  assert.deepEqual([
    [...model.projects.keys()], [pathless.path, pathless.name, pathless.exists], [...model.projectPathIndex], { ...model.pathIds },
    { ...model.forgotten }, [...model.forgottenSlugs], model.eventSequence, linkKey in model.pathIds,
  ], [
    [slug], [null, slug, false], [[key, 'old']], { [key]: 'old' },
    { old: { at: 1_000, path: demo } }, [['C--demo', 'old']], sequence, false,
  ]);
  assert.deepEqual(take(), []);
});

test('live projects: forgetProjects forgets all of them in one save, or none', (t) => {
  const { file, model, dir } = newModel(t);
  for (const id of ['a', 'b', 'c']) model.projects.set(id, record(id, dir(id), false));
  model.ships.set('ship-1', { id: 'ship-1', project: 'c' });

  assert.throws(() => forgetProjects(model, ['a', 'c']), { code: 'ACTIVE' });
  assert.throws(() => forgetProjects(model, ['a', 'nope']), { code: 'NOT_FOUND' });
  assert.deepEqual([[...model.projects.keys()], fs.existsSync(file)], [['a', 'b', 'c'], false], 'nothing changed');

  forgetProjects(model, ['a', 'b', 'a'], 3_000);
  assert.deepEqual([...model.projects.keys()], ['c']);
  const saved = readState(file);
  assert.deepEqual([Object.keys(saved.projects), Object.keys(saved.forgotten).sort()], [['c'], ['a', 'b']]);
  assert.deepEqual([saved.forgotten.a.at, saved.forgotten.b.at], [3_000, 3_000]);
});

test('an added folder is the system that agents working there later join', (t) => {
  const w = createWorld(t);
  const folder = realPathOf(w.projectDir);
  const { tracker } = w.live();
  tracker.scan(true);
  const [added] = tracker.addProjectFolders([folder]).added;

  w.clock.set(T0 + MIN);
  appendJsonl(w.claudeFile(), [claude.prompt(folder, T0 + MIN)], T0 + MIN);
  appendJsonl(w.codexFile(), [codex.meta(T0 + MIN, CODEX_SESSION, folder)], T0 + MIN);
  tracker.scan(false);
  assert.deepEqual(tracker.snapshot().projects.map((project) => project.id), [added.id]);
});

test('a folder added through a link is the system that agents working through the link join', (t) => {
  const w = createWorld(t);
  const dir = tempDir(t, 'au-live-link-');
  const link = path.join(dir, 'demo');
  fs.symlinkSync(w.projectDir, link, 'junction');
  const { tracker } = w.live();
  tracker.scan(true);
  const [added] = tracker.addProjectFolders([link]).added;
  assert.equal(added.path, realPathOf(w.projectDir));

  w.clock.set(T0 + MIN);
  // Claude names a transcript folder for the working folder it reports.
  appendJsonl(w.claudeFile(link.replace(/[^A-Za-z0-9]/g, '-')), [claude.prompt(link, T0 + MIN)], T0 + MIN);
  appendJsonl(w.codexFile(), [codex.meta(T0 + MIN, CODEX_SESSION, link)], T0 + MIN);
  tracker.scan(false);
  assert.deepEqual(tracker.snapshot().projects.map((project) => project.id), [added.id]);
});
