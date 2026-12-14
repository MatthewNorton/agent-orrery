'use strict';

// The walk below a repository's git folders (walk.js): a link anywhere below them is held to the
// local-path rule before git runs, and the walk stops at its caps. Links to a share are faked
// (fake-links.js); links to a local folder are junctions, which Windows makes without a privilege.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { createWalk, MAX_FOLDERS, MAX_ENTRIES, MAX_LINKS } = require('../src/main/vcs-status/walk');
const { tempDir } = require('./support/main-wiring');
const { SHARE, fakeLinks, listedAsLinks, virtualDisk } = require('./support/fake-links');
const { NEEDS_GIT, collectorEnv, git, makeRepo, tempRepo, spawnSpy } = require('./support/git-fixtures');

const UNAVAILABLE = { ok: false, code: 'PROJECT_UNAVAILABLE' };
const ALL_RUNS = ['config', 'ls-files', 'status'];

/** Reads `repo` with only the git subcommands in `allow` started for real. */
async function readWith(repo, allow = []) {
  const spy = spawnSpy(allow);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  const result = await collector.read(repo);
  return [result.ok || result, spy.subcommands()];
}

/** A file at each of `names` under `dir`, each then faked as a link to a share. */
function shareLinks(t, dir, names) {
  const links = {};
  for (const name of names) {
    const at = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, '');
    links[at] = SHARE;
  }
  fakeLinks(t, links);
  listedAsLinks(t, links);
}

test('a link to a share anywhere below the git folder gets no git run, not only at its top', NEEDS_GIT, async (t) => {
  for (const name of [
    'refs/heads/f/x', 'objects/ab/cdef0123', 'logs/refs/stash', 'refs/remotes/origin/main', 'refs/tags/v1',
    'objects/info/commit-graphs/graph-x.graph', 'objects/pack/multi-pack-index.d/x.midx', 'reftable/x.ref',
    'refs/heads/modules/x', 'worktrees/wt/HEAD',
  ]) {
    const repo = tempRepo(t);
    await t.test(name, async (st) => {
      shareLinks(st, path.join(repo, '.git'), [name]);
      assert.deepEqual(await readWith(repo), [UNAVAILABLE, []]);
    });
  }
});

test('below a gitlink\'s git folder too, but for its objects, which status never reads', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-walk-gitlink-');
  const upstream = makeRepo(path.join(dir, 'upstream'));
  const repo = makeRepo(path.join(dir, 'repo'));
  git(repo, ['submodule', 'add', '-q', upstream, 'sub']);
  git(repo, ['commit', '-q', '-m', 'sub']);
  const modules = path.join(repo, '.git', 'modules');
  await t.test('refs', async (st) => {
    shareLinks(st, path.join(modules, 'sub'), ['refs/heads/f/x']);
    assert.deepEqual(await readWith(repo, ALL_RUNS), [UNAVAILABLE, ['config', 'ls-files']]);
  });
  // Nor does git read the Git LFS and git-annex stores.
  await t.test('never read', async (st) => {
    shareLinks(st, path.join(repo, '.git'), ['modules/sub/objects/ab/x', 'lfs/objects/ab/cd/x', 'annex/objects/ab/x']);
    assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  });
  // Status reads a module folder no gitlink's .git names when a gitlink's .git fails git's check.
  await t.test('another module folder', async (st) => {
    git(repo, ['init', '-q', '--bare', path.join(modules, 'other')]);
    shareLinks(st, path.join(modules, 'other'), ['refs/heads/x']);
    assert.deepEqual(await readWith(repo, ALL_RUNS), [UNAVAILABLE, ['config', 'ls-files']]);
  });
});

test('below a gitlink\'s own .git folder too, which no modules folder holds', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const sub = makeRepo(path.join(repo, 'sub'));
  git(repo, ['update-index', '--add', '--cacheinfo', `160000,${git(sub, ['rev-parse', 'HEAD'])},sub`]);
  git(repo, ['commit', '-q', '-m', 'gitlink']);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  shareLinks(t, path.join(sub, '.git'), ['refs/heads/f/x']);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [UNAVAILABLE, ['config', 'ls-files']]);
});

test('without a gitlink in the index, the modules folder is not read', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  shareLinks(t, path.join(repo, '.git', 'modules'), ['other/refs/heads/x', 'loose-file']);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
});

