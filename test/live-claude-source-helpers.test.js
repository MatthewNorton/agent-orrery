'use strict';

// src/main/live/claude-source.js and claude-records.js, through the Tracker: a session's helpers
// (subagents), whose transcripts Claude Code writes to `<session>/subagents/agent-<hex>.jsonl`.
// Their verified edits count as the session's own; nothing else in them is applied. Where they are
// read from: live-claude-source-helpers-folders.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SEC, MIN, T0, SLUG, SHIP_ID, CLAUDE_SESSION, appendJsonl, createWorld, ofType, pick, claude,
} = require('./support/transcripts');
const { startClaude, appendAndPoll, pollAt, sweepAt, shipOf } = require('./support/live-session');
const { edit, buildsOf, writtenSince, withHelper } = require('./support/helper-session');
const { resolveTerminalTarget } = require('../src/main/terminal/target');

const inWorktree = (dir, ...parts) => path.join(dir, '.claude', 'worktrees', 'helper-one', ...parts);

test('helper: an edit counts as its session\'s own: one build on the session\'s ship, from a worktree onto the real folder', (t) => {
  const helper = withHelper(t);
  const { dir, tracker } = helper;
  const events = appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', inWorktree(dir, 'src', 'a.js'))], T0 + SEC);

  assert.deepEqual(events.map((event) => event.type), ['build', 'feed', 'feed'], 'no ship-updated, no activity');
  assert.deepEqual(pick(['project', 'bucket', 'key', 'file', 'shipId', 'isNew', 'ts'])(events[0]),
    { project: SLUG, bucket: 'src', key: 'src', file: path.join('src', 'a.js'), shipId: SHIP_ID, isNew: true, ts: T0 + SEC });
  assert.deepEqual(ofType(events, 'feed').map((event) => event.entry.text),
    ['Planet formation started: src in demo', `Claude-1 building ${path.join('src', 'a.js')} in demo`]);
  assert.deepEqual(buildsOf(tracker), [1, 1]);
  assert.deepEqual(tracker.getSystem(SLUG).planets, [{ name: 'src', key: 'src', files: 0, builds: 1 }]);
  assert.deepEqual(tracker.snapshot().ships.map((ship) => ship.id), [SHIP_ID], 'no ship of its own');
  // The ship's log records the stop on the session's route.
  const [trail] = tracker.trail.store.list();
  assert.equal(trail.session, CLAUDE_SESSION);
  assert.deepEqual(trail.crumbs.filter((crumb) => crumb.kind === 'build').map((crumb) => crumb.bucket), ['src']);
});

