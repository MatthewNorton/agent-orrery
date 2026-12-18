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
const { edit, buildsOf, withHelper } = require('./support/helper-session');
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

// A session whose turn ended at T0 + 1 s while its helper (a background one) works on.
function turnEnded(t) {
  const helper = withHelper(t);
  appendJsonl(helper.world.claudeFile(), [claude.turnDone(helper.dir, T0 + SEC)], T0 + SEC);
  pollAt(helper, T0 + SEC);
  return helper;
}
const doneLines = (events) => ofType(events, 'feed').filter((event) => event.entry.text.includes('finished its task'));

test('helper: its edits after its session\'s turn ended leave the ship done, announced once', (t) => {
  const helper = turnEnded(t);
  const { dir, tracker } = helper;
  const events = [...pollAt(helper, T0 + 12 * SEC)];
  for (const at of [T0 + 42 * SEC, T0 + 72 * SEC]) {
    events.push(...appendAndPoll(helper, [edit(dir, at, `toolu_${at}`, path.join(dir, 'src', `${at}.js`))], at));
    events.push(...pollAt(helper, at + 15 * SEC));
  }
  assert.equal(doneLines(events).length, 1);
  assert.equal(shipOf(tracker, SHIP_ID).attention, 'done');
  assert.deepEqual(buildsOf(tracker), [2, 2]);
});

test('helper: a ship whose turn ended stays while its helper edits, and leaves once that is quiet', (t) => {
  const helper = turnEnded(t);
  const { dir } = helper;
  const events = [];
  for (let minute = 2; minute <= 12; minute += 2) {
    const at = T0 + minute * MIN;
    events.push(...appendAndPoll(helper, [edit(dir, at, `toolu_${minute}`, path.join(dir, 'src', `${minute}.js`))], at));
    events.push(...sweepAt(helper, at + MIN));
  }
  assert.deepEqual([ofType(events, 'ship-departed'), ofType(events, 'ship-spawned')], [[], []]);
  assert.equal(ofType(sweepAt(helper, T0 + 18 * MIN), 'ship-departed').length, 1);
  const [trail] = helper.tracker.trail.store.list();
  assert.deepEqual(trail.crumbs.filter((crumb) => crumb.kind === 'end').map((crumb) => [crumb.outcome, crumb.ts]),
    [['done', T0 + SEC], ['quiet', T0 + 12 * MIN]], 'the ship\'s log: done at the turn\'s end, quiet after its helper\'s last edit');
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

test('helper: one at work at startup beside a session quiet then is read on from there, live', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  // The session launched its helper 20 minutes ago and has written nothing since.
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 - 20 * MIN), { type: 'custom-title', customTitle: 'Quiet canary' }], T0 - 20 * MIN);
  const helperFile = world.helperFile();
  appendJsonl(helperFile, [edit(dir, T0 - MIN, 'toolu_old', path.join(dir, 'src', 'old.js'))], T0 - MIN);
  const session = { world, file: helperFile, dir, ...world.live() };
  session.tracker.scan(true);
  session.take();
  const events = appendAndPoll(session, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  assert.deepEqual(ofType(events, 'build').map((event) => [event.file, event.shipId]), [[path.join('src', 'a.js'), SHIP_ID]]);
  assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 1, 'its edit from before startup is not counted');
  assert.equal(session.tracker.ships.get(SHIP_ID).title, 'Quiet canary', 'the ship its edit makes has the session\'s title');
});

test('helper: the look back for a quiet session\'s title opens its transcript only while a plain file is there', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 - 20 * MIN), { type: 'custom-title', customTitle: 'Quiet canary' }], T0 - 20 * MIN);
  const helperFile = world.helperFile();
  appendJsonl(helperFile, [edit(dir, T0 - MIN, 'toolu_old', path.join(dir, 'src', 'old.js'))], T0 - MIN);
  const session = { world, file: helperFile, dir, ...world.live() };
  session.tracker.scan(true);
  session.take();
  // Something that is not a transcript takes the session's place (a folder here; a pipe would block an open).
  fs.rmSync(world.claudeFile());
  fs.mkdirSync(world.claudeFile());
  const opened = t.mock.method(fs, 'openSync');
  appendAndPoll(session, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  assert.equal(opened.mock.calls.filter((call) => call.arguments[0] === world.claudeFile()).length, 0);
  assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 1, 'the helper\'s edit still counts');
  assert.equal(session.tracker.ships.get(SHIP_ID).title, undefined);
});

test('helper: one quiet at startup beside a session quiet then reads on from where it ended at startup', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 - 60 * MIN)], T0 - 60 * MIN);
  const helperFile = world.helperFile();
  appendJsonl(helperFile, [edit(dir, T0 - 60 * MIN, 'toolu_old', path.join(dir, 'src', 'old.js'))], T0 - 60 * MIN);
  const session = { world, file: helperFile, dir, ...world.live() };
  session.tracker.scan(true);
  // It resumes while its session is still quiet: a known limit, it is found once the session writes.
  appendJsonl(helperFile, [edit(dir, T0 + MIN, 'toolu_quiet', path.join(dir, 'src', 'a.js'))], T0 + MIN);
  world.clock.set(T0 + MIN);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.equal(session.tracker.files.has(helperFile), false);
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 + 2 * MIN)], T0 + 2 * MIN);
  world.clock.set(T0 + 2 * MIN);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.deepEqual(ofType(session.take(), 'build').map((event) => event.file), [path.join('src', 'a.js')],
    'its edit since startup, late, and not its old one');
  const events = appendAndPoll(session, [edit(dir, T0 + 3 * MIN, 'toolu_new', path.join(dir, 'src', 'b.js'))], T0 + 3 * MIN);
  assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'b.js')]);
});