test('the repository and its gitlinks are looked at again after the gitlinks\' walk: a change during it gets no status', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-walk-again-');
  const upstream = makeRepo(path.join(dir, 'upstream'));
  const repo = makeRepo(path.join(dir, 'repo'));
  git(repo, ['submodule', 'add', '-q', upstream, 'sub']);
  git(repo, ['commit', '-q', '-m', 'sub']);
  const gitDir = path.join(repo, '.git');
  const subGitDir = path.join(gitDir, 'modules', 'sub');
  /** Reads `repo`, with `change` made as the walk opens the folder `at`. */
  const readChanging = async (st, at, change) => {
    const opendir = fs.promises.opendir;
    let changed = false;
    st.mock.method(fs.promises, 'opendir', async (folder, options) => {
      if (!changed && path.resolve(String(folder)) === at) {
        changed = true;
        change(st);
      }
      return opendir.call(fs.promises, folder, options);
    });
    const read = await readWith(repo, ALL_RUNS);
    return [changed, ...read];
  };
  const include = (st) => {
    const config = path.join(gitDir, 'config');
    const kept = fs.readFileSync(config);
    st.after(() => fs.writeFileSync(config, kept));
    fs.appendFileSync(config, '[include]\n\tpath = elsewhere\n');
  };
  assert.deepEqual(await readChanging(t, subGitDir, () => {}), [true, true, ALL_RUNS]);
  await t.test('the repository, during its own walk', async (st) => {
    assert.deepEqual(await readChanging(st, gitDir, include), [true, UNAVAILABLE, []]);
  });
  await t.test('the repository, during the gitlinks\' walk', async (st) => {
    assert.deepEqual(await readChanging(st, subGitDir, include), [true, UNAVAILABLE, ['config', 'ls-files']]);
  });
  await t.test('a gitlink, during the gitlinks\' walk', async (st) => {
    assert.deepEqual(await readChanging(st, subGitDir, (sst) => fakeLinks(sst, { [path.join(repo, 'sub', '.git')]: SHARE })),
      [true, UNAVAILABLE, ['config', 'ls-files']]);
  });
});

test('below each alternate object folder too', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  const alternate = path.join(path.dirname(repo), 'alternate', 'objects');
  fs.mkdirSync(alternate, { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), `${alternate}\n`);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  shareLinks(t, alternate, ['ab/cdef0123']);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [UNAVAILABLE, []]);
});

test('a link to a local folder below the git folder is walked in turn: git reads through it', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  git(repo, ['branch', 'f/g/x']);
  const moved = path.join(path.dirname(repo), 'moved-g');
  fs.renameSync(path.join(repo, '.git', 'refs', 'heads', 'f', 'g'), moved);
  // A junction on Windows needs no privilege; elsewhere the type is ignored.
  fs.symlinkSync(moved, path.join(repo, '.git', 'refs', 'heads', 'f', 'g'), 'junction');
  assert.deepEqual(await readWith(repo, ALL_RUNS), [true, ALL_RUNS]);
  shareLinks(t, moved, ['y']);
  assert.deepEqual(await readWith(repo, ALL_RUNS), [UNAVAILABLE, []]);
});

test('a ref that is a link to a local file is followed by git and passed by the walk', NEEDS_GIT, async (t) => {
  const repo = tempRepo(t);
  git(repo, ['branch', 'f/x']);
  const ref = path.join(repo, '.git', 'refs', 'heads', 'f', 'x');
  const moved = path.join(path.dirname(repo), 'moved-ref');
  fs.renameSync(ref, moved);
  try {
    fs.symlinkSync(moved, ref, 'file');
  } catch {
    fs.renameSync(moved, ref);
    return t.skip('a file link needs a privilege here');
  }
  git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/f/x']);
  const collector = createLocalGitStatusCollector({ env: collectorEnv() });
  const result = await collector.read(repo);
  assert.deepEqual([result.ok, result.git && result.git.branch], [true, 'f/x']);
});

/**
 * A walk over a disk of its own: `tree` maps each folder to its entries, [name, kind, target?]; a
 * link's real path is its target's, unless `real` gives another. A folder `errors` names fails to
 * open with that code.
 */
