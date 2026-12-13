'use strict';

// src/main/live/project-edits.js: a missing project pointed at the folder it moved to. Forgetting
// one is test/live-forgotten.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { remapProjectPath } = require('../src/main/live/project-edits');
const { newModel, record } = require('./support/live-model');
const { readState } = require('./support/transcripts');
const { SHARE, fakeLinks, mountAtSrv, under, virtualDisk, watchPaths } = require('./support/fake-links');
const { setPlatform, tempDir } = require('./support/main-wiring');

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
  const { model, take, dir } = newModel(t, { statePath: (root) => {
    fs.writeFileSync(path.join(root, 'blocker'), 'x');
    return path.join(root, 'blocker', 'universe-state.json');
  } });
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