test('helper: one that appears while the app runs is caught up without announcing, then counted live', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  const helper = { ...session, file: world.helperFile() };
  appendJsonl(helper.file, [
    claude.helper(claude.prompt(dir, T0)),
    edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js')),
  ], T0 + SEC);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(session.take(), [], 'counted, not announced');
  assert.deepEqual(buildsOf(tracker), [1, 1]);
  const events = appendAndPoll(helper, [edit(dir, T0 + 2 * SEC, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 2 * SEC);
  assert.deepEqual(ofType(events, 'build').map(pick(['file', 'isNew', 'shipId'])),
    [{ file: path.join('src', 'b.js'), isNew: false, shipId: SHIP_ID }]);
});

test('helper: beside a session quiet and its ship gone, a helper that resumes and one that begins are read', (t) => {
  const helper = withHelper(t);
  const { dir, tracker, world } = helper;
  appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  // The session waits on its helper, which is quiet too: both go cold, and the ship warps out.
  assert.equal(ofType(sweepAt(helper, T0 + 20 * MIN), 'ship-departed').length, 1);
  pollAt(helper, T0 + 20 * MIN);
  assert.equal(tracker.files.has(helper.file), false);
  appendJsonl(helper.file, [edit(dir, T0 + 21 * MIN, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 21 * MIN);
  const second = world.helperFile('a0000000000000002');
  appendJsonl(second, [edit(dir, T0 + 21 * MIN, 'toolu_s1', path.join(dir, 'src', 'c.js'))], T0 + 21 * MIN);
  world.clock.set(T0 + 21 * MIN);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(ofType(helper.take(), 'build').map((event) => event.file), [path.join('src', 'b.js')],
    'the one that resumes, live; the new one caught up');
  assert.deepEqual(buildsOf(tracker), [3, 2], 'a new visit of the same ship');
});

test('helper: a quiet session\'s folder is looked in for 4 hours after its helper was last read, then no more', (t) => {
  const helper = withHelper(t);
  const { dir, tracker, world } = helper;
  appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  pollAt(helper, T0 + 20 * MIN);
  assert.equal(tracker.files.has(helper.file), false, 'both cold');
  const folder = path.dirname(helper.file);
  const listed = t.mock.method(fs, 'readdirSync');
  const looksIn = (at) => {
    world.clock.set(at);
    listed.mock.resetCalls();
    tracker.scan(false);
    return listed.mock.calls.some((call) => call.arguments[0] === folder);
  };
  assert.equal(looksIn(T0 + SEC + 240 * MIN), true, '4 hours after its last read');
  assert.equal(looksIn(T0 + 2 * SEC + 240 * MIN), false, 'and not after');
});

test('helper: an old session\'s folder is looked in at startup only', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0)], T0);
  const old = 'b0000000-0000-4000-8000-000000000001';
  appendJsonl(world.claudeFile(SLUG, old), [claude.prompt(dir, T0 - 60 * MIN)], T0 - 60 * MIN);
  appendJsonl(world.helperFile(undefined, SLUG, old), [claude.helper(claude.prompt(dir, T0 - 60 * MIN))], T0 - 60 * MIN);
  appendJsonl(world.helperFile(), [claude.helper(claude.prompt(dir, T0))], T0);
  const spies = [t.mock.method(fs, 'readdirSync'), t.mock.method(fs, 'lstatSync'), t.mock.method(fs.realpathSync, 'native')];
  const oldFolder = path.join(world.claudeRoot, SLUG, old);
  const touchedOld = () => {
    const names = spies.flatMap((spy) => spy.mock.calls.map((call) => String(call.arguments[0])));
    spies.forEach((spy) => spy.mock.resetCalls());
    return names.filter((name) => name.startsWith(oldFolder));
  };
  const { tracker } = world.live();
  tracker.scan(true);
  assert.ok(touchedOld().includes(path.dirname(world.helperFile(undefined, SLUG, old))), 'startup lists it');
  world.clock.set(T0 + SEC);
  const listed = spies[0];
  tracker.scan(false);
  const fresh = listed.mock.calls.some((call) => call.arguments[0] === path.dirname(world.helperFile()));
  assert.deepEqual(touchedOld(), [], 'a later scan does not');
  assert.ok(fresh, 'the fresh session\'s is');
});

test('helper: Open Terminal looks for a session by its own transcript, never a helper\'s', (t) => {
  const helper = withHelper(t);
  const target = resolveTerminalTarget(helper.tracker, SHIP_ID);
  assert.equal(target.session.transcriptPath, helper.world.claudeFile());
  assert.equal(target.session.sessionId, CLAUDE_SESSION);
});
