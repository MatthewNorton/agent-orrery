'use strict';

// Projects outlive their transcripts: universe-state.json brings them back, keeps them, and
// survives a bad write.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadState } = require('../src/main/live/state-file');
const { canonicalProjectPath, pathFromKey } = require('../src/main/provider-adapters');
const { createWorld, readState, writeState } = require('./support/transcripts');
const { SHARE, fakeLinks, mountAtSrv, under, virtualDisk, watchPaths } = require('./support/fake-links');
const { setPlatform, tempDir } = require('./support/main-wiring');

test('a version 1 file with no transcripts left still yields its projects, folder casing restored', (t) => {
  const w = createWorld(t);
  const projectDir = path.join(w.root, 'Demo-App');
  fs.mkdirSync(projectDir);
  writeState(w.statePath, {
    projects: {
      'demo-app': { buckets: { src: 4, docs: 1 }, totalBuilds: 5, firstSeen: 1000 },
      'gone:1': { buckets: { lib: 2 }, totalBuilds: 2, firstSeen: 2000 },
    },
    pathIds: {
      [canonicalProjectPath(projectDir)]: 'demo-app',
      [canonicalProjectPath(path.join(w.root, 'no', 'such', 'folder'))]: 'gone:1',
    },
  });
  const { tracker } = w.live();
  tracker.start();
  const projects = tracker.snapshot().projects;
  assert.deepEqual(projects.map((p) => p.id).sort(), ['demo-app', 'gone:1']);
  const demo = projects.find((p) => p.id === 'demo-app');
  assert.equal(demo.exists, true);
  assert.equal(demo.name, 'Demo-App');
  assert.equal(demo.totalBuilds, 5);
  assert.deepEqual(demo.planets.sort(), ['docs', 'src']);
  const gone = projects.find((p) => p.id === 'gone:1');
  assert.equal(gone.exists, false);
  assert.equal(gone.name, 'folder');
  assert.equal(gone.lastActivity, 2000);

  assert.ok(tracker.saveState(true));
  const saved = readState(w.statePath);
  assert.equal(saved.version, 2);
  assert.equal(saved.projects['demo-app'].name, 'Demo-App');
  assert.equal(path.basename(saved.projects['demo-app'].path), 'Demo-App');
  assert.equal(saved.projects['gone:1'].lastActivity, 2000);
});

test('migration never touches a UNC or device path from a state file key', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, {
    projects: { share: { totalBuilds: 1 }, device: { totalBuilds: 1 }, local: { totalBuilds: 1 } },
    pathIds: { 'win://evil/share/x': 'share', 'win:\\\\?\\c:/x': 'device', 'win:c:/no/such/dir': 'local' },
  });
  const state = loadState(w.statePath);
  assert.equal(state.projects.share.path, undefined);
  assert.equal(state.projects.device.path, undefined);
  assert.equal(path.win32.normalize(String(state.projects.local.path)), 'c:\\no\\such\\dir');
});

test('migration never realpaths a state file key whose path holds a link to a share', (t) => {
  const w = createWorld(t);
  const key = canonicalProjectPath(path.join(tempDir(t, 'au-migrate-links-'), 'share-link', 'proj'));
  // The link where the migration reads the path, as the key spells it: in lower case on Windows.
  const proj = String(pathFromKey(key));
  const shared = path.dirname(proj);
  fakeLinks(t, { [shared]: SHARE });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  writeState(w.statePath, { projects: { linked: { totalBuilds: 1 } }, pathIds: { [key]: 'linked' } });
  assert.equal(loadState(w.statePath).projects.linked.path, proj, 'the path as the key spells it');
  assert.deepEqual(under(asked, shared), []);
});

test('migration never realpaths a state file key whose walk ends at no folder, though the kernel would reach one', (t) => {
  const w = createWorld(t);
  const key = canonicalProjectPath(path.join(tempDir(t, 'au-migrate-gone-'), 'proj'));
  const proj = String(pathFromKey(key));
  fs.mkdirSync(proj);
  fakeLinks(t, { [proj]: `${proj}-gone` });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  writeState(w.statePath, { projects: { kept: { totalBuilds: 1 } }, pathIds: { [key]: 'kept' } });
  assert.equal(loadState(w.statePath).projects.kept.path, proj, 'the path as the key spells it');
  assert.deepEqual(under(asked, proj), []);
});

