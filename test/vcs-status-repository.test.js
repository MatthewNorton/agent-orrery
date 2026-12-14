'use strict';

// findRepository on a disk of its own (repoDisk), for spellings no real disk here can hold: a
// POSIX path at `/??`, a Windows path rooted at no drive. `folders` are folders, `files` map a path
// to its text, and every other path is absent. A FIFO is made on the real disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findRepository, checkGitlinks } = require('../src/main/vcs-status/repository');
const { tempDir } = require('./support/main-wiring');

// `pipes` are files whose fstat says they are no regular file.
function repoDisk({ folders = [], files = {}, pipes = [] }) {
  const opened = [];
  const absent = (p) => Object.assign(new Error(p), { code: 'ENOENT' });
  const fsImpl = {
    lstatSync(p, options) {
      if (folders.includes(p) || Object.hasOwn(files, p)) {
        return { isSymbolicLink: () => false, isDirectory: () => folders.includes(p), dev: 0 };
      }
      if (options && options.throwIfNoEntry === false) return undefined;
      throw absent(p);
    },
    readlinkSync(p) { throw Object.assign(new Error(p), { code: 'EINVAL' }); },
    realpathSync: { native: (p) => p },
    opendirSync: () => ({ readSync: () => null, closeSync() {} }),
    openSync(p) { if (!Object.hasOwn(files, p)) throw absent(p); opened.push(p); return opened.length - 1; },
    fstatSync: (fd) => ({ isFile: () => !pipes.includes(opened[fd]), size: Buffer.byteLength(files[opened[fd]]) }),
    readSync(fd, buffer, offset, length, position) {
      return Buffer.from(files[opened[fd]]).copy(buffer, offset, position, position + length);
    },
    closeSync() {},
  };
  return { fsImpl, opened };
}

// Every folder from the root down to each of `paths`.
function withParents(flavor, paths) {
  const all = new Set();
  for (const p of paths) for (let at = p; !all.has(at); at = flavor.dirname(at)) all.add(at);
  return [...all];
}

test('a .git file naming a share, a device or a path with `..` after a name is refused before any walk', () => {
  const project = '/srv/project';
  for (const gitdir of ['/??/UNC/host/share/x', '//host/share/x', 'sub/link/../x', '../sub/../x']) {
    // Every path the value could lead to exists here, so only the spelling refuses it.
    const { fsImpl, opened } = repoDisk({
      folders: withParents(path.posix, ['/??/UNC/host/share/x', '/host/share/x', '/srv/project/sub/link', '/srv/project/x', '/srv/x', '/srv/sub']),
      files: { '/srv/project/.git': `gitdir: ${gitdir}\n` },
    });
    assert.deepEqual(findRepository(project, { platform: 'linux', fsImpl }), { ok: false, code: 'PROJECT_UNAVAILABLE' }, gitdir);
    assert.deepEqual(opened, ['/srv/project/.git'], gitdir);
  }
  const { fsImpl } = repoDisk({
    folders: withParents(path.posix, ['/srv/project', '/srv/x']),
    files: { '/srv/project/.git': 'gitdir: ../x\n' },
  });
  assert.equal(findRepository(project, { platform: 'linux', fsImpl }).ok, true);
});

test('a POSIX folder with no .git up to the root is no repository, and a repository at the root is refused', () => {
  const folders = withParents(path.posix, ['/srv/project']);
  const read = (project, more = []) => findRepository(project, { platform: 'linux', fsImpl: repoDisk({ folders: [...folders, ...more] }).fsImpl });
  for (const project of ['/srv/project', '/srv', '/']) {
    assert.deepEqual(read(project), { ok: false, code: 'NOT_REPOSITORY' }, project);
    assert.deepEqual(read(project, ['/.git']), { ok: false, code: 'PROJECT_UNAVAILABLE' }, project);
  }
});

