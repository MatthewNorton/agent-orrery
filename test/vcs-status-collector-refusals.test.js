'use strict';

// Repositories whose files name a share, a device or a link to one: status is unavailable, and the
// spawn spy shows which git runs started. A run the spy does not allow never starts real git, so a
// path such a repository names is never opened, by the app or by git. Share names end in .invalid.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { createGitRunner } = require('../src/main/vcs-status/runner');
const { tempDir } = require('./support/main-wiring');
const { SHARE, fakeLinks, listedAsLinks, watchPaths } = require('./support/fake-links');
const { NEEDS_GIT, collectorEnv, git, makeRepo, tempRepo, spawnSpy } = require('./support/git-fixtures');

const UNAVAILABLE = { ok: false, code: 'PROJECT_UNAVAILABLE' };
const SHARES = ['//host.invalid/share/x', '\\\\host.invalid\\share\\x', '/??/UNC/host.invalid/share/x', '\\??\\UNC\\host.invalid\\share\\x'];

/** Reads `repo` with only the git subcommands in `allow` started for real. */
async function readWith(repo, allow = []) {
  const spy = spawnSpy(allow);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  return { result: await collector.read(repo), runs: spy.subcommands(), spy };
}

test('a repository configuration with an include of any form gets no git run', NEEDS_GIT, async (t) => {
  for (const [file, text] of [
    ['config', '[include]\n\tpath = elsewhere\n'],
    ['config', '[INCLUDEIF "gitdir:/"]\n\tpath = elsewhere\n'],
    ['config', '[ include ]\n'],
    ['config.worktree', '[includeIf "onbranch:main"]\n\tpath = elsewhere\n'],
  ]) {
    const repo = tempRepo(t);
    fs.appendFileSync(path.join(repo, '.git', file), text);
    assert.deepEqual(await readWith(repo).then(({ result, runs }) => [result, runs]), [UNAVAILABLE, []], text);
  }
});

test('a configuration file over 1 MiB is refused whole, an include past the first MiB too', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  fs.appendFileSync(path.join(repo, '.git', 'config'), `${'# padding\n'.repeat(110_000)}[include]\n\tpath = elsewhere\n`);
  const { result, runs } = await readWith(repo);
  assert.deepEqual([result, runs], [UNAVAILABLE, []]);
});

test('a .git file or commondir naming a share or device path gets no git run', NEEDS_GIT, async (t) => {
  for (const share of SHARES) {
    const repo = tempRepo(t);
    fs.rmSync(path.join(repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git'), `gitdir: ${share}\n`);
    const { result, runs } = await readWith(repo);
    assert.deepEqual([result, runs], [UNAVAILABLE, []], share);

    const common = tempRepo(t);
    fs.writeFileSync(path.join(common, '.git', 'commondir'), `${share}\n`);
    const second = await readWith(common);
    assert.deepEqual([second.result, second.runs], [UNAVAILABLE, []], share);
  }
});

test('object alternates naming a share, quoted, or naming one further down the chain get no git run', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-alternates-');
  const middle = makeRepo(path.join(dir, 'middle'));
  const middleObjects = path.join(middle, '.git', 'objects');
  fs.writeFileSync(path.join(middleObjects, 'info', 'alternates'), `${SHARES[0]}\n`);
  for (const line of [...SHARES, `"${middleObjects}"`, middleObjects]) {
    const repo = tempRepo(t);
    fs.writeFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), `${line}\n`);
    const { result, runs } = await readWith(repo);
    assert.deepEqual([result, runs], [UNAVAILABLE, []], line);
  }
});

