'use strict';

// What git may start or read while the collector reads a project's status, shown with real git on
// repositories made offline: a marker records any program the repository names that git ran.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { createGitRunner } = require('../src/main/vcs-status/runner');
const { CONFIG_LIST_ARGS, parseConfigList, overridesFor } = require('../src/main/vcs-status/config-list');
const { tempDir } = require('./support/main-wiring');
const {
  NEEDS_GIT, NEEDS_SHELL, collectorEnv, git, setConfig, makeRepo, touch, marker, markers,
} = require('./support/git-fixtures');

const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n';
const ON_WINDOWS = process.platform === 'win32' ? NEEDS_GIT : { skip: 'a local pipe stands in for a share, and GIT_REDIRECT_* is read, on Windows only' };

test('a missing object is not fetched from a promisor remote: no fetch, no transport program, status unavailable', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-lazy-');
  const log = path.join(dir, 'markers.txt');
  const trace = path.join(dir, 'trace.txt');
  const server = makeRepo(path.join(dir, 'server'), { 'a.txt': lines });
  const repo = makeRepo(path.join(dir, 'repo'), { 'a.txt': lines });
  const tree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  git(repo, ['mv', 'a.txt', 'b.txt']);
  fs.appendFileSync(path.join(repo, 'b.txt'), 'one more line\n');
  git(repo, ['add', 'b.txt']);
  // Status compares the index with HEAD's tree, which is gone: a partial clone would fetch it.
  fs.rmSync(path.join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
  const config = path.join(repo, '.git', 'config');
  setConfig(config, 'core.repositoryformatversion', '1');
  setConfig(config, 'extensions.partialClone', 'origin');
  setConfig(config, 'remote.origin.url', server);
  setConfig(config, 'remote.origin.promisor', 'true');
  setConfig(config, 'remote.origin.uploadpack', marker(log, 'uploadpack', { exit: 1 }));

  const collector = createLocalGitStatusCollector({ env: collectorEnv({ GIT_TRACE: trace }) });
  const result = await collector.read(repo);

  assert.equal(result.ok, false);
  assert.deepEqual(markers(log), []);
  assert.deepEqual(markers(trace).filter((line) => /\bfetch\b/.test(line)), []);
});

test('a repository fsmonitor program never runs', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-fsmonitor-');
  const log = path.join(dir, 'markers.txt');
  const repo = makeRepo(path.join(dir, 'repo'));
  setConfig(path.join(repo, '.git', 'config'), 'core.fsmonitor', marker(log, 'fsmonitor', { exit: 1 }));
  touch(path.join(repo, 'tracked.txt'));

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);

  assert.equal(result.ok, true);
  assert.deepEqual(markers(log), []);
});

test('no filter driver runs: clean and process filters, one chosen in info/attributes, one named x=y', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-filters-');
  const log = path.join(dir, 'markers.txt');
  const files = { 'a.txt': 'a\n', 'b.dat': 'b\n', 'c.bin': 'c\n', 'd.raw': 'd\n' };
  const repo = makeRepo(path.join(dir, 'repo'), {
    ...files, '.gitattributes': '*.txt filter=one\n*.dat filter=proc\n*.raw filter=x=y\n',
  });
  fs.writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '*.bin filter=info\n');
  const config = path.join(repo, '.git', 'config');
  setConfig(config, 'filter.one.clean', marker(log, 'clean'));
  setConfig(config, 'filter.proc.process', marker(log, 'process', { exit: 1 }));
  setConfig(config, 'filter.proc.required', 'true');
  setConfig(config, 'filter.info.clean', marker(log, 'info'));
  setConfig(config, 'filter.x=y.clean', marker(log, 'x=y'));
  for (const name of Object.keys(files)) touch(path.join(repo, name));

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);

  assert.deepEqual(markers(log), []);
  assert.equal(result.ok, true);
  assert.equal(result.git.dirty, false);
});

test('an inherited GIT_CONFIG hides no repository filter from the listing: the filter still never runs', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-git-config-');
  const log = path.join(dir, 'markers.txt');
  const empty = path.join(dir, 'empty.gitconfig');
  fs.writeFileSync(empty, '');
  const repo = makeRepo(path.join(dir, 'repo'), { 'a.txt': 'a\n', '.gitattributes': '*.txt filter=repo\n' });
  setConfig(path.join(repo, '.git', 'config'), 'filter.repo.clean', marker(log, 'repo'));
  touch(path.join(repo, 'a.txt'));

  const result = await createLocalGitStatusCollector({ env: collectorEnv({ GIT_CONFIG: empty }) }).read(repo);

  assert.deepEqual(markers(log), []);
  assert.equal(result.ok, true);
});