test('on Windows a .git file naming a path rooted at no drive or relative to a drive is refused', () => {
  const project = 'C:\\work\\project';
  for (const gitdir of ['/x', '\\x', 'C:x', '\\??\\C:\\x']) {
    const { fsImpl } = repoDisk({
      folders: withParents(path.win32, ['C:\\work\\project\\x', 'C:\\x', 'C:\\work\\project\\C:x']),
      files: { 'C:\\work\\project\\.git': `gitdir: ${gitdir}\n` },
    });
    assert.deepEqual(findRepository(project, { platform: 'win32', fsImpl }), { ok: false, code: 'PROJECT_UNAVAILABLE' }, gitdir);
  }
  const { fsImpl } = repoDisk({
    folders: withParents(path.win32, ['C:\\work\\project', 'C:\\git\\x']),
    files: { 'C:\\work\\project\\.git': 'gitdir: C:/git/x\n' },
  });
  assert.deepEqual(findRepository(project, { platform: 'win32', fsImpl }), {
    ok: true, root: project, gitDir: 'C:\\git\\x', commonDir: 'C:\\git\\x', alternates: [],
  });
});

test('the gitdir is read as git reads it: a trailing space stays part of the path, line ends do not', () => {
  const { fsImpl } = repoDisk({
    folders: withParents(path.posix, ['/srv/project', '/srv/git']),
    files: { '/srv/project/.git': 'gitdir: /srv/git \r\n' },
  });
  // Git opens `/srv/git ` (with the space), which does not exist here.
  assert.equal(findRepository('/srv/project', { platform: 'linux', fsImpl }).ok, false);
  const read = (text) => findRepository('/srv/project', {
    platform: 'linux', fsImpl: repoDisk({ folders: withParents(path.posix, ['/srv/project', '/srv/git']), files: { '/srv/project/.git': text } }).fsImpl,
  });
  assert.equal(read('gitdir: /srv/git\r\n\n').gitDir, '/srv/git');
  // Git takes no other prefix, and a line break inside the path is part of it.
  for (const text of ['GITDIR: /srv/git\n', 'gitdir:/srv/git\n', 'gitdir: /srv/git\n/x\n']) assert.equal(read(text).ok, false, text);
});

test('alternates: a share line, a quoted line, one past the cap, and each chained file are refused or followed as git does', () => {
  const base = { folders: withParents(path.posix, ['/srv/project/.git/objects/info', '/srv/a/info', '/srv/b/info']) };
  const read = (files) => findRepository('/srv/project', { platform: 'linux', fsImpl: repoDisk({ ...base, files }).fsImpl });
  const alternates = '/srv/project/.git/objects/info/alternates';
  assert.equal(read({ [alternates]: '# a comment\n/srv/a\n' }).ok, true);
  for (const line of ['//host/share/objects', '"/srv/a"', '/??/UNC/host/x', '../../../a/../b']) {
    assert.equal(read({ [alternates]: `${line}\n` }).ok, false, line);
  }
  // A share named two files down the chain.
  assert.equal(read({ [alternates]: '/srv/a\n', '/srv/a/info/alternates': '/srv/b\n', '/srv/b/info/alternates': '//host/x\n' }).ok, false);
  // Relative lines are read from the objects folder.
  assert.equal(read({ [alternates]: '../../../a\n', '/srv/a/info/alternates': '//host/x\n' }).ok, false);
  const many = Array.from({ length: 65 }, (_, index) => `/srv/a${index}`).join('\n');
  assert.equal(read({ [alternates]: many }).ok, false);
});