test('a share path in the repository configuration gets only the listing, a share remote URL is no reason to refuse', NEEDS_GIT, async (t) => {
  // The listing is the one git gives for such a configuration (vcs-status-config-list.test.js):
  // a git that ran with it would open the path, so no git runs here but the spied ones.
  const read = async (scope, key, value) => {
    const spy = spawnSpy([]);
    const real = createGitRunner({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
    const runGit = async (dir, args, options) => {
      const result = await real(dir, args, options);
      return args[0] === 'config' ? { ...result, stdout: Buffer.from(`${scope}\0${key}\n${value}\0`) } : result;
    };
    const result = await createLocalGitStatusCollector({ runGit }).read(tempRepo(t));
    return [result.ok || result, spy.subcommands()];
  };
  for (const [key, value] of [
    ['core.worktree', SHARES[0]], ['core.excludesfile', SHARES[1]], ['core.attributesfile', SHARES[2]],
    ['diff.orderfile', SHARES[3]], ['blame.ignorerevsfile', '  //host.invalid/share/revs'],
    ['core.hookspath', '/net/host.invalid/share'], ['blame.ignorerevsfile', '%(prefix)///host.invalid/share/x'],
    ['commit.template', '../../../../net/host.invalid/x'], ['extensions.refstorage', 'files:////host.invalid/share/x'],
    // Git reads the extension only at repository format 1, which a git that does not know it refuses.
    ['extensions.submodulepathconfig', 'true'], ['submodule.sub.gitdir', 'modules/sub'],
  ]) {
    assert.deepEqual(await read('local', key, value), [UNAVAILABLE, ['config']], key);
    assert.deepEqual(await read('worktree', key, value), [UNAVAILABLE, ['config']], key);
  }
  assert.deepEqual(await read('global', 'core.excludesfile', SHARES[0]), [true, ['config', 'ls-files', 'status']]);
  for (const key of ['remote.origin.url', 'remote.origin.pushurl', 'submodule.sub.url', 'url.//host.invalid/.insteadof']) {
    assert.deepEqual(await read('local', key, SHARES[1]), [true, ['config', 'ls-files', 'status']], key);
  }
  assert.deepEqual(await read('local', 'core.worktree', '../../../sub'), [true, ['config', 'ls-files', 'status']]);
  // The hooks folder is pinned on git's command line, so git opens none the repository names.
  assert.deepEqual(await read('local', 'core.hookspath', '../.githooks'), [true, ['config', 'ls-files', 'status']]);
});

test('a repository configuration that names a submodule git folder gets only the listing, a local one too', NEEDS_GIT, async (t) => {
  for (const text of [
    '[submodule "sub"]\n\tgitdir = modules/sub\n',
    `[submodule "sub"]\n\tgitdir = ${path.join(tempDir(t, 'au-module-folder-'), 'sub').split(path.sep).join('/')}\n`,
  ]) {
    const repo = tempRepo(t);
    fs.appendFileSync(path.join(repo, '.git', 'config'), text);
    const { result, runs } = await readWith(repo, ['config']);
    assert.deepEqual([result, runs], [UNAVAILABLE, ['config']], text);
  }
});

test('a submodule folder read as a project gets its status, though its configuration names the work tree with ..', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-submodule-project-');
  const upstream = makeRepo(path.join(dir, 'upstream'));
  const repo = makeRepo(path.join(dir, 'repo'));
  git(repo, ['submodule', 'add', '-q', upstream, 'sub']);
  assert.match(fs.readFileSync(path.join(repo, '.git', 'modules', 'sub', 'config'), 'utf8'), /worktree = \.\.\//);

  const { result, runs } = await readWith(path.join(repo, 'sub'), ['config', 'ls-files', 'status']);

  assert.deepEqual([result.ok, result.git && result.git.dirty, runs], [true, false, ['config', 'ls-files', 'status']]);
});

test('a link inside .git is read and its target held to the rule: one to a share gets no git run', NEEDS_GIT, async (t) => {
  for (const name of ['HEAD', 'config', 'objects', 'index', path.join('refs', 'heads')]) {
    const repo = tempRepo(t);
    const links = { [path.join(repo, '.git', name)]: SHARE };
    await t.test(name, async (st) => {
      fakeLinks(st, links);
      listedAsLinks(st, links);
      const { result, runs } = await readWith(repo);
      assert.deepEqual([result, runs], [UNAVAILABLE, []]);
    });
  }
});

test('a link inside .git to a local folder is followed, not refused', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const info = path.join(repo, '.git', 'info');
  const moved = path.join(path.dirname(repo), 'info-elsewhere');
  fs.renameSync(info, moved);
  // A junction on Windows needs no privilege; elsewhere the type is ignored.
  fs.symlinkSync(moved, info, 'junction');
  const { result, runs } = await readWith(repo, ['config', 'ls-files', 'status']);
  assert.deepEqual([result.ok, runs], [true, ['config', 'ls-files', 'status']]);
});

/**
 * A collector over real git for the spied subcommands, which calls `change(subcommand)` once each
 * git run returns; with `warm`, one read first, before any change.
 */
async function changeDuring(repo, change, { warm = false } = {}) {
  const spy = spawnSpy(['config', 'ls-files', 'status']);
  const real = createGitRunner({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  let changing = false;
  const runGit = async (dir, args, options) => {
    const result = await real(dir, args, options);
    if (changing) change(args[0]);
    return result;
  };
  const collector = createLocalGitStatusCollector({ runGit });
  if (warm) assert.equal((await collector.read(repo)).ok, true);
  changing = true;
  const before = spy.runs.length;
  const result = await collector.read(repo);
  return [result, spy.subcommands().slice(before)];
}

const include = (repo) => fs.appendFileSync(path.join(repo, '.git', 'config'), '[include]\n\tpath = elsewhere\n');

test('the repository is looked at again after the listing: a change then gets no further run', NEEDS_GIT, async (t) => {
  for (const warm of [false, true]) {
    const repo = tempRepo(t);
    const outcome = await changeDuring(repo, (ran) => ran === 'config' && include(repo), { warm });
    assert.deepEqual(outcome, [UNAVAILABLE, ['config']], `gitlinks kept: ${warm}`);
  }
});

test('the repository is looked at again after ls-files: a change then gets no status', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const outcome = await changeDuring(repo, (ran) => ran === 'ls-files' && include(repo));
  assert.deepEqual(outcome, [UNAVAILABLE, ['config', 'ls-files']]);
});

test('a linked work tree\'s common folder is looked at again after the listing: a link at its top then gets no further run', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const worktree = path.join(path.dirname(repo), 'wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'wt', worktree]);
  const packed = path.join(repo, '.git', 'packed-refs');
  fs.writeFileSync(packed, '');
  const outcome = await changeDuring(worktree, (ran) => {
    if (ran !== 'config') return;
    fakeLinks(t, { [packed]: SHARE });
    listedAsLinks(t, { [packed]: SHARE });
  });
  assert.deepEqual(outcome, [UNAVAILABLE, ['config']]);
});

test('a repository with other alternates after the listing than the ones walked gets no further run', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const alternate = path.join(path.dirname(repo), 'alternate', 'objects');
  fs.mkdirSync(alternate, { recursive: true });
  const outcome = await changeDuring(repo, (ran) => ran === 'config'
    && fs.writeFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), `${alternate}\n`));
  assert.deepEqual(outcome, [UNAVAILABLE, ['config']]);
});