test('migration keeps a key as it is spelled when its folder\'s real path is a network path', (t) => {
  const w = createWorld(t);
  const key = canonicalProjectPath(fs.mkdtempSync(path.join(tempDir(t, 'au-migrate-mapped-'), 'Mapped-')));
  const proj = String(pathFromKey(key));
  const real = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (p === proj ? `${SHARE}${path.sep}mapped` : real(p, ...rest)));
  writeState(w.statePath, { projects: { mapped: { totalBuilds: 1 } }, pathIds: { [key]: 'mapped' } });
  assert.equal(loadState(w.statePath).projects.mapped.path, proj);
});

test('migration keeps a key as it is spelled when its folder\'s real path is one the key rule would change', (t) => {
  const w = createWorld(t);
  setPlatform(t, 'linux');
  // A POSIX disk under /srv: the key's folder's real path is `/srv/real `, whose key is `/srv/real`.
  mountAtSrv(t, virtualDisk({}, { real: { '/srv/kept': '/srv/real ', '/srv/moved': '/srv/real' } }));
  writeState(w.statePath, { projects: { kept: { totalBuilds: 1 }, moved: { totalBuilds: 1 } }, pathIds: { 'posix:/srv/kept': 'kept', 'posix:/srv/moved': 'moved' } });
  const { projects } = loadState(w.statePath);
  assert.deepEqual([projects.kept.path, projects.moved.path], ['/srv/kept', '/srv/real']);
});

test('a remembered path the rule now refuses gives the project no path, and stays in the file on save', (t) => {
  const w = createWorld(t);
  const asked = watchPaths(t, fs, 'lstatSync');
  writeState(w.statePath, { projects: { far: { path: '/net/host/proj', totalBuilds: 2 }, gone: { totalBuilds: 1 } } });
  const { tracker } = w.live();
  tracker.start();
  assert.ok(tracker.saveState(true));
  const saved = readState(w.statePath).projects;
  assert.deepEqual([tracker.projects.get('far').path, saved.far.path, saved.gone.path], [null, '/net/host/proj', null]);
  assert.deepEqual(asked.filter((p) => p.startsWith('/net')), []);
});

test('loading keeps the file it found as the backup for the whole run', (t) => {
  const w = createWorld(t);
  writeState(w.statePath, { version: 2, projects: { kept: { totalBuilds: 3, firstSeen: 1 } } });
  const { tracker } = w.live();
  tracker.start();
  assert.ok(tracker.saveState(true));
  assert.ok(tracker.saveState(true));
  const backup = readState(w.statePath + '.bak');
  assert.deepEqual(backup.projects, { kept: { totalBuilds: 3, firstSeen: 1 } });
  assert.equal(readState(w.statePath).projects.kept.totalBuilds, 3);
});

test('an unreadable file falls back to its backup; a missing one starts empty', (t) => {
  const w = createWorld(t);
  writeState(w.statePath + '.bak', { version: 2, projects: { fromBackup: { totalBuilds: 1 } } });
  fs.writeFileSync(w.statePath, '{"projects": {');
  assert.deepEqual(Object.keys(loadState(w.statePath).projects), ['fromBackup']);
  assert.deepEqual(loadState(path.join(w.root, 'none.json')), { version: 2, projects: {} });
});

test('restoring remembered projects looks at each folder along their roots once', (t) => {
  const w = createWorld(t);
  const parent = path.join(w.root, 'workspace');
  const projects = {};
  for (const name of ['a', 'b', 'c']) {
    fs.mkdirSync(path.join(parent, name), { recursive: true });
    projects[name] = { path: path.join(parent, name), totalBuilds: 1, firstSeen: 1 };
  }
  writeState(w.statePath, { version: 2, projects });
  const looked = watchPaths(t, fs, 'lstatSync');
  w.live();
  assert.equal(looked.filter((p) => p === parent).length, 1);
});