test('alternates are followed as deep as git follows them: five files down, not six', () => {
  // The repository's own file is depth 0; each names the next folder, /srv/o1 to /srv/o6.
  const folders = withParents(path.posix, ['/srv/project/.git/objects/info', ...[1, 2, 3, 4, 5, 6].map((n) => `/srv/o${n}/info`)]);
  const chain = (depth) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((n) => [
    n ? `/srv/o${n}/info/alternates` : '/srv/project/.git/objects/info/alternates',
    `${n === depth ? '//host/share' : `/srv/o${n + 1}`}\n`,
  ]));
  const read = (depth) => findRepository('/srv/project', { platform: 'linux', fsImpl: repoDisk({ folders, files: chain(depth) }).fsImpl }).ok;
  // Git reads the depth-6 file and follows none of its lines.
  assert.deepEqual([0, 4, 5, 6].map(read), [false, false, false, true]);
});

test('a configuration line with a refStorage key that sets more than a format is refused; the word elsewhere is not', () => {
  const read = (config) => findRepository('/srv/project', {
    platform: 'linux',
    fsImpl: repoDisk({ folders: withParents(path.posix, ['/srv/project/.git']), files: { '/srv/project/.git/config': config } }).fsImpl,
  }).ok;
  for (const config of [
    '[extensions]\n\trefStorage = reftable\n',
    '[branch "ps/refstorage-topic"]\n\tremote = origin\n',
    '[remote "origin"]\n\turl = https://example.invalid/refstorage-bench.git\n',
    '[alias]\n\trs = !echo refstorage\n',
    '[tool]\n\trefStorageCache = /srv/cache\n',
  ]) assert.equal(read(config), true, config);
  for (const config of [
    '[extensions]\n\trefStorage = files://elsewhere\n',
    '[extensions] refstorage = reftable\n',
    '[extensions]\n\tREFSTORAGE=files;x\n',
    '[extensions]\n\trefStorage\n',
    '[extensions]\n\trefStorage = files # a note\n',
  ]) assert.equal(read(config), false, config);
});

test('an include header is refused where git reads one, a byte order mark first included; one in a comment or a value is not', () => {
  const read = (config) => findRepository('/srv/project', {
    platform: 'linux',
    fsImpl: repoDisk({ folders: withParents(path.posix, ['/srv/project/.git']), files: { '/srv/project/.git/config': config } }).fsImpl,
  }).ok;
  for (const config of [
    '# [include]\n\tpath = elsewhere\n', ';[includeIf "gitdir:/"]\n', '[alias]\n\tx = [include]\n', '[alias]\n\tx = a[includeIf "x"]\n',
  ]) assert.equal(read(config), true, config);
  for (const config of [
    '﻿[include]\n\tpath = elsewhere\n', '﻿ \t[Include]\n', '[core]\n  [INCLUDE]\n', '[core][includeIf "gitdir:/"]\n',
    '[core]\r[include]\n', '[core] bare = false\n[ include ]\n',
  ]) assert.equal(read(config), false, config);
});

