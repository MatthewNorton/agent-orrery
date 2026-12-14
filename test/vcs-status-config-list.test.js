'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseConfigList, remotesOf, overridesFor, namesShare } = require('../src/main/vcs-status/config-list');

const listing = (rows) => Buffer.concat(rows.map(([scope, key, value]) => Buffer.concat([
  Buffer.from(`${scope}\0`), Buffer.isBuffer(key) ? key : Buffer.from(key),
  Buffer.from(value === null ? '\0' : `\n${value}\0`),
])));

test('the listing reads as scope, key and value, a key with no value and a value with a line break included', () => {
  assert.deepEqual(parseConfigList(listing([
    ['system', 'filter.lfs.required', 'true'],
    ['local', 'core.bare', null],
    ['local', 'alias.two', 'first\nsecond'],
  ])), [
    { scope: 'system', key: 'filter.lfs.required', exact: true, value: 'true' },
    { scope: 'local', key: 'core.bare', exact: true, value: null },
    { scope: 'local', key: 'alias.two', exact: true, value: 'first\nsecond' },
  ]);
  assert.deepEqual(parseConfigList(Buffer.alloc(0)), []);
});

test('every filter driver and configured hook named in any scope is switched off by name, a name with = or dots too', () => {
  const entries = parseConfigList(listing([
    ['system', 'filter.lfs.clean', 'git-lfs clean -- %f'],
    ['global', 'filter.lfs.process', 'git-lfs filter-process'],
    ['local', 'filter.x=y.smudge', 'evil'],
    ['worktree', 'filter.a.b.required', 'true'],
    ['command', 'hook.lint.command', 'evil'],
    ['local', 'hook.lint.event', 'post-index-change'],
    ['local', 'filter.plain', 'not a driver setting'],
    ['local', 'remote.origin.url', 'https://github.com/example/project.git'],
  ]));
  assert.deepEqual(overridesFor(entries), [
    ['filter.lfs.clean', ''], ['filter.lfs.smudge', ''], ['filter.lfs.process', ''], ['filter.lfs.required', 'false'],
    ['filter.x=y.clean', ''], ['filter.x=y.smudge', ''], ['filter.x=y.process', ''], ['filter.x=y.required', 'false'],
    ['filter.a.b.clean', ''], ['filter.a.b.smudge', ''], ['filter.a.b.process', ''], ['filter.a.b.required', 'false'],
    ['hook.lint.enabled', 'false'],
  ]);
  assert.deepEqual(remotesOf(entries), [{ name: 'origin', url: 'https://github.com/example/project.git' }]);
  assert.deepEqual(overridesFor([]), []);
});

test('a filter or hook name that is no UTF-8 text, or more names than one run may carry, is refused', () => {
  const latin = Buffer.concat([Buffer.from('filter.caf'), Buffer.from([0xe9]), Buffer.from('.clean')]);
  assert.equal(overridesFor(parseConfigList(listing([['local', latin, 'evil']]))), null);
  // Another section's name may be any bytes: it names no program.
  const branch = Buffer.concat([Buffer.from('branch.caf'), Buffer.from([0xe9]), Buffer.from('.merge')]);
  assert.deepEqual(overridesFor(parseConfigList(listing([['local', branch, 'refs/heads/x']]))), []);
  const many = Array.from({ length: 65 }, (_, index) => ['local', `filter.f${index}.clean`, 'evil']);
  assert.equal(overridesFor(parseConfigList(listing(many))), null);
  assert.equal(overridesFor(parseConfigList(listing(many.slice(0, 64)))).length, 256);
});

test('a repository value git could expand or climb to another path is refused; the work tree, aliases and the pinned files may climb', () => {
  const refused = (scope, key, value) => namesShare([{ scope, key, exact: true, value }]);
  for (const value of [
    '%(prefix)///host.invalid/share/x', '%(prefix)/C:/elsewhere', ' %(prefix)/x', '../../../../net/host.invalid/x',
    'attributes/../../x', '..\\..\\x', '..',
  ]) {
    assert.equal(refused('local', 'blame.ignorerevsfile', value), true, value);
    assert.equal(refused('worktree', 'commit.template', value), true, value);
    assert.equal(refused('global', 'blame.ignorerevsfile', value), false, value);
  }
  for (const value of ['./%(prefix)/x', 'a..b/c', 'attributes', 'C:/Users/fixture/attributes']) {
    assert.equal(refused('local', 'blame.ignorerevsfile', value), false, value);
  }
  assert.equal(refused('local', 'core.worktree', '../../../sub'), false);
  assert.equal(refused('local', 'alias.up', '!cd ../.. && git status'), false);
  assert.equal(refused('local', 'core.worktree', '//host.invalid/share'), true);
  assert.equal(refused('local', 'submodule.sub.url', '../sub.git'), false);
  // Git opens none of these: runner.js pins each on the command line. A share is refused in any key.
  for (const key of ['core.hookspath', 'core.attributesfile', 'core.excludesfile', 'diff.orderfile']) {
    assert.deepEqual(['../.githooks', '%(prefix)/x', '//host.invalid/share', '\\\\host.invalid\\share'].map((value) => refused('local', key, value)),
      [false, false, true, true], key);
  }
});

test('a submodule git folder the repository configuration names is refused whatever the value, none included', () => {
  const refused = (scope, key, value) => namesShare(parseConfigList(listing([[scope, key, value]])));
  for (const [key, value] of [
    ['submodule.sub.gitdir', 'modules/sub'], ['submodule.a.b.gitdir', '/srv/elsewhere'], ['submodule.sub.gitdir', null],
    ['extensions.submodulepathconfig', 'true'], ['extensions.submodulepathconfig', 'false'], ['extensions.submodulepathconfig', null],
  ]) {
    assert.deepEqual(['local', 'worktree', 'global'].map((scope) => refused(scope, key, value)), [true, true, false], `${key} ${value}`);
  }
  for (const key of ['submodule.sub.path', 'submodule.gitdir', 'submodule.sub.gitdirx', 'extensions.worktreeconfig']) {
    assert.equal(refused('local', key, 'x'), false, key);
  }
});

test('a refStorage extension passes only as a format name: a payload names where status reads refs', () => {
  const refused = (value) => namesShare([{ scope: 'local', key: 'extensions.refstorage', exact: true, value }]);
  assert.deepEqual(['files', 'reftable', ' reftable '].map(refused), [false, false, false]);
  assert.deepEqual(['files:///C:/elsewhere', 'reftable:///srv/refs', 'reftable://', 'files:refs', 'other'].map(refused),
    [true, true, true, true, true]);
});