function walkOver(tree, { files = [], errors = {}, real = {} } = {}) {
  const links = {};
  for (const [folder, entries] of Object.entries(tree)) {
    for (const [name, kind, target] of entries) if (kind === 'link') links[path.posix.join(folder, name)] = target;
  }
  const disk = virtualDisk(links, { files, real: { ...links, ...real } });
  disk.fsImpl.promises.opendir = async (folder) => {
    if (Object.hasOwn(errors, folder)) throw Object.assign(new Error(errors[folder]), { code: errors[folder] });
    const list = (tree[folder] || []).map(([name, kind]) => ({
      name: Buffer.isBuffer(name) ? name : Buffer.from(name),
      isSymbolicLink: () => kind === 'link',
      isDirectory: () => kind === 'folder',
    }));
    let next = 0;
    return { read: async () => list[next++] || null, close: async () => {} };
  };
  const walk = createWalk({ platform: 'linux', fsImpl: disk.fsImpl });
  return walk.repository({ ok: true, root: '/srv/project', gitDir: '/srv/project/.git', commonDir: '/srv/project/.git', alternates: [] });
}

test('the walk refuses past its caps on entries, folders and links in one read', async () => {
  const entries = (count, kind = 'file', prefix = 'e') => Array.from({ length: count }, (_, index) => [`${prefix}${index}`, kind]);
  assert.equal(await walkOver({ '/srv/project/.git': entries(MAX_ENTRIES) }), true);
  assert.equal(await walkOver({ '/srv/project/.git': entries(MAX_ENTRIES + 1) }), false);
  // The git folder is a folder of its own.
  assert.equal(await walkOver({ '/srv/project/.git': entries(MAX_FOLDERS - 1, 'folder') }), true);
  assert.equal(await walkOver({ '/srv/project/.git': entries(MAX_FOLDERS, 'folder') }), false);
  const links = (count) => Array.from({ length: count }, (_, index) => [`l${index}`, 'link', '/srv/target']);
  assert.equal(await walkOver({ '/srv/project/.git': links(MAX_LINKS) }, { files: ['/srv/target'] }), true);
  assert.equal(await walkOver({ '/srv/project/.git': links(MAX_LINKS + 1) }, { files: ['/srv/target'] }), false);
});

test('the walk refuses a name no text gives back, and walks a linked folder once however many links lead to it', async () => {
  assert.equal(await walkOver({ '/srv/project/.git': [[Buffer.from([0x48, 0xff]), 'file']] }), false);
  // Both links lead to /srv/shared, whose own link leads to a share.
  const shared = [['l0', 'link', '/srv/shared'], ['l1', 'link', '/srv/shared']];
  assert.equal(await walkOver({ '/srv/project/.git': shared, '/srv/shared': [['x', 'file']] }), true);
  assert.equal(await walkOver({ '/srv/project/.git': shared, '/srv/shared': [['x', 'link', '//host/share']] }), false);
  // A link back to a folder walked already ends there; walked again, it would loop to the caps.
  assert.equal(await walkOver({ '/srv/project/.git': [['refs', 'folder']], '/srv/project/.git/refs': [['loop', 'link', '/srv/project/.git']] }), true);
});

test('the walk refuses a link whose real path is a share, though the link names a local folder: a mapped network drive', async () => {
  const tree = { '/srv/project/.git': [['m', 'link', '/srv/mapped']], '/srv/mapped': [['x', 'file']] };
  assert.equal(await walkOver(tree), true);
  // On Windows realpath answers \\host\share\x for a mapped drive; here, a network path by the rule.
  assert.equal(await walkOver(tree, { real: { '/srv/project/.git/m': '/net/host/share/x' } }), false);
  // A real path with a link along it is no real path.
  const linked = walkOver({ ...tree, '/srv': [['mapped', 'link', '/srv/elsewhere']] }, { real: { '/srv/project/.git/m': '/srv/mapped' } });
  assert.equal(await linked, false);
});

test('the walk passes a folder gone before it was opened, and refuses one it may not open', async () => {
  const tree = { '/srv/project/.git': [['refs', 'folder']] };
  assert.equal(await walkOver(tree, { errors: { '/srv/project/.git/refs': 'ENOENT' } }), true);
  assert.equal(await walkOver(tree, { errors: { '/srv/project/.git/refs': 'EACCES' } }), false);
});
