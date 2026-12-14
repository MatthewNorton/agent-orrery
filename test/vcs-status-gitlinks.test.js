'use strict';

// The gitlinks a repository's index tracks: listed by ls-files only when the index file changed,
// every one checked before each status, and its listing streamed past the output cap.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { createGitRunner } = require('../src/main/vcs-status/runner');
const { GITLINK_ARGS, MAX_TRACKED_FOLDERS, createGitlinkFilter } = require('../src/main/vcs-status/gitlinks');
const { tempDir } = require('./support/main-wiring');
const { SHARE, fakeLinks } = require('./support/fake-links');
const { NEEDS_GIT, collectorEnv, git, makeRepo, setConfig, answeringVersion, spawnSpy } = require('./support/git-fixtures');

const UNAVAILABLE = { ok: false, code: 'PROJECT_UNAVAILABLE' };
const OBJECT = 'a'.repeat(40);
const record = (mode, name, stage = 0) => Buffer.from(`${mode} ${OBJECT} ${stage}\t${name}\0`);

test('the filter keeps the gitlink paths of records split anywhere, once each', () => {
  const output = Buffer.concat([
    record('100644', 'a.txt'), record('160000', 'sub'), record('120000', 'link'),
    record('160000', 'deep/er sub'), record('160000', 'sub', 2), record('160000', 'sub', 3),
  ]);
  for (let size = 1; size <= output.length; size += 7) {
    const filter = createGitlinkFilter();
    for (let at = 0; at < output.length; at += size) assert.equal(filter.push(output.subarray(at, at + size)), true);
    assert.deepEqual(filter.finish(), { gitlinks: ['sub', 'deep/er sub'], folders: ['deep'] }, `chunks of ${size}`);
  }
});

test('the filter keeps every folder a tracked path is in, once each, and refuses past 10,000', () => {
  const filter = createGitlinkFilter();
  filter.push(Buffer.concat([
    record('100644', 'a/b/c.txt'), record('100644', 'a/b/d.txt'), record('100644', 'a/e.txt'),
    record('120000', 'f/g/h'), record('100644', 'top.txt'),
    // A file name no text gives back is git's to stat, in a folder that is text.
    Buffer.from(`100644 ${OBJECT} 0\ti/`), Buffer.from([0xff, 0]),
  ]));
  assert.deepEqual(filter.finish().folders.sort(), ['a', 'a/b', 'f', 'f/g', 'i']);
  const folders = (count) => {
    const many = createGitlinkFilter();
    many.push(Buffer.concat(Array.from({ length: count }, (_, i) => record('100644', `d${i}/x.txt`))));
    return many.finish();
  };
  assert.equal(folders(MAX_TRACKED_FOLDERS).folders.length, MAX_TRACKED_FOLDERS);
  assert.equal(folders(MAX_TRACKED_FOLDERS + 1), null);
});

test('the filter refuses a folder name no text gives back, or one git would not track, and a record with no path', () => {
  for (const name of [Buffer.from([0x61, 0xff, 0x2f, 0x78]), 'a/../b/x', 'a/./x', 'a//x', '../x', '/x']) {
    const filter = createGitlinkFilter();
    const bytes = Buffer.isBuffer(name) ? name : Buffer.from(name);
    assert.equal(filter.push(Buffer.concat([Buffer.from(`100644 ${OBJECT} 0\t`), bytes, Buffer.from([0])])), false, String(name));
    assert.equal(filter.finish(), null, String(name));
  }
  const filter = createGitlinkFilter();
  assert.equal(filter.push(Buffer.from(`100644 ${OBJECT} 0 a/x\0`)), false);
});

test('the filter refuses a gitlink name no text gives back, a record too long, too many gitlinks, a cut record', () => {
  const refused = (...chunks) => {
    const filter = createGitlinkFilter();
    const answers = chunks.map((chunk) => filter.push(chunk));
    return [answers.includes(false), filter.finish()];
  };
  assert.deepEqual(refused(Buffer.concat([Buffer.from(`160000 ${OBJECT} 0\t`), Buffer.from([0xff, 0]), record('160000', 'x')])), [true, null]);
  assert.deepEqual(refused(Buffer.from(`100644 ${OBJECT} 0\t${'x'.repeat(70_000)}`)), [true, null]);
  assert.deepEqual(refused(Buffer.concat(Array.from({ length: 33 }, (_, i) => record('160000', `s${i}`)))), [true, null]);
  assert.deepEqual(refused(Buffer.concat(Array.from({ length: 32 }, (_, i) => record('160000', `s${i}`)))).map((v) => (v && v.gitlinks ? v.gitlinks.length : v)), [false, 32]);
  assert.deepEqual(refused(record('160000', 'sub').subarray(0, 50)), [false, null]);
});

