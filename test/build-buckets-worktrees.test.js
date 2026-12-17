'use strict';

// An edit inside a Claude Code worktree of the project (.claude/worktrees/<name>/) counts as an
// edit of the same path in the project: its folder's planet grows, and the file is named as there.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { projectFileOf } = require('../src/main/build-buckets');
const { relativeInside } = require('../src/main/path-safety');
const { SEC, T0, CODEX_SESSION, ofType, claude, codex } = require('./support/transcripts');
const { runBoth } = require('./support/both-models');

const POSIX = { path: '/home/alice/code/orion' };
const WINDOWS = { path: 'C:\\Users\\alice\\code\\orion' };

test('a file in a worktree of the project is the same path in the project, a worktree root file a root file', () => {
  assert.equal(projectFileOf(POSIX, '.claude/worktrees/fix-x/src/renderer/a.js', '/'), 'src/renderer/a.js');
  assert.equal(projectFileOf(POSIX, '.claude/worktrees/fix-x/README.md', '/'), 'README.md');
  assert.equal(projectFileOf(WINDOWS, '.claude\\worktrees\\fix-x\\src\\renderer\\a.js', '\\'), 'src\\renderer\\a.js');
  assert.equal(projectFileOf(WINDOWS, '.claude\\worktrees\\fix-x\\README.md', '\\'), 'README.md');
  // A worktree's name may be any one plain segment.
  assert.equal(projectFileOf(POSIX, '.claude/worktrees/agent-a5c.e/test/x.test.js', '/'), 'test/x.test.js');
});

test('other paths, and a worktree-looking folder deeper in a path, stay as they are', () => {
  for (const rel of [
    'src/a.js', 'README.md', '.claude/settings.json', '.claude/agents/x.md', '.claude/worktrees', '.claude/worktrees/fix-x',
    'src/.claude/worktrees/fix-x/a.js', 'vendor/pkg/.claude/worktrees/w/src/a.js', 'claude/worktrees/fix-x/a.js',
    '.claude/worktree/fix-x/a.js', '.claude/worktrees-old/fix-x/a.js',
  ]) {
    assert.equal(projectFileOf(POSIX, rel, '/'), rel, rel);
    const windows = rel.replaceAll('/', '\\');
    assert.equal(projectFileOf(WINDOWS, windows, '\\'), windows, windows);
  }
  // A path in the other separator than the one asked for is one segment.
  assert.equal(projectFileOf(WINDOWS, '.claude/worktrees/fix-x/src/a.js', '\\'), '.claude/worktrees/fix-x/src/a.js');
});

test('a worktree under a root that ignores case is found in any casing; under a POSIX root only as written', () => {
  assert.equal(projectFileOf(WINDOWS, '.Claude\\WorkTrees\\Fix-X\\Src\\a.js', '\\'), 'Src\\a.js');
  assert.equal(projectFileOf({ path: 'c:/users/alice/orion' }, '.CLAUDE/WORKTREES/fix-x/src/a.js', '/'), 'src/a.js');
  for (const rel of ['.Claude/worktrees/fix-x/src/a.js', '.claude/Worktrees/fix-x/src/a.js']) {
    assert.equal(projectFileOf(POSIX, rel, '/'), rel, rel);
  }
});

