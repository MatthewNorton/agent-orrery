'use strict';

// The folders a repository tracks paths in (tracked-folders.js): one that is a link must lead to
// a local folder before status runs, since git reads the files and the `.gitattributes` below it
// through the link. Links to a share are faked (fake-links.js); links to a local folder are
// junctions, which Windows makes without a privilege.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { checkTrackedFolders } = require('../src/main/vcs-status/tracked-folders');
const { MAX_LINKS } = require('../src/main/vcs-status/walk');
const { SHARE, fakeLinks, virtualDisk, watchPaths } = require('./support/fake-links');
const { NEEDS_GIT, collectorEnv, tempRepo, spawnSpy } = require('./support/git-fixtures');

const UNAVAILABLE = { ok: false, code: 'PROJECT_UNAVAILABLE' };
const ALL_RUNS = ['config', 'ls-files', 'status'];
const FILES = { 'top.txt': 't\n', 'docs/a.md': 'a\n', 'docs/.gitattributes': '*.md text\n', 'docs/deep/b.md': 'b\n' };

/** Reads `repo` with config and ls-files started for real, status too only when allowed. */
async function readWith(repo, allow = ['config', 'ls-files']) {
  const spy = spawnSpy(allow);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  const result = await collector.read(repo);
  return [result.ok || result, spy.subcommands()];
}

test('a tracked folder that is a link to a share, at any depth, gets no status run', NEEDS_GIT, async (t) => {
  for (const name of ['docs', 'docs/deep']) {
    const repo = tempRepo(t, FILES);
    await t.test(name, async (st) => {
      fakeLinks(st, { [path.join(repo, ...name.split('/'))]: SHARE });
      assert.deepEqual(await readWith(repo), [UNAVAILABLE, ['config', 'ls-files']]);
    });
  }
});

test('a tracked folder that is a link to a local folder passes: git reads through it', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t, FILES);
  const moved = path.join(path.dirname(repo), 'docs-elsewhere');
  fs.renameSync(path.join(repo, 'docs'), moved);
  // A junction on Windows needs no privilege; elsewhere the type is ignored.
  fs.symlinkSync(moved, path.join(repo, 'docs'), 'junction');
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  // A link to a share below the linked folder is refused as one in the repository would be: it is
  // faked at both spellings that reach it, through the junction and through its target.
  fakeLinks(t, { [path.join(repo, 'docs', 'deep')]: SHARE, [path.join(moved, 'deep')]: SHARE });
  assert.deepEqual(await readWith(repo), [UNAVAILABLE, ['config', 'ls-files']]);
});

test('the folders are looked at on every read, the kept list of them too', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t, FILES);
  const spy = spawnSpy(ALL_RUNS);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  assert.equal((await collector.read(repo)).ok, true);
  await t.test('then a link', async (st) => {
    fakeLinks(st, { [path.join(repo, 'docs')]: SHARE });
    const before = spy.runs.length;
    assert.deepEqual([await collector.read(repo), spy.subcommands().slice(before)], [UNAVAILABLE, ['config']]);
  });
});

test('a folder below a link is looked at only once the link passed', async () => {
  const disk = virtualDisk({ '/srv/project/docs': '//host/share' });
  const asked = [];
  const lstat = disk.fsImpl.promises.lstat;
  disk.fsImpl.promises.lstat = async (p, options) => { asked.push(p); return lstat(p, options); };
  const folders = ['docs/deep/er', 'docs', 'docs/deep', 'src'];
  assert.equal(await checkTrackedFolders('/srv/project', folders, { platform: 'linux', fsImpl: disk.fsImpl }), false);
  assert.deepEqual(asked.filter((p) => p.startsWith('/srv/project/docs/')), []);
});

test('tracked folders that are links to a local folder pass up to the walk\'s link cap, and are refused past it', async () => {
  const check = (count) => {
    const links = Object.fromEntries(Array.from({ length: count }, (_, i) => [`/srv/project/d${i}`, '/srv/target']));
    const folders = Object.keys(links).map((at) => path.posix.basename(at));
    return checkTrackedFolders('/srv/project', folders, { platform: 'linux', fsImpl: virtualDisk(links, { real: links }).fsImpl });
  };
  assert.equal(await check(MAX_LINKS), true);
  assert.equal(await check(MAX_LINKS + 1), false);
});

test('a tracked folder that is a link to a local folder whose real path is a share is refused: a mapped network drive', async () => {
  const check = (real) => checkTrackedFolders('/srv/project', ['docs'], {
    platform: 'linux', fsImpl: virtualDisk({ '/srv/project/docs': '/srv/mapped' }, { real: { '/srv/project/docs': real } }).fsImpl,
  });
  assert.equal(await check('/srv/mapped'), true);
  // On Windows realpath answers \\host\share\x for a mapped drive; here, a network path by the rule.
  assert.equal(await check('/net/host/share/x'), false);
  // A real path with a link along it is no real path.
  assert.equal(await check('/srv/project/docs'), false);
});

test('a folder gone is passed, one that cannot be looked at is refused', async () => {
  const check = (errors) => checkTrackedFolders('/srv/project', ['docs'], { platform: 'linux', fsImpl: virtualDisk({}, { errors }).fsImpl });
  assert.equal(await check({}), true);
  assert.equal(await check({ '/srv/project/docs': 'ENOENT' }), true);
  assert.equal(await check({ '/srv/project/docs': 'ENOTDIR' }), true);
  assert.equal(await check({ '/srv/project/docs': 'EACCES' }), false);
});

test('the folders are looked at through promises, never lstatSync', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t, FILES);
  const asked = watchPaths(t, fs, 'lstatSync');
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  assert.deepEqual(asked.filter((p) => p.startsWith(path.join(repo, 'docs'))), []);
});