test('a relative commondir or alternate is read from its folder\'s real path, as git reads it', (t) => {
  // A linked worktree whose gitdir is spelled through a link: git takes the gitdir's real path.
  const dir = tempDir(t, 'au-real-base-');
  const common = path.join(dir, 'main', '.git');
  fs.mkdirSync(path.join(common, 'worktrees', 'wt'), { recursive: true });
  fs.writeFileSync(path.join(common, 'worktrees', 'wt', 'commondir'), '../..\n');
  fs.symlinkSync(path.join(common, 'worktrees'), path.join(dir, 'gitdirs'), 'junction');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(dir, 'gitdirs', 'wt')}\n`);
  assert.deepEqual(findRepository(worktree), {
    ok: true, root: worktree, gitDir: path.join(dir, 'gitdirs', 'wt'), commonDir: common, alternates: [],
  });
  // An alternate three folders up from the objects folder's real path names a share.
  fs.mkdirSync(path.join(dir, 'a', 'b', 'repo.git', 'objects', 'info'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'a', 'x', 'info'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'repo.git', 'objects', 'info', 'alternates'), '../../../x\n');
  fs.writeFileSync(path.join(dir, 'a', 'x', 'info', 'alternates'), '//host/share/objects\n');
  fs.symlinkSync(path.join(dir, 'a', 'b'), path.join(dir, 'l'), 'junction');
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, '.git'), `gitdir: ${path.join(dir, 'l', 'repo.git')}\n`);
  assert.deepEqual(findRepository(project), { ok: false, code: 'PROJECT_UNAVAILABLE' });
});

test('a relative commondir in a .git folder reached through a link is refused, a gitlink\'s too: git reads it from the spelling', (t) => {
  // P/.git is a link to S/wt, whose commondir is ../c: git reads P/c, the real path gives S/c.
  const dir = tempDir(t, 'au-spelled-');
  const wt = path.join(dir, 'S', 'wt');
  for (const folder of [wt, path.join(dir, 'S', 'c', 'objects'), path.join(dir, 'S', 'c', 'refs'), path.join(dir, 'P', 'c'), path.join(dir, 'root', 'sub')]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  fs.writeFileSync(path.join(wt, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(dir, 'P', 'c', 'config'), '[include]\n\tpath = elsewhere\n');
  // A junction on Windows needs no privilege; elsewhere the type is ignored.
  fs.symlinkSync(wt, path.join(dir, 'P', '.git'), 'junction');
  fs.symlinkSync(wt, path.join(dir, 'root', 'sub', '.git'), 'junction');
  const read = (commondir) => {
    fs.writeFileSync(path.join(wt, 'commondir'), `${commondir}\n`);
    const root = path.join(dir, 'root');
    const repo = { root, gitDir: path.join(root, '.git'), commonDir: path.join(root, '.git') };
    return [findRepository(path.join(dir, 'P')).ok, checkGitlinks(repo, ['sub']) !== null];
  };

  assert.deepEqual(read('../c'), [false, false]);
  // Absolute, the commondir is read alike by both.
  assert.deepEqual(read(path.join(dir, 'S', 'c')), [true, true]);
});

/**
 * Whether checkGitlinks passes a gitlink `sub` whose `.git` folder holds a HEAD reading `head`, a
 * configuration reading `config`, and objects and refs folders but those `missing` names, in a
 * repository whose configuration reads `own`, for a git that refuses a submodule git folder inside
 * another's (`newer`) or not.
 */
function usable(t, { head = 'ref: refs/heads/main\n', config = '', own = '', missing = [], newer = false }) {
  const root = path.join(tempDir(t, 'au-usable-'), 'root');
  const gitDir = path.join(root, 'sub', '.git');
  fs.mkdirSync(gitDir, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  for (const name of ['objects', 'refs']) if (!missing.includes(name)) fs.mkdirSync(path.join(gitDir, name));
  fs.writeFileSync(path.join(gitDir, 'HEAD'), head);
  if (config) fs.writeFileSync(path.join(gitDir, 'config'), config);
  if (own) fs.writeFileSync(path.join(root, '.git', 'config'), own);
  const repo = { root, gitDir: path.join(root, '.git'), commonDir: path.join(root, '.git') };
  return checkGitlinks(repo, ['sub'], { nestedModulesRefused: newer }) !== null;
}

test('a gitlink\'s .git passes only where git surely takes it for a repository; for a git older than 2.54, only with no format past 1 and no extensions', (t) => {
  const [hex40, hex64] = ['a'.repeat(40), 'b'.repeat(64)];
  for (const newer of [false, true]) {
    for (const head of ['ref: refs/heads/main\n', 'ref:refs/heads/x', `${hex40}\n`, `${hex64}\r\n`]) {
      assert.equal(usable(t, { head, newer }), true, head);
    }
    // Git reads `ref:` and `refs/` as spelled; the app takes no object id cut short or followed by more.
    for (const head of ['REF: refs/heads/main\n', 'ref: heads/main\n', `${hex40}x\n`, `${hex40.slice(1)}\n`, 'nothing\n', '']) {
      assert.equal(usable(t, { head, newer }), false, head);
    }
    for (const missing of [['objects'], ['refs']]) assert.equal(usable(t, { missing, newer }), false, missing[0]);
    for (const config of ['[core]\n\trepositoryformatversion = 0\n', '[core]\n\trepositoryformatversion = 1\n', '[remote "x"]\n\turl = https://example.invalid/extensions.git\n']) {
      assert.equal(usable(t, { config, newer }), true, config);
    }
  }
  for (const config of ['[core]\n\trepositoryformatversion = 99\n', '[core]\n\trepositoryformatversion = 2\n', '[core]\n\trepositoryformatversion\n', '[core] repositoryformatversion = 0\n', '[extensions]\n\tworktreeConfig = true\n', '[ Extensions "x"]\n',
    '﻿[extensions]\n\tworktreeConfig = true\n', '[core][extensions]\n']) {
    assert.deepEqual([usable(t, { config }), usable(t, { config, newer: true })], [false, true], config);
  }
  // A header in a comment or a value is none to git.
  for (const config of ['# [extensions]\n', '[alias]\n\tx = [extensions]\n']) assert.equal(usable(t, { config }), true, config);
  // An older git may read HEAD by the repository's own object format, so 40 digits are refused where it names one.
  const own = '[extensions]\n\tobjectFormat = sha256\n';
  assert.deepEqual([usable(t, { head: `${hex40}\n`, own }), usable(t, { head: `${hex64}\n`, own }), usable(t, { head: `${hex40}\n`, own, newer: true })], [false, true, true]);
  for (const other of ['[remote "x"]\n\turl = https://example.invalid/objectformat.git\n', '[alias]\n\tof = !echo objectformat\n']) {
    assert.equal(usable(t, { head: `${hex40}\n`, own: other }), true, other);
  }
});

test('a link at the top of .git whose name no text gives back is refused, and a top past 1,024 entries', () => {
  const read = (entries) => {
    const disk = repoDisk({ folders: withParents(path.posix, ['/srv/project/.git']) });
    disk.fsImpl.opendirSync = (folder) => {
      const list = folder === '/srv/project/.git' ? [...entries] : [];
      return { readSync: () => list.shift() || null, closeSync() {} };
    };
    return findRepository('/srv/project', { platform: 'linux', fsImpl: disk.fsImpl }).ok;
  };
  const entry = (name) => ({ name: Buffer.from(name), isSymbolicLink: () => false });
  assert.equal(read([{ name: Buffer.from([0x48, 0xff]), isSymbolicLink: () => true }]), false);
  assert.equal(read(Array.from({ length: 1024 }, (_, index) => entry(`f${index}`))), true);
  assert.equal(read(Array.from({ length: 1025 }, (_, index) => entry(`f${index}`))), false);
});

test('a look walks the real path with no link allowed, lstat\'ing each folder once where there is no commondir or alternate, and refuses a link along it or a folder it cannot read', () => {
  // `link` is a link to /srv/real, a repository too; `unreadable` fails lstat.
  const read = ({ link, unreadable } = {}) => {
    const { fsImpl } = repoDisk({ folders: withParents(path.posix, ['/srv/project/.git', '/srv/real/.git']) });
    const counts = new Map();
    const lstatSync = fsImpl.lstatSync;
    fsImpl.lstatSync = (p, options) => {
      counts.set(p, (counts.get(p) || 0) + 1);
      if (p === unreadable) throw Object.assign(new Error(p), { code: 'EACCES' });
      if (p === link) return { isSymbolicLink: () => true, isDirectory: () => false, dev: 0 };
      return lstatSync(p, options);
    };
    fsImpl.readlinkSync = (p) => {
      if (p === link) return Buffer.from('/srv/real');
      throw Object.assign(new Error(p), { code: 'EINVAL' });
    };
    return { result: findRepository('/srv/project', { platform: 'linux', fsImpl }), counts };
  };
  // A repository with no commondir and no alternates, whose look asks realpath nothing.
  const plain = read();
  assert.equal(plain.result.ok, true);
  assert.equal(plain.counts.get('/srv'), 1);
  assert.equal(plain.counts.get('/srv/project'), 1);
  assert.deepEqual([...plain.counts].filter(([, count]) => count !== 1), []);
  const unavailable = { ok: false, code: 'PROJECT_UNAVAILABLE' };
  assert.deepEqual(read({ link: '/srv/project' }).result, unavailable);
  assert.deepEqual(read({ unreadable: '/srv' }).result, unavailable);
  assert.deepEqual(read({ unreadable: '/srv/project' }).result, unavailable);
});

/**
 * checkGitlinks with gitlinks that have no folder, on a disk of its own whose git folder (`gitDir`,
 * or a linked work tree's) holds `modules`, or `modulesIn` does: below it, `gitFolders` are folders
 * holding a HEAD that reads `head` and objects and refs folders, `folders` are plain folders and
 * `files` map a file to its text. `listed` counts the entries the look listed.
 */
function modulesCheck({ gitFolders = [], folders = [], files = {}, head = 'ref: refs/heads/main\n', gitDir = '/srv/project/.git', modulesIn = gitDir, gitlinks = ['sub'] }) {
  const modules = `${modulesIn}/modules`;
  const at = (name) => `${modules}/${name}`;
  const texts = new Map(Object.entries(files).map(([name, text]) => [at(name), text]));
  const own = folders.map(at);
  for (const name of gitFolders) {
    own.push(at(name), at(`${name}/objects`), at(`${name}/refs`));
    texts.set(at(`${name}/HEAD`), head);
  }
  const dirs = new Set(withParents(path.posix, ['/srv/project/.git', gitDir, modules, ...own]));
  const children = new Map();
  for (const p of [...dirs, ...texts.keys()]) {
    if (p === '/') continue;
    const parent = path.posix.dirname(p);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(p);
  }
  const fail = (p, code) => { throw Object.assign(new Error(p), { code }); };
  const opened = [];
  let listed = 0;
  const fsImpl = {
    lstatSync(p, options) {
      if (!dirs.has(p) && !texts.has(p)) return options && options.throwIfNoEntry === false ? undefined : fail(p, 'ENOENT');
      return { isSymbolicLink: () => false, isDirectory: () => dirs.has(p), dev: 0 };
    },
    readlinkSync: (p) => fail(p, 'EINVAL'),
    realpathSync: { native: (p) => p },
    opendirSync(folder) {
      const list = (children.get(folder) || []).map((p) => ({ name: Buffer.from(path.posix.basename(p)), isSymbolicLink: () => false, isDirectory: () => dirs.has(p) }));
      return { readSync: () => { const entry = list.shift() || null; if (entry) listed++; return entry; }, closeSync() {} };
    },
    openSync(p) { if (!texts.has(p)) fail(p, 'ENOENT'); opened.push(p); return opened.length - 1; },
    fstatSync: (fd) => ({ isFile: () => true, size: Buffer.byteLength(texts.get(opened[fd])) }),
    readSync: (fd, buffer, offset, length, position) => Buffer.from(texts.get(opened[fd])).copy(buffer, offset, position, position + length),
    closeSync() {},
  };
  const repo = { root: '/srv/project', gitDir, commonDir: '/srv/project/.git' };
  return { found: checkGitlinks(repo, gitlinks, { platform: 'linux', fsImpl: /** @type {any} */ (fsImpl) }), listed };
}

test('below modules, each folder holding HEAD is checked as a git folder, up to 64; a plain folder is looked into, any file refused', () => {
  const names = (count) => Array.from({ length: count }, (_, index) => `m${index}`);
  assert.equal(modulesCheck({ gitFolders: names(64) }).found.length, 64);
  assert.equal(modulesCheck({ gitFolders: names(65) }).found, null);
  assert.deepEqual(modulesCheck({ gitFolders: ['libs/one', 'libs/deep/two'] }).found.sort(),
    ['/srv/project/.git/modules/libs/deep/two', '/srv/project/.git/modules/libs/one']);
  // Git reads a gitdir file there; any file is refused.
  assert.equal(modulesCheck({ gitFolders: ['one'], files: { two: 'gitdir: /srv/elsewhere\n' } }).found, null);
  assert.equal(modulesCheck({ gitFolders: ['one'], folders: ['libs'], files: { 'libs/two': '' } }).found, null);
  // A folder holding HEAD that git would not take for a git folder is refused.
  assert.equal(modulesCheck({ gitFolders: ['one'], head: 'nothing\n' }).found, null);
  assert.equal(modulesCheck({ gitFolders: ['one'], head: `${'a'.repeat(40)}\n` }).found.length, 1);
  assert.equal(modulesCheck({ folders: ['one', 'one/refs'], files: { 'one/HEAD': 'ref: refs/heads/main\n' } }).found, null);
  // A linked work tree's git folder holds a modules folder of its own, which git reads; the common
  // folder's is checked too.
  const wt = '/srv/project/.git/worktrees/wt';
  assert.equal(modulesCheck({ gitDir: wt, files: { two: '' } }).found, null);
  assert.equal(modulesCheck({ gitDir: wt, gitFolders: ['one'] }).found.length, 1);
  assert.equal(modulesCheck({ gitDir: wt, modulesIn: '/srv/project/.git', files: { two: '' } }).found, null);
  // Without a gitlink, nothing below modules is listed.
  assert.deepEqual(modulesCheck({ files: { two: '' }, gitlinks: [] }), { found: [], listed: 0 });
});

test('the look lists at most 4,096 entries below modules to find the git folders', () => {
  // `groups` plain folders of 1,000 plain folders each.
  const plain = (groups) => Array.from({ length: groups }, (_, group) => Array.from({ length: 1000 }, (__, index) => `g${group}/f${index}`)).flat();
  assert.deepEqual(modulesCheck({ folders: plain(4) }).found, []);
  assert.equal(modulesCheck({ folders: plain(5) }).found, null);
});

test('a FIFO where a path file belongs is refused without blocking on it', {
  skip: process.platform === 'win32' && 'FIFOs are POSIX',
}, (t) => {
  const project = path.join(tempDir(t, 'au-fifo-'), 'project');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  const made = spawnSync('mkfifo', [path.join(project, '.git', 'commondir')], { stdio: 'ignore' });
  if (made.status !== 0) return t.skip('mkfifo is not on PATH');
  // Opened to block, the read would wait for a writer that never comes, and a blocked read holds
  // this file's thread, so no test timeout could end it: the read runs in a child that is killed.
  const read = 'process.stdout.write(JSON.stringify(require(process.argv[1]).findRepository(process.argv[2])))';
  const child = spawnSync(process.execPath, ['-e', read, require.resolve('../src/main/vcs-status/repository'), project], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(child.signal, null, 'the read blocked on the FIFO');
  assert.deepEqual(JSON.parse(child.stdout), { ok: false, code: 'PROJECT_UNAVAILABLE' });
});

test('a file the walk reads is refused whole when it is too long or no regular file, never cut short', () => {
  const folders = withParents(path.posix, ['/srv/project', '/srv/git']);
  const read = (text, pipes = []) => findRepository('/srv/project', {
    platform: 'linux', fsImpl: repoDisk({ folders, files: { '/srv/project/.git': text }, pipes }).fsImpl,
  }).ok;
  assert.equal(read('gitdir: /srv/git\n'), true);
  // Read up to a cap, the line would end at /srv/git; git reads all of it.
  assert.equal(read(`gitdir: /srv/git${'/'.repeat(70_000)}x\n`), false);
  assert.equal(read('gitdir: /srv/git\n', ['/srv/project/.git']), false);
});