test('on Windows an inherited GIT_REDIRECT_STDOUT takes no output from the app: a change still counts', ON_WINDOWS, async (t) => {
  const dir = tempDir(t, 'au-redirect-');
  const repo = makeRepo(path.join(dir, 'repo'));
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'changed\n');

  const env = collectorEnv({ GIT_REDIRECT_STDOUT: path.join(dir, 'stdout.txt') });
  const result = await createLocalGitStatusCollector({ env }).read(repo);

  assert.deepEqual([result.ok, result.git && result.git.branch, result.git && result.git.changedFiles], [true, 'main', 1]);
});

test('a filter defined only in the system configuration does not run either', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-system-filter-');
  const log = path.join(dir, 'markers.txt');
  const system = path.join(dir, 'system.gitconfig');
  setConfig(system, 'filter.sys.clean', marker(log, 'system'));
  const repo = makeRepo(path.join(dir, 'repo'), { 'a.sys': 'a\n', '.gitattributes': '*.sys filter=sys\n' });
  touch(path.join(repo, 'a.sys'));

  const env = collectorEnv({ GIT_CONFIG_NOSYSTEM: '', GIT_CONFIG_SYSTEM: system });
  const result = await createLocalGitStatusCollector({ env }).read(repo);

  assert.deepEqual(markers(log), []);
  assert.equal(result.ok, true);
});

test('a submodule is not looked into: its own filter never runs, and a moved submodule commit still counts', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-submodule-');
  const log = path.join(dir, 'markers.txt');
  const repo = makeRepo(path.join(dir, 'repo'));
  const sub = makeRepo(path.join(repo, 'sub'), { 's.txt': 's\n' });
  git(repo, ['update-index', '--add', '--cacheinfo', `160000,${git(sub, ['rev-parse', 'HEAD'])},sub`]);
  fs.writeFileSync(path.join(repo, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n');
  git(repo, ['add', '.gitmodules']);
  git(repo, ['commit', '-q', '-m', 'submodule']);
  const collector = createLocalGitStatusCollector({ env: collectorEnv() });
  // A status that looked into the submodule would run git there, and that git the submodule's filter.
  setConfig(path.join(sub, '.git', 'config'), 'filter.own.clean', marker(log, 'submodule'));
  fs.writeFileSync(path.join(sub, '.gitattributes'), '*.txt filter=own\n');
  touch(path.join(sub, 's.txt'));

  const unmoved = await collector.read(repo);
  git(sub, ['-c', 'filter.own.clean=cat', 'commit', '-q', '--allow-empty', '-m', 'moved']);
  touch(path.join(sub, 's.txt'));
  const moved = await collector.read(repo);

  assert.deepEqual(markers(log), []);
  assert.deepEqual([unmoved.ok, unmoved.git.changedFiles], [true, 0]);
  assert.deepEqual([moved.ok, moved.git.changedFiles], [true, 1]);
});

test('git looks for no repository above the one the app checked: an empty .git inside another repository', NEEDS_GIT, async (t) => {
  const parent = makeRepo(path.join(tempDir(t, 'au-ceiling-'), 'parent'));
  const child = path.join(parent, 'child');
  fs.mkdirSync(path.join(child, '.git'), { recursive: true });

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(child);

  // Not the parent's status: the empty .git is a repository git cannot read.
  assert.deepEqual(result, { ok: false, code: 'GIT_FAILED' });
});

test('the work tree is the folder the app checked, whatever core.worktree names', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-worktree-');
  const repo = makeRepo(path.join(dir, 'repo'), { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  setConfig(path.join(repo, '.git', 'config'), 'core.worktree', other);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);

  // Read in `other`, both files would be missing.
  assert.deepEqual([result.ok, result.git.changedFiles], [true, 1]);
});

test('git opens no .git file in an untracked folder: a pipe it names is never connected to', ON_WINDOWS, async (t) => {
  // Git opens `<gitdir>/HEAD` first; `//./pipe/zz/..` makes that the pipe named HEAD.
  const hits = [];
  const server = net.createServer((socket) => { hits.push('HEAD'); socket.destroy(); });
  const listening = await new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen('\\\\.\\pipe\\HEAD', () => resolve(true));
  });
  if (!listening) return t.skip('another program holds the pipe named HEAD');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const repo = makeRepo(path.join(tempDir(t, 'au-untracked-'), 'repo'));
  fs.mkdirSync(path.join(repo, 'untracked'));
  fs.writeFileSync(path.join(repo, 'untracked', '.git'), 'gitdir: //./pipe/zz/..\n');

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.deepEqual(hits, []);
  assert.deepEqual([result.ok, result.git.changedFiles], [true, 0]);
});