test('Security: what is left of a worktree path is never absolute, a drive, empty, or holds . or ..', () => {
  const kept = [
    '.claude/worktrees/../x', '.claude/worktrees/../x/a.js', '.claude/worktrees/./src/a.js', '.claude/worktrees//src/a.js',
    '.claude/worktrees/fix-x/', '.claude/worktrees/fix-x//etc/passwd', '.claude/worktrees/fix-x/../../x.js',
    '.claude/worktrees/fix-x/src/../../../x.js', '.claude/worktrees/fix-x/./a.js', '.claude/worktrees/fix-x/C:/Windows/x.dll',
    '.claude/worktrees/fix-x/c:x.js', '.claude/worktrees/fix-x/\\\\host\\share\\x', '.claude/worktrees/fix-x/src\\..\\..\\x',
    '.claude/worktrees/a\\b/src/x.js', '.claude/worktrees/a\0b/src/x.js',
  ];
  for (const rel of kept) assert.equal(projectFileOf(POSIX, rel, '/'), rel, JSON.stringify(rel));
  for (const rel of ['.claude\\worktrees\\fix-x\\C:\\Windows\\x.dll', '.claude\\worktrees\\..\\x\\a.js', '.claude\\worktrees\\fix-x\\\\x']) {
    assert.equal(projectFileOf(WINDOWS, rel, '\\'), rel, JSON.stringify(rel));
  }
  assert.equal(projectFileOf(POSIX, '', '/'), '');
  // What relativeInside makes of a hostile path inside the project, then this rule: a path inside it.
  const inside = relativeInside(POSIX.path, `${POSIX.path}/.claude/worktrees/../../../etc/passwd`, { separator: '/' });
  assert.equal(inside, null);
  const folded = relativeInside(POSIX.path, `${POSIX.path}/.claude/worktrees/fix-x/../../src/a.js`, { separator: '/' });
  assert.equal(projectFileOf(POSIX, folded, '/'), '.claude/src/a.js');
});

// The live Tracker names a file with the host's separator, history with '/'.
const slash = (file) => file.replaceAll('\\', '/');

test('both models count a worktree edit in the project\'s own folder and name the file as in the project', async (t) => {
  const worktree = (dir, ...parts) => path.join(dir, '.claude', 'worktrees', 'fix-x', ...parts);
  const { live, replay } = await runBoth(t, {
    records: (dir) => [
      claude.prompt(dir, T0),
      claude.tool(dir, T0 + 1 * SEC, 'toolu_a', 'Edit', { file_path: worktree(dir, 'src', 'renderer', 'a.js') }),
      claude.result(dir, T0 + 2 * SEC, 'toolu_a'),
      claude.tool(dir, T0 + 3 * SEC, 'toolu_b', 'Write', { file_path: worktree(dir, 'README.md') }),
      claude.result(dir, T0 + 4 * SEC, 'toolu_b'),
      claude.tool(dir, T0 + 5 * SEC, 'toolu_c', 'Edit', { file_path: path.join(dir, '.claude', 'settings.json') }),
      claude.result(dir, T0 + 6 * SEC, 'toolu_c'),
    ],
  });
  for (const [name, side] of [['live', live], ['history', replay]]) {
    assert.deepEqual(ofType(side.events, 'build').map((event) => [event.bucket, slash(event.file), event.isNew]),
      [['src', 'src/renderer/a.js', true], ['(root)', 'README.md', true], ['.claude', '.claude/settings.json', true]], name);
    assert.deepEqual(side.snapshot.projects[0].planets, ['src', '(root)', '.claude'], name);
    assert.deepEqual(ofType(side.events, 'feed').map((event) => slash(event.entry.text)).filter((text) => text.includes(' building ')),
      ['Claude-1 building src/renderer/a.js in demo', 'Claude-1 building README.md in demo', 'Claude-1 building .claude/settings.json in demo'], name);
  }
});

test('both models count a Codex edit in a worktree of the project in the project\'s own folder', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    records: (dir) => [
      codex.meta(T0, CODEX_SESSION, dir),
      codex.patchCall(T0 + 1 * SEC, 'call-patch'),
      codex.patched(T0 + 2 * SEC, 'call-patch', [path.join(dir, '.claude', 'worktrees', 'fix-x', 'test', 'x.test.js'), path.join(dir, 'test', 'x.test.js')]),
      codex.patchOutput(T0 + 3 * SEC, 'call-patch'),
    ],
  });
  for (const [name, side] of [['live', live], ['history', replay]]) {
    // Two files on disk, so two builds, both in test.
    assert.deepEqual(ofType(side.events, 'build').map((event) => [event.bucket, slash(event.file)]),
      [['test', 'test/x.test.js'], ['test', 'test/x.test.js']], name);
    assert.deepEqual(side.snapshot.projects[0].planets, ['test'], name);
  }
});