test('the listing streams through the filter, past the cap a collected output has', async () => {
  const chunks = Array.from({ length: 40_000 }, (_, i) => record('100644', `file-${i}.txt`));
  chunks.splice(20_000, 0, record('160000', 'sub'));
  const spawnImpl = answeringVersion(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    setImmediate(() => {
      for (let at = 0; at < chunks.length; at += 1000) child.stdout.emit('data', Buffer.concat(chunks.slice(at, at + 1000)));
      child.emit('close', 0, null);
    });
    return child;
  });
  const runGit = createGitRunner({ spawnImpl, gitCommand: process.execPath });
  assert.ok(Buffer.concat(chunks).length > 2 * 1024 * 1024);
  const filter = createGitlinkFilter();
  const streamed = await runGit(path.resolve('repo'), [...GITLINK_ARGS], { onStdout: filter.push });
  assert.equal(streamed.ok, true);
  assert.deepEqual(filter.finish(), { gitlinks: ['sub'], folders: [] });
  assert.deepEqual(await runGit(path.resolve('repo'), [...GITLINK_ARGS]), { ok: false, code: 'OUTPUT_LIMIT' });
});

/** A repository tracking a gitlink at `sub`, whose own repository is a real one in `sub`. */
function withGitlink(t) {
  const repo = makeRepo(path.join(tempDir(t, 'au-gitlinks-'), 'repo'));
  const sub = makeRepo(path.join(repo, 'sub'), { 's.txt': 's\n' });
  git(repo, ['update-index', '--add', '--cacheinfo', `160000,${git(sub, ['rev-parse', 'HEAD'])},sub`]);
  git(repo, ['commit', '-q', '-m', 'gitlink']);
  return { repo, sub };
}

async function poll(collector, spy, repo) {
  const before = spy.runs.length;
  const result = await collector.read(repo);
  return [result.ok ? 'ok' : result.code, spy.subcommands().slice(before)];
}

/**
 * Reads `repo` with real config only, and an ls-files that lists `gitlinks`: a git that listed
 * them for real would not open them, and status, which would, never starts here.
 */
