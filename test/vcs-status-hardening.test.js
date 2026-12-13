'use strict';

// What git may start or read while the collector reads a project's status, shown with real git on
// repositories made offline: a marker records any program the repository names that git ran.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { tempDir } = require('./support/main-wiring');
const {
  NEEDS_GIT, collectorEnv, git, setConfig, makeRepo, touch, marker, markers,
} = require('./support/git-fixtures');

const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n';

test('a missing object is not fetched from a promisor remote: no fetch, no transport program, status unavailable', NEEDS_GIT, async (t) => {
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

test('a repository fsmonitor program never runs', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-fsmonitor-');
  const log = path.join(dir, 'markers.txt');
  const repo = makeRepo(path.join(dir, 'repo'));
  setConfig(path.join(repo, '.git', 'config'), 'core.fsmonitor', marker(log, 'fsmonitor', { exit: 1 }));
  touch(path.join(repo, 'tracked.txt'));

  const result = await createLocalGitStatusCollector({ env: collectorEnv() }).read(repo);

  assert.equal(result.ok, true);
  assert.deepEqual(markers(log), []);
});

test('no filter driver runs: clean and process filters, one chosen in info/attributes, one named x=y', NEEDS_GIT, async (t) => {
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

test('a filter defined only in the system configuration does not run either', NEEDS_GIT, async (t) => {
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

test('no hook runs: neither one in .git/hooks nor one set in the configuration', NEEDS_GIT, async (t) => {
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