test('helper: nothing but its edits touches the ship or the project, and an edit outside the project is no build', (t) => {
  const helper = withHelper(t);
  const { dir, tracker, world } = helper;
  const before = { ship: shipOf(tracker, SHIP_ID), project: tracker.snapshot().projects[0], ships: tracker.ships.size };
  const records = [
    claude.tool(world.root, T0 + 1 * SEC, 'toolu_r', 'Read', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.tool(dir, T0 + 2 * SEC, 'toolu_b', 'Bash', { command: 'private', description: 'Run the tests' }),
    claude.tool(dir, T0 + 3 * SEC, 'toolu_t', 'Task', { description: 'Nested helper' }),
    claude.tool(dir, T0 + 4 * SEC, 'toolu_q', 'AskUserQuestion', { questions: [] }),
    claude.result(dir, T0 + 5 * SEC, 'toolu_r'),
    claude.prompt(dir, T0 + 6 * SEC),
    claude.turnDone(dir, T0 + 7 * SEC),
    { type: 'assistant', timestamp: new Date(T0 + 8 * SEC).toISOString(), cwd: dir,
      message: { role: 'assistant', model: 'claude-fixture-9', content: [{ type: 'text', text: 'private' }] } },
    { type: 'ai-title', aiTitle: 'Helper canary', sessionId: CLAUDE_SESSION },
    claude.tool(dir, T0 + 9 * SEC, 'toolu_o', 'Edit', { file_path: path.join(world.root, 'elsewhere', 'x.js') }),
    ...Array.from({ length: 45 }, () => ({ type: 'unknown-kind', timestamp: new Date(T0 + 10 * SEC).toISOString() })),
  ].map((record) => claude.helper(record));
  assert.deepEqual(appendAndPoll(helper, records, T0 + 10 * SEC), []);
  assert.deepEqual(pollAt(helper, T0 + 30 * SEC), [], 'no pending call left to raise attention');
  assert.deepEqual(shipOf(tracker, SHIP_ID), before.ship);
  assert.deepEqual(tracker.snapshot().projects[0], before.project);
  assert.equal(tracker.ships.size, before.ships, 'no drone');
  assert.equal(tracker.ships.get(SHIP_ID).title, undefined);
  assert.deepEqual([tracker.model.pendingIndex.size, tracker.snapshot().warnings], [0, []], 'and the canary counts none of it');
});

test('helper: its cwd never gives a pathless project a folder', (t) => {
  const world = createWorld(t);
  const session = { world, file: world.claudeFile(), ...world.live() };
  appendJsonl(session.file, [{ type: 'summary', summary: 'private', leafUuid: 'x' }], T0);
  session.tracker.scan(true);
  appendJsonl(world.helperFile(), [edit(world.projectDir, T0 + SEC, 'toolu_h', path.join(world.projectDir, 'a.js'))], T0 + SEC);
  world.clock.set(T0 + SEC);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  const project = session.tracker.snapshot().projects[0];
  assert.deepEqual([project.path, project.totalBuilds], [null, 0]);
});

test('helper: a session with no ship gets one from a helper\'s edit, as its own record would make it', (t) => {
  const world = createWorld(t);
  const file = world.claudeFile();
  appendJsonl(file, [claude.prompt(world.projectDir, T0 - 10 * MIN), { type: 'custom-title', customTitle: 'Named canary' }], T0 - 10 * MIN);
  const session = { world, file, dir: world.projectDir, ...world.live() };
  session.tracker.scan(true);
  assert.deepEqual(session.take().map((event) => event.type), ['project-added'], 'idle at startup: no ship');

  const helper = { ...session, file: world.helperFile() };
  appendJsonl(helper.file, [claude.helper(claude.prompt(session.dir, T0))], T0);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.deepEqual(session.take(), [], 'a helper\'s prompt makes no ship');
  const events = appendAndPoll(helper, [edit(session.dir, T0 + SEC, 'toolu_h', path.join(session.dir, 'src', 'a.js'))], T0 + SEC);
  assert.deepEqual(events.map((event) => event.type), ['ship-spawned', 'feed', 'build', 'feed', 'feed']);
  assert.deepEqual(pick(['id', 'kind', 'name', 'lastEvent', 'builds'])(shipOf(session.tracker, SHIP_ID)),
    { id: SHIP_ID, kind: 'main', name: 'Claude-1', lastEvent: T0 + SEC, builds: 1 });
  assert.equal(session.tracker.ships.get(SHIP_ID).title, 'Named canary', 'the session\'s own title');
});

test('helper: a session\'s ship stays while its helpers edit, and one that left comes back for the next edit', (t) => {
  const helper = withHelper(t);
  const { dir, tracker } = helper;
  appendAndPoll(helper, [edit(dir, T0 + 4 * MIN, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + 4 * MIN);
  assert.deepEqual(ofType(sweepAt(helper, T0 + 8 * MIN), 'ship-departed'), [], 'the helper\'s edit kept it');
  assert.equal(ofType(sweepAt(helper, T0 + 10 * MIN), 'ship-departed').length, 1);
  const events = appendAndPoll(helper, [edit(dir, T0 + 11 * MIN, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 11 * MIN);
  assert.deepEqual(events.map((event) => event.type), ['ship-spawned', 'feed', 'build', 'feed']);
  assert.deepEqual([events[0].ship.id, events[0].ship.kind, events[2].shipId], [SHIP_ID, 'main', SHIP_ID]);
});

test('helper: one on disk at startup is not replayed; its new edits count once, across polls and scans', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0)], T0);
  const helperFile = world.helperFile();
  appendJsonl(helperFile, [edit(dir, T0, 'toolu_old', path.join(dir, 'src', 'old.js'))], T0);
  const session = { world, file: helperFile, dir, ...world.live() };
  session.tracker.scan(true);
  session.tracker.pollFiles();
  assert.deepEqual(ofType(session.take(), 'build'), []);
  assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 0);

  assert.equal(ofType(appendAndPoll(session, [edit(dir, T0 + SEC, 'toolu_new', path.join(dir, 'src', 'a.js'))], T0 + SEC), 'build').length, 1);
  for (let round = 2; round < 5; round++) {
    world.clock.set(T0 + round * SEC);
    session.tracker.scan(false);
    session.tracker.pollFiles();
  }
  // Cold, then written again: read on from where it stopped.
  world.clock.set(T0 + 20 * MIN);
  session.tracker.pollFiles();
  assert.equal(session.tracker.files.has(helperFile), false);
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 + 20 * MIN)], T0 + 20 * MIN);
  appendJsonl(helperFile, [edit(dir, T0 + 20 * MIN, 'toolu_late', path.join(dir, 'src', 'b.js'))], T0 + 20 * MIN);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.deepEqual(ofType(session.take(), 'build').map((event) => event.file), [path.join('src', 'b.js')]);
  assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 2);
});