async function readListing(repo, gitlinks) {
  const spy = spawnSpy(['config']);
  const real = createGitRunner({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  const runGit = Object.assign(async (dir, args, options) => {
    if (args[0] !== 'ls-files') return real(dir, args, options);
    options.onStdout(Buffer.concat(gitlinks.map((name) => record('160000', name))));
    return { ok: true, code: null, stdout: Buffer.alloc(0) };
  }, { ready: real.ready });
  const result = await createLocalGitStatusCollector({ runGit }).read(repo);
  return [result.ok || result, spy.subcommands()];
}

test('a gitlink whose .git file or commondir names a share, or whose configuration has an include or a refs store at a path, gets no status run', NEEDS_GIT, async (t) => {
  for (const [file, text] of [
    ['.git', 'gitdir: //host.invalid/share/x\n'], [path.join('.git', 'commondir'), '\\\\host.invalid\\share\\x\n'],
    // Status reads a gitlink's configuration, and follows its includes.
    [path.join('.git', 'config'), '[include]\n\tpath = elsewhere\n'],
    // And reads its refs from the refs store its configuration names.
    [path.join('.git', 'config'), '[extensions]\n\trefStorage = files:////host.invalid/share/x\n'],
    [path.join('.git', 'config'), '[EXTENSIONS]\n\trefstorage = "files"\n'],
    [path.join('.git', 'config'), '[extensions]\n\trefStorage = files\\\n://x\n'],
  ]) {
    const repo = makeRepo(path.join(tempDir(t, 'au-gitlinks-'), 'repo'));
    const sub = makeRepo(path.join(repo, 'sub'));
    assert.deepEqual(await readListing(repo, ['sub']), [true, ['config', 'status']], `${file}, before`);
    if (file === '.git') fs.rmSync(path.join(sub, '.git'), { recursive: true });
    fs.writeFileSync(path.join(sub, file), text);
    assert.deepEqual(await readListing(repo, ['sub']), [UNAVAILABLE, ['config']], file);
    fs.rmSync(sub, { recursive: true });
    assert.deepEqual(await readListing(repo, ['sub']), [true, ['config', 'status']], `${file}, the folder gone`);
  }
});

/**
 * A read of `repo` by a fresh collector, with real config and ls-files and a faked status, for a git
 * that answers `version` (by default 2.54).
 */
async function readOnce(repo, version) {
  const spy = spawnSpy(['config', 'ls-files'], version);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  return poll(collector, spy, repo);
}

test('an index past the gitlink cap is refused as the project, though the filter stopped ls-files as over the output limit', NEEDS_GIT, async (t) => {
  const repo = makeRepo(path.join(tempDir(t, 'au-gitlinks-'), 'repo'));
  const head = git(repo, ['rev-parse', 'HEAD']);
  const add = (from, to) => git(repo, ['update-index', '--add',
    ...Array.from({ length: to - from }, (_, i) => ['--cacheinfo', `160000,${head},s${from + i}`]).flat()]);
  add(0, 32);
  assert.deepEqual(await readOnce(repo), ['ok', ['config', 'ls-files', 'status']]);
  add(32, 33);
  assert.deepEqual(await readOnce(repo), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']]);
});

test('a gitlink\'s refs store passes as a format name; at a path, which status reads the gitlink\'s refs from, it is refused', NEEDS_GIT, async (t) => {
  const { repo, sub } = withGitlink(t);
  const config = path.join(sub, '.git', 'config');
  setConfig(config, 'core.repositoryformatversion', '1');
  setConfig(config, 'extensions.refStorage', 'files');
  assert.deepEqual(await readOnce(repo), ['ok', ['config', 'ls-files', 'status']]);
  setConfig(config, 'extensions.refStorage', `files://${path.join(path.dirname(repo), 'refs-elsewhere')}`);
  assert.deepEqual(await readOnce(repo), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']]);
});

/**
 * A repository whose gitlink `sub` has a `.git` git refuses (repository format 99), named `evil` in
 * .gitmodules: status then reads the gitlink from `<git folder>/modules/evil`, made here.
 */
function withRefusedGitlink(t, name = 'evil') {
  const { repo, sub } = withGitlink(t);
  fs.writeFileSync(path.join(repo, '.gitmodules'), `[submodule "${name}"]\n\tpath = sub\n\turl = ./sub\n`);
  git(repo, ['add', '.gitmodules']);
  git(repo, ['commit', '-q', '-m', 'gitmodules']);
  setConfig(path.join(sub, '.git', 'config'), 'core.repositoryformatversion', '99');
  const module = path.join(repo, '.git', 'modules', ...name.split('/'));
  git(repo, ['init', '-q', '--bare', module]);
  return { repo, sub, module };
}

test('a gitlink git refuses is read from its folder below modules, which is checked as a gitlink\'s .git is', NEEDS_GIT, async (t) => {
  for (const [name, change] of [
    ['an include', (module) => fs.appendFileSync(path.join(module, 'config'), '[include]\n\tpath = elsewhere\n')],
    ['a commondir naming a share', (module) => fs.writeFileSync(path.join(module, 'commondir'), '//host.invalid/share/x\n')],
    ['a refs store at a path', (module) => fs.appendFileSync(path.join(module, 'config'), '[extensions]\n\trefStorage = files://x\n')],
    // Git reads a gitdir file there too.
    ['a file', (module) => {
      const elsewhere = makeRepo(path.resolve(module, '..', '..', '..', '..', 'elsewhere'));
      fs.rmSync(module, { recursive: true });
      fs.writeFileSync(module, `gitdir: ${path.join(elsewhere, '.git')}\n`);
    }],
    // A junction on Windows needs no privilege; elsewhere the type is ignored.
    ['a link to a local folder', (module) => {
      const moved = path.resolve(module, '..', '..', '..', '..', 'moved');
      fs.renameSync(module, moved);
      fs.symlinkSync(moved, module, 'junction');
    }],
  ]) {
    const { repo, module } = withRefusedGitlink(t);
    assert.deepEqual(await readOnce(repo), ['ok', ['config', 'ls-files', 'status']], name);
    change(module);
    assert.deepEqual(await readOnce(repo), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']], name);
  }
});

test('with a gitlink, a .gitmodules that is a link gets no status run, to a local file too: status reads the submodule names from it, and git tracks none that is a link', NEEDS_GIT, async (t) => {
  const { repo } = withGitlink(t);
  const local = path.join(path.dirname(repo), 'gitmodules-elsewhere');
  fs.writeFileSync(local, '');
  fs.writeFileSync(path.join(repo, '.gitmodules'), '');
  assert.deepEqual(await readOnce(repo), ['ok', ['config', 'ls-files', 'status']]);
  for (const [name, target] of [['a share', SHARE], ['a local file', local]]) {
    await t.test(name, async (st) => {
      fakeLinks(st, { [path.join(repo, '.gitmodules')]: target });
      assert.deepEqual(await readOnce(repo), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']]);
    });
  }
});

test('in a linked work tree, the modules folder below its own git folder is checked', NEEDS_GIT, async (t) => {
  const { repo } = withGitlink(t);
  const worktree = path.join(path.dirname(repo), 'wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'wt', worktree]);
  const module = path.join(repo, '.git', 'worktrees', 'wt', 'modules', 'evil');
  git(repo, ['init', '-q', '--bare', module]);
  assert.deepEqual(await readOnce(worktree), ['ok', ['config', 'ls-files', 'status']]);
  fs.appendFileSync(path.join(module, 'config'), '[include]\n\tpath = elsewhere\n');
  assert.deepEqual(await readOnce(worktree), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']]);
});

const OLDER = 'git version 2.53.0\n';
const NEWER = 'git version 2.54.0\n';

test('a gitlink whose .git fails git\'s format check is refused for git 2.53, which could read it from a name below modules inside another submodule\'s git folder; read for 2.54', NEEDS_GIT, async (t) => {
  for (const [name, change] of [
    ['format 99', (config) => setConfig(config, 'core.repositoryformatversion', '99')],
    ['an extension', (config) => setConfig(config, 'extensions.worktreeConfig', 'true')],
  ]) {
    const { repo, sub } = withGitlink(t);
    assert.deepEqual(await readOnce(repo, OLDER), ['ok', ['config', 'ls-files', 'status']], name);
    change(path.join(sub, '.git', 'config'));
    assert.deepEqual(await readOnce(repo, OLDER), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']], name);
    // Git 2.54 refuses such a name; the modules check covers any other.
    assert.deepEqual(await readOnce(repo, NEWER), ['ok', ['config', 'ls-files', 'status']], name);
  }
});

test('a gitlink .git git may not take for a repository is refused for any git: no refs folder, a HEAD that is a link or that names nothing', NEEDS_GIT, async (t) => {
  for (const [name, change] of [
    ['no refs folder', (gitDir) => fs.rmSync(path.join(gitDir, 'refs'), { recursive: true })],
    // Git takes a HEAD that is a link to refs/..., which the app does not read as git does.
    ['a HEAD that is a link', (gitDir, st) => {
      fs.writeFileSync(path.join(gitDir, 'HEAD.target'), 'ref: refs/heads/main\n');
      fakeLinks(st, { [path.join(gitDir, 'HEAD')]: path.join(gitDir, 'HEAD.target') });
    }],
    ['a HEAD that names nothing', (gitDir) => fs.writeFileSync(path.join(gitDir, 'HEAD'), 'nothing\n')],
  ]) {
    await t.test(name, async (st) => {
      const { repo, sub } = withGitlink(st);
      change(path.join(sub, '.git'), st);
      for (const version of [OLDER, NEWER]) {
        assert.deepEqual(await readOnce(repo, version), ['PROJECT_UNAVAILABLE', ['config', 'ls-files']], version);
      }
    });
  }
});

test('a submodule git submodule add made, at a branch or detached, reads for git 2.53 and 2.54', NEEDS_GIT, async (t) => {
  const upstream = makeRepo(path.join(tempDir(t, 'au-upstream-'), 'upstream'), { 'u.txt': 'u\n' });
  const repo = makeRepo(path.join(tempDir(t, 'au-gitlinks-'), 'repo'));
  git(repo, ['submodule', 'add', '-q', upstream, 'sub']);
  git(repo, ['commit', '-q', '-m', 'submodule']);
  for (const version of [OLDER, NEWER]) assert.deepEqual(await readOnce(repo, version), ['ok', ['config', 'ls-files', 'status']], version);
  git(path.join(repo, 'sub'), ['checkout', '-q', '--detach']);
  for (const version of [OLDER, NEWER]) assert.deepEqual(await readOnce(repo, version), ['ok', ['config', 'ls-files', 'status']], version);
});

test('on Windows a submodule git folder inside another\'s is never read, whatever git runs: a pipe its configuration includes is never connected to', {
  skip: process.platform !== 'win32' ? 'a local pipe stands in for a share on Windows only' : NEEDS_GIT.skip,
}, async (t) => {
  // The modules check does not look into a git folder; git 2.54 refuses the name a/objects/zz, and
  // for an older git the gitlink's .git, which git refuses, is refused first. Either way the read
  // fails, with the code of whichever refused.
  const pipe = `au-nested-${process.pid}`;
  const hits = [];
  const server = net.createServer((socket) => { hits.push(pipe); socket.destroy(); });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(`\\\\.\\pipe\\${pipe}`, resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { repo, module } = withRefusedGitlink(t, 'a/objects/zz');
  git(repo, ['init', '-q', '--bare', path.resolve(module, '..', '..')]);
  setConfig(path.join(module, 'config'), 'include.path', `//./pipe/${pipe}`);

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);
  await new Promise((resolve) => setTimeout(resolve, 50));

  const [, major, minor] = /(\d+)\.(\d+)/.exec(git(repo, ['version'])).map(Number);
  const code = major > 2 || (major === 2 && minor >= 54) ? 'GIT_FAILED' : 'PROJECT_UNAVAILABLE';
  assert.deepEqual([result, hits], [{ ok: false, code }, []]);
});

test('ls-files runs only when the index changed, and every gitlink is checked again on each poll', NEEDS_GIT, async (t) => {
  const { repo, sub } = withGitlink(t);
  const allow = ['config', 'ls-files', 'status'];
  const spy = spawnSpy(allow);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  assert.deepEqual(await poll(collector, spy, repo), ['ok', ['config', 'ls-files', 'status']]);
  assert.deepEqual(await poll(collector, spy, repo), ['ok', ['config', 'status']]);
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'changed\n');
  git(repo, ['add', 'tracked.txt']);
  assert.deepEqual(await poll(collector, spy, repo), ['ok', ['config', 'ls-files', 'status']]);
  // An index written again at the same size is listed again too.
  const index = path.join(repo, '.git', 'index');
  fs.writeFileSync(index, fs.readFileSync(index));
  fs.utimesSync(index, new Date(), new Date(Date.now() + 5_000));
  assert.deepEqual(await poll(collector, spy, repo), ['ok', ['config', 'ls-files', 'status']]);
  // The index is as it was: the kept list is used, and its gitlink is checked again all the same.
  allow.splice(0, allow.length, 'config');
  fs.writeFileSync(path.join(sub, '.git', 'commondir'), '//host.invalid/share/x\n');
  assert.deepEqual(await poll(collector, spy, repo), ['PROJECT_UNAVAILABLE', ['config']]);
});

test('a gitlink path that leaves the repository is refused, even to a local repository', NEEDS_GIT, async (t) => {
  const repo = makeRepo(path.join(tempDir(t, 'au-gitlink-escape-'), 'repo'));
  makeRepo(path.join(path.dirname(repo), 'outside'));
  // The filter refuses a `..` folder; a gitlink that is `..` itself is the gitlink check's.
  assert.deepEqual(await readListing(repo, ['../outside']), [UNAVAILABLE, ['config']]);
  assert.deepEqual(await readListing(repo, ['..']), [UNAVAILABLE, ['config']]);
});

test('a gitlink whose folder is reached through a link is refused', NEEDS_GIT, async (t) => {
  const repo = makeRepo(path.join(tempDir(t, 'au-gitlink-link-'), 'repo'));
  const elsewhere = makeRepo(path.join(path.dirname(repo), 'elsewhere'));
  fs.symlinkSync(elsewhere, path.join(repo, 'sub'), 'junction');
  assert.deepEqual(await readListing(repo, ['sub']), [UNAVAILABLE, ['config']]);
  assert.deepEqual(await readListing(repo, ['other']), [true, ['config', 'status']]);
});