const STATUS = ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no', '--ignore-submodules=dirty'];

/** A repository with a staged file and a stat-dirty one, whose configuration sets `keys`. */
function stagedRepo(t, keys) {
  const dir = tempDir(t, 'au-pins-');
  const repo = makeRepo(path.join(dir, 'repo'), { 'f.txt': 'f\n' });
  fs.writeFileSync(path.join(repo, 'g.txt'), 'g\n');
  git(repo, ['add', 'g.txt']);
  for (const [key, value] of Object.entries(keys(dir))) setConfig(path.join(repo, '.git', 'config'), key, value);
  touch(path.join(repo, 'f.txt'));
  return repo;
}

test('git opens no attributes or order file a repository names, even one spelled past the listing check', NEEDS_GIT, async (t) => {
  // The listing check passes these keys, a `%(prefix)/` value too (NOT_OPENED, config-list.js):
  // git run here shows the pinned keys hold on their own. Read, either file is fatal: the
  // attributes file requires a filter no program runs, the order file is missing.
  const repo = stagedRepo(t, (dir) => {
    fs.writeFileSync(path.join(dir, 'attributes'), 'f.txt filter=probe\n');
    return {
      'core.attributesFile': `%(prefix)/${path.join(dir, 'attributes').split(path.sep).join('/')}`,
      'filter.probe.required': 'true',
      'diff.orderFile': path.join(dir, 'missing-order-file'),
    };
  });

  const result = await createGitRunner({ env: collectorEnv() })(repo, STATUS, { workTree: repo });

  assert.equal(result.ok, true, String(result.code));
  assert.match(String(result.stdout), /\x001 A\. [^\0]* g\.txt\0$/);
});

test('on Windows git opens no pipe a repository names as its attributes, excludes or order file', ON_WINDOWS, async (t) => {
  const keys = ['core.attributesFile', 'core.excludesFile', 'diff.orderFile'];
  const names = keys.map((key) => `au-pin-${process.pid}-${key}`);
  const hits = [];
  const servers = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
    const server = net.createServer((socket) => { hits.push(name); socket.destroy(); });
    server.once('error', reject);
    server.listen(`\\\\.\\pipe\\${name}`, () => resolve(server));
  })));
  t.after(() => Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))));
  const repo = stagedRepo(t, () => Object.fromEntries(keys.map((key, index) => [key, `//./pipe/${names[index]}`])));

  const result = await createGitRunner({ env: collectorEnv() })(repo, STATUS, { workTree: repo });
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.deepEqual([result.ok, hits], [true, []]);
});

test('no hook runs: neither one in .git/hooks nor one set in the configuration', NEEDS_SHELL, async (t) => {
  const dir = tempDir(t, 'au-hooks-');
  const log = path.join(dir, 'markers.txt');
  const repo = makeRepo(path.join(dir, 'repo'));
  const hook = path.join(repo, '.git', 'hooks', 'post-index-change');
  fs.writeFileSync(hook, `#!/bin/sh\n${marker(log, 'hooks-folder', { exit: 0 })}\n`);
  fs.chmodSync(hook, 0o755);
  const config = path.join(repo, '.git', 'config');
  setConfig(config, 'hook.watch.event', 'post-index-change');
  setConfig(config, 'hook.watch.command', marker(log, 'config-hook', { exit: 0 }));
  touch(path.join(repo, 'tracked.txt'));

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);

  assert.deepEqual(markers(log), []);
  assert.equal(result.ok, true);
});

test('the overrides switch a configured hook off by name, and the hooks folder is one git finds nothing in', NEEDS_SHELL, async (t) => {
  // No run of the collector's starts a hook event (status writes no index), so one is started here
  // with the overrides the listing gives, as a later git version's status might start one.
  const dir = tempDir(t, 'au-hook-enabled-');
  const log = path.join(dir, 'markers.txt');
  const repo = makeRepo(path.join(dir, 'repo'));
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, `#!/bin/sh\n${marker(log, 'hooks-folder', { exit: 0 })}\n`);
  fs.chmodSync(hook, 0o755);
  const config = path.join(repo, '.git', 'config');
  setConfig(config, 'hook.watch.event', 'pre-commit');
  setConfig(config, 'hook.watch.command', marker(log, 'config-hook', { exit: 0 }));
  const run = createGitRunner({ env: collectorEnv() });
  const listing = await run(repo, [...CONFIG_LIST_ARGS], { workTree: repo });

  const overrides = overridesFor(parseConfigList(listing.stdout)) || [];
  const result = await run(repo, ['hook', 'run', '--ignore-missing', 'pre-commit'], { workTree: repo, config: overrides });

  assert.deepEqual([result.ok, markers(log)], [true, []]);
});