test('helper: one made before startup under a session cold then is read from its end once the session resumes', (t) => {
  // The clock runs ahead of the disk's, so the files made here were made before the startup scan.
  const now = Date.now() + 60 * MIN;
  const world = createWorld(t, { now });
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, now - 60 * MIN)], now - 60 * MIN);
  const helperFile = world.helperFile();
  appendJsonl(helperFile, [edit(dir, now - 60 * MIN, 'toolu_old', path.join(dir, 'src', 'old.js'))], now - 60 * MIN);
  const session = { world, file: helperFile, dir, ...world.live() };
  session.tracker.scan(true);

  world.clock.set(now + MIN);
  appendJsonl(world.claudeFile(), [claude.prompt(dir, now + MIN)], now + MIN);
  appendJsonl(helperFile, [claude.helper(claude.prompt(dir, now + MIN))], now + MIN);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 0, 'its old edit is not counted');
  const events = appendAndPoll(session, [edit(dir, now + 2 * MIN, 'toolu_new', path.join(dir, 'src', 'a.js'))], now + 2 * MIN);
  assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'a.js')]);
});

test('helper: one that appears while the app runs is caught up without announcing, then counted live', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  const helper = { ...session, file: world.helperFile() };
  appendJsonl(helper.file, [
    claude.helper(claude.prompt(dir, T0)),
    edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js')),
  ], T0 + SEC);
  writtenSince(helper.file);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(session.take(), [], 'counted, not announced');
  assert.deepEqual(buildsOf(tracker), [1, 1]);
  const events = appendAndPoll(helper, [edit(dir, T0 + 2 * SEC, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 2 * SEC);
  assert.deepEqual(ofType(events, 'build').map(pick(['file', 'isNew', 'shipId'])),
    [{ file: path.join('src', 'b.js'), isNew: false, shipId: SHIP_ID }]);
});

test('helper: one whose birth time is its change time counts as made before startup, and is read from its end', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  const helper = { ...session, file: world.helperFile() };
  appendJsonl(helper.file, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  writtenSince(helper.file);
  // As libuv gives it where Linux has no statx: the change time in place of the birth time.
  const real = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    const st = real(at, ...rest);
    return at === helper.file ? Object.assign(st, { birthtimeMs: st.ctimeMs }) : st;
  });
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(buildsOf(tracker), [0, 0], 'its earlier edit is not replayed');
  appendAndPoll(helper, [edit(dir, T0 + 2 * SEC, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 2 * SEC);
  assert.deepEqual(buildsOf(tracker), [1, 1]);
});

test('helper: one that resumes while its session is quiet and its ship gone is still read', (t) => {
  const helper = withHelper(t);
  const { dir, tracker, world } = helper;
  appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  // The session waits on its helper, which is quiet too: both go cold, and the ship warps out.
  assert.equal(ofType(sweepAt(helper, T0 + 20 * MIN), 'ship-departed').length, 1);
  pollAt(helper, T0 + 20 * MIN);
  assert.equal(tracker.files.has(helper.file), false);
  appendJsonl(helper.file, [edit(dir, T0 + 21 * MIN, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 21 * MIN);
  world.clock.set(T0 + 21 * MIN);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(ofType(helper.take(), 'build').map((event) => event.file), [path.join('src', 'b.js')]);
  assert.deepEqual(buildsOf(tracker), [2, 1], 'a new visit of the same ship');
});

test('helper: an old session\'s folder is not looked in', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0)], T0);
  const old = 'b0000000-0000-4000-8000-000000000001';
  appendJsonl(world.claudeFile(SLUG, old), [claude.prompt(dir, T0 - 60 * MIN)], T0 - 60 * MIN);
  appendJsonl(world.helperFile(undefined, SLUG, old), [claude.helper(claude.prompt(dir, T0))], T0);
  appendJsonl(world.helperFile(), [claude.helper(claude.prompt(dir, T0))], T0);
  const listed = t.mock.method(fs, 'readdirSync');
  const looked = t.mock.method(fs, 'lstatSync');
  const resolved = t.mock.method(fs.realpathSync, 'native');
  const { tracker } = world.live();
  tracker.scan(true);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  const oldFolder = path.join(world.claudeRoot, SLUG, old);
  const touched = [...listed.mock.calls, ...looked.mock.calls, ...resolved.mock.calls].map((call) => String(call.arguments[0]));
  assert.deepEqual(touched.filter((name) => name.startsWith(oldFolder)), []);
  assert.ok(listed.mock.calls.some((call) => call.arguments[0] === path.dirname(world.helperFile())), 'the fresh session\'s is');
});

test('helper: Open Terminal looks for a session by its own transcript, never a helper\'s', (t) => {
  const helper = withHelper(t);
  const target = resolveTerminalTarget(helper.tracker, SHIP_ID);
  assert.equal(target.session.transcriptPath, helper.world.claudeFile());
  assert.equal(target.session.sessionId, CLAUDE_SESSION);
});
