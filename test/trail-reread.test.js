'use strict';

// src/main/trail/reread.js: a build crumb stored before an edit in a project's Claude Code worktree
// counted as the same path in the project is worded by today's rule, in its route, its summary and
// its rows alike, and the stored crumb is left as it was.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PANEL, sessionView } = require('../src/main/trail/words');
const { readToday } = require('../src/main/trail/reread');
const { local: L, crumb: { enter, build, end }, trailOf: trail } = require('./support/trail');

const WINDOWS = 'C:\\work\\orion';
const POSIX = '/srv/code/orion';

// A build crumb as the log stored it before the worktree rule: the worktree's path, folder `.claude`.
const old = (ts, file, separator = '/') => ({ ...build(ts, file.replaceAll('/', separator)), bucket: '.claude', key: '.claude' });
const view = (session, root) => sessionView(session, { running: false, parent: null, ...PANEL, root });
const stopsOf = (shown) => shown.route.stops.map((stop) => [stop.planet, stop.key]);
const didOf = (shown) => shown.did.planets.map((planet) => [planet.planet, planet.key, planet.files]);

test('trail reread: an old worktree crumb is a stop and a planet on the project\'s own folder, with either separator', () => {
  for (const [root, separator] of [[POSIX, '/'], [WINDOWS, '\\'], [WINDOWS, '/']]) {
    const session = trail([
      enter(L(9, 0)),
      old(L(9, 1), '.claude/worktrees/fix-x/src/a.js', separator),
      old(L(9, 2), '.claude/worktrees/fix-x/docs/b.md', separator),
      old(L(9, 3), '.claude/worktrees/fix-x/README.md', separator),
      end(L(9, 4), 'done'),
    ]);
    const shown = view(session, root);
    const label = `${root} ${separator}`;
    assert.deepEqual(stopsOf(shown), [['src', 'src'], ['docs', 'docs'], ['(root)', '(root)']], label);
    assert.deepEqual(didOf(shown), [
      ['src', 'src', [`src${separator}a.js`]], ['docs', 'docs', [`docs${separator}b.md`]], ['(root)', '(root)', ['README.md']],
    ], label);
    assert.deepEqual(shown.rows.filter((row) => row.kind === 'edit').map((row) => row.object), ['the top level', 'docs', 'src'], label);
    assert.equal(shown.stats, '3 edits · 3 planets', label);
  }
});

test('trail reread: under a Windows path the folder names fold as the project\'s planets do; under a POSIX path they keep their case', () => {
  const crumbs = [old(L(9, 1), '.Claude\\Worktrees\\fix-x\\Src\\a.js'), old(L(9, 2), '.claude\\worktrees\\fix-y\\src\\b.js')];
  assert.deepEqual(stopsOf(view(trail(crumbs), WINDOWS)), [['Src', 'src'], ['src', 'src']]);
  assert.deepEqual(didOf(view(trail(crumbs), WINDOWS)), [['Src', 'src', ['Src\\a.js']], ['src', 'src', ['src\\b.js']]]);
  // A POSIX project's `.Claude` folder is another folder than `.claude`: those stay as stored.
  const posix = [old(L(9, 1), '.Claude/Worktrees/fix-x/Src/a.js'), old(L(9, 2), '.claude/worktrees/fix-y/Src/b.js')];
  assert.deepEqual(stopsOf(view(trail(posix), POSIX)), [['.claude', '.claude'], ['Src', 'Src']]);
});

test('trail reread: under a POSIX path a backslash is part of a file\'s name, never a separator', () => {
  // One top-level file whose name holds backslashes, as a live build there counts it: a '(root)' file.
  const named = { ...build(L(9, 1), '.claude\\worktrees\\x\\src\\a.js'), bucket: '(root)', key: '(root)' };
  const session = trail([named]);
  assert.equal(readToday(session, POSIX), session);
  assert.deepEqual(stopsOf(view(session, POSIX)), [['(root)', '(root)']]);
});

test('trail reread: a crumb outside a worktree, one with no file, and a project with no path are worded as stored', () => {
  const outside = [
    old(L(9, 1), '.claude/settings.json'),
    old(L(9, 2), '.claude/worktrees/fix-x'),
    old(L(9, 3), '.claude/worktrees/fix-x/../a.js'),
    build(L(9, 4), 'src/a.js'),
  ];
  const home = { ts: L(9, 5), kind: 'build', file: null, bucket: '.', key: null, isNew: false, count: 2, until: L(9, 5) };
  const session = trail([...outside, home]);
  assert.equal(readToday(session, POSIX), session, 'nothing to read again: the session itself');
  assert.deepEqual(stopsOf(view(session, POSIX)), [['.claude', '.claude'], ['src', 'src']]);
  const worktree = trail([old(L(9, 1), '.claude/worktrees/fix-x/src/a.js')]);
  for (const root of [null, undefined, '']) {
    assert.equal(readToday(worktree, root), worktree, String(root));
    assert.deepEqual(stopsOf(view(worktree, root)), [['.claude', '.claude']], String(root));
  }
});

test('trail reread: the stored crumbs are never changed', () => {
  const stored = old(L(9, 1), '.claude/worktrees/fix-x/src/a.js');
  const session = trail([stored]);
  const copy = structuredClone(session);
  const read = readToday(session, POSIX);
  assert.notEqual(read, session);
  assert.deepEqual(read.crumbs[0], { ...stored, file: 'src/a.js', bucket: 'src', key: 'src' });
  assert.deepEqual(session, copy);
});

test('trail reread: the `.claude` planet an old crumb formed is not said of the folder it is read on', () => {
  const formed = { ...old(L(9, 1), '.claude/worktrees/fix-x/src/a.js'), isNew: true };
  const shown = view(trail([enter(L(9, 0)), formed, end(L(9, 2), 'done')]), POSIX);
  assert.deepEqual(shown.rows.find((row) => row.kind === 'edit').words, 'Edited a file in');
  assert.deepEqual(shown.did.planets.map((planet) => [planet.planet, planet.words]), [['src', '1 edit to 1 file']]);
  // A crumb that formed a planet where it is read still says so.
  const here = view(trail([build(L(9, 1), 'src/a.js', { isNew: true })]), POSIX);
  assert.equal(here.did.planets[0].words, 'Formed it with 1 edit to 1 file');
});

test('trail reread: a folder no bucket can hold has no key, as a live build of it would have none', () => {
  const long = 'x'.repeat(300);
  const shown = view(trail([old(L(9, 1), `.claude/worktrees/fix-x/${long}/a.js`)]), POSIX);
  assert.deepEqual(shown.route.stops, []);
  assert.deepEqual(shown.did.planets.map((planet) => [planet.key, planet.words]), [[null, '1 edit to 1 file off the map']]);
});

test('trail reread: a folder whose folded key is longer than the gate keeps has no key', () => {
  // U+0130 lower-cases to two UTF-16 units, so a 255-unit folder name folds to a 510-unit key.
  const folder = '\u0130'.repeat(255);
  const session = trail([old(L(9, 1), `.claude/worktrees/fix-x/${folder}/a.js`)]);
  assert.deepEqual(readToday(session, WINDOWS).crumbs.map((crumb) => crumb.key), [null]);
  assert.deepEqual(view(session, WINDOWS).route.stops, []);
  assert.deepEqual(readToday(session, POSIX).crumbs.map((crumb) => crumb.key), [folder]);
});