test('a repository that is another one after the listing, though as local, gets no further run', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const moved = path.join(path.dirname(repo), 'moved.git');
  const outcome = await changeDuring(repo, (ran) => {
    if (ran !== 'config') return;
    fs.renameSync(path.join(repo, '.git'), moved);
    fs.writeFileSync(path.join(repo, '.git'), `gitdir: ${moved}\n`);
  });
  assert.deepEqual(outcome, [UNAVAILABLE, ['config']]);
});

test('the index is stat\'d only after a look walked it: a link there to a share is never followed', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const index = path.join(repo, '.git', 'index');
  /** @type {string[] | null} */
  let stats = null;
  const outcome = await changeDuring(repo, (ran) => {
    if (ran !== 'config') return;
    fakeLinks(t, { [index]: SHARE });
    listedAsLinks(t, { [index]: SHARE });
    stats = watchPaths(t, fs, 'statSync');
  }, { warm: true });
  assert.deepEqual([outcome, stats && stats.filter((p) => p === index)], [[UNAVAILABLE, ['config']], []]);
});

test('a repository whose parent folder holds the path delimiter gets no git run, since git would split its ceiling there', NEEDS_GIT, async (t) => {
  const repo = makeRepo(path.join(tempDir(t, 'au-delimiter-'), `a${path.delimiter}b`, 'repo'));
  const { result, runs } = await readWith(repo);
  assert.deepEqual([result, runs], [UNAVAILABLE, []]);
});

test('where .git is no repository, the root git would read as a bare one is held to the rule too', NEEDS_GIT, async (t) => {
  const prepare = () => {
    const repo = tempRepo(t);
    fs.rmSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'));
    fs.writeFileSync(path.join(repo, 'HEAD'), 'ref: refs/heads/main\n');
    return repo;
  };
  const named = prepare();
  fs.writeFileSync(path.join(named, 'commondir'), `${SHARES[0]}\n`);
  assert.deepEqual(await readWith(named).then(({ result, runs }) => [result, runs]), [UNAVAILABLE, []]);
  for (const name of ['objects', 'refs']) {
    const repo = prepare();
    await t.test(name, async (st) => {
      fakeLinks(st, { [path.join(repo, name)]: SHARE });
      const { result, runs } = await readWith(repo);
      assert.deepEqual([result, runs], [UNAVAILABLE, []]);
    });
  }
});

const aboveTemp = (dir) => {
  for (let at = path.dirname(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return null;
  }
};

test('a bare repository as the project folder gets no git run', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-bare-');
  if (aboveTemp(dir)) return t.skip('a folder above the temporary folder holds .git');
  const bare = path.join(dir, 'bare');
  makeRepo(bare);
  fs.renameSync(path.join(bare, '.git'), path.join(dir, 'bare.git'));
  fs.rmSync(bare, { recursive: true });
  const { result, runs } = await readWith(path.join(dir, 'bare.git'), ['config', 'status']);
  assert.deepEqual([result, runs], [{ ok: false, code: 'NOT_REPOSITORY' }, []]);
});
