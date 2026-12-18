'use strict';

// src/main/trail/recorder.js and log.js, through the live Tracker: the crumbs a session's events leave.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { canonicalProjectPath } = require('../src/main/provider-adapters');
const { projectIdAtPath } = require('../src/main/live/projects');
const {
  SEC, MIN, T0, SLUG, SHIP_ID, CLAUDE_SESSION, CODEX_SESSION, appendJsonl, createWorld, writeState, ofType, claude, codex,
} = require('./support/transcripts');
const { startClaude, startCodex, appendAndPoll, pollAt, sweepAt } = require('./support/live-session');
const { DAY, brief } = require('./support/trail');
const { createTrailStore } = require('../src/main/trail/store');
const { createTrailRecorder } = require('../src/main/trail/recorder');
const { createTrailLog } = require('../src/main/trail/log');
const { createShipRecord } = require('../src/main/universe/ships');
const { liveShip } = require('../src/main/universe/public-shape');

const trailOf = (tracker, session) => tracker.trail.store.list().find((trail) => trail.session === session);

test('trail recorder: a Claude session leaves enter, merged edits, work, a drone, a wait and its ends', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  const file = (name) => path.join(dir, 'src', name);
  appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_r1', 'Read', { file_path: file('a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_r1'),
    claude.tool(dir, T0 + 3 * SEC, 'toolu_e1', 'Edit', { file_path: file('a.js') }),
    claude.result(dir, T0 + 4 * SEC, 'toolu_e1'),
    claude.tool(dir, T0 + 5 * SEC, 'toolu_g1', 'Grep', { pattern: 'x' }),
    claude.tool(dir, T0 + 5 * SEC, 'toolu_b1', 'Bash', { command: 'x' }),
    claude.result(dir, T0 + 6 * SEC, 'toolu_g1'),
    claude.result(dir, T0 + 6 * SEC, 'toolu_b1'),
    claude.tool(dir, T0 + 7 * SEC, 'toolu_e2', 'Edit', { file_path: file('a.js') }),
    claude.result(dir, T0 + 8 * SEC, 'toolu_e2'),
    claude.tool(dir, T0 + 9 * SEC, 'toolu_e3', 'Write', { file_path: file('b.js') }),
    claude.result(dir, T0 + 10 * SEC, 'toolu_e3'),
    claude.tool(dir, T0 + 11 * SEC, 'toolu_t1', 'Task', { description: 'Survey' }),
  ], T0 + 11 * SEC);
  appendAndPoll(session, [claude.result(dir, T0 + 20 * SEC, 'toolu_t1')], T0 + 20 * SEC);
  appendAndPoll(session, [claude.tool(dir, T0 + 21 * SEC, 'toolu_out', 'Edit', {
    file_path: path.join(session.world.root, 'elsewhere', 'x.js'),
  })], T0 + 21 * SEC);
  pollAt(session, T0 + 31 * SEC);
  appendAndPoll(session, [claude.result(dir, T0 + 32 * SEC, 'toolu_out')], T0 + 32 * SEC);
  appendAndPoll(session, [claude.turnDone(dir, T0 + 33 * SEC)], T0 + 33 * SEC);
  pollAt(session, T0 + 43 * SEC);
  sweepAt(session, T0 + 33 * SEC + 5 * MIN + 1);

  const trail = trailOf(tracker, CLAUDE_SESSION);
  assert.deepEqual([trail.provider, trail.project, trail.kind, trail.parent, trail.alias], ['claude', SLUG, 'main', null, 'Claude-1']);
  assert.deepEqual(trail.crumbs.map(brief), [
    ['enter', 0, false],
    ['work', 1 * SEC, null],
    ['build', 3 * SEC, path.join('src', 'a.js')],
    ['work', 5 * SEC, null],
    ['build', 9 * SEC, path.join('src', 'b.js')],
    ['work', 11 * SEC, null],
    ['drone', 11 * SEC, 'launched'],
    ['drone', 20 * SEC, 'returned'],
    ['work', 21 * SEC, null],
    ['wait', 31 * SEC, 'permission'],
    ['end', 33 * SEC, 'done'],
    // Stamped at its last record, not when the app saw it warp out.
    ['end', 33 * SEC, 'quiet'],
  ]);
  const [merged] = trail.crumbs.filter((crumb) => crumb.kind === 'build');
  assert.deepEqual([merged.count, merged.until - T0, merged.isNew], [2, 7 * SEC, true]);
  assert.deepEqual(trail.crumbs.filter((crumb) => crumb.kind === 'work').map((crumb) => JSON.stringify(crumb.counts)), [
    '{"Exploring":1}', '{"Exploring":1,"Gathering Resources":1}', '{"Delegating":1}', '{"Building":1}',
  ]);
  const wait = trail.crumbs.find((crumb) => crumb.kind === 'wait');
  assert.equal(wait.until - T0, 32 * SEC, 'the wait ends at the record that answered it');

  // Once its ships are gone the owner can forget the project, and its trail goes with it.
  tracker.forgetProject(SLUG);
  assert.deepEqual(tracker.trail.store.list().map((each) => each.session), []);
});

test('trail recorder: a ship that warps out while it waits closes the wait; one back later resumed', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  appendAndPoll(session, [claude.tool(dir, T0 + 1 * SEC, 'toolu_q', 'AskUserQuestion', {})], T0 + 1 * SEC);
  pollAt(session, T0 + 3 * SEC);
  // A question holds the ship in view for its linger window (an hour); then it warps out.
  const gone = T0 + 1 * SEC + 61 * MIN;
  sweepAt(session, gone);
  appendAndPoll(session, [claude.prompt(dir, gone + 1 * MIN, 'back')], gone + 1 * MIN);

  const trail = trailOf(tracker, CLAUDE_SESSION);
  assert.deepEqual(trail.crumbs.map(brief), [
    ['enter', 0, false], ['work', 1 * SEC, null], ['wait', 3 * SEC, 'question'],
    ['end', gone - T0, 'quiet'], ['enter', gone - T0 + 1 * MIN, true],
  ]);
  assert.equal(trail.crumbs[2].until, gone);
});

test('trail recorder: a Codex turn the user stopped ends aborted; a subagent has its own trail under its parent', (t) => {
  const session = startCodex(t);
  const { tracker, world } = session;
  appendAndPoll(session, [
    codex.turnContext(T0 + 1 * SEC, 'gpt-5-codex'),
    codex.event(T0 + 1 * SEC, 'task_started'),
    codex.event(T0 + 2 * SEC, 'turn_aborted'),
  ], T0 + 2 * SEC);
  const parent = trailOf(tracker, CODEX_SESSION);
  assert.deepEqual(parent.crumbs.map(brief), [['enter', 0, false], ['end', 2 * SEC, 'aborted']]);
  assert.deepEqual([parent.model, parent.alias], ['gpt-5-codex', 'Codex-1']);

  const childId = '019f0000-0000-7000-8000-000000000055';
  world.clock.set(T0 + 5 * SEC);
  appendJsonl(world.codexFile(childId), [codex.meta(T0 + 3 * SEC, childId, world.projectDir, {
    session_id: CODEX_SESSION, thread_source: 'subagent', parent_thread_id: CODEX_SESSION,
  })], T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  const child = trailOf(tracker, childId);
  assert.deepEqual([child.provider, child.kind, child.parent, child.project], ['codex', 'drone', CODEX_SESSION, parent.project]);
  assert.deepEqual(child.crumbs.map((crumb) => crumb.kind), ['enter']);
  assert.equal(parent.crumbs.length, 2, 'a Codex subagent is not a drone crumb on its parent');
});

test('trail recorder: a transcript found mid-run and read from its start enters when the app saw it, and ends no earlier', (t) => {
  const world = createWorld(t);
  const { tracker } = world.live();
  tracker.scan(true);
  // A forked session opens with last week's records, copied.
  const lastWeek = T0 - 7 * DAY;
  const seen = T0 + 1 * MIN;
  world.clock.set(seen);
  appendJsonl(world.claudeFile(), [claude.prompt(world.projectDir, lastWeek), claude.turnDone(world.projectDir, lastWeek + 1 * SEC)], seen);
  tracker.scan(false);
  tracker.pollFiles();
  world.clock.set(seen + 20 * SEC);
  tracker.sweepShips();
  assert.deepEqual(trailOf(tracker, CLAUDE_SESSION).crumbs.map(brief), [
    ['enter', 1 * MIN, false], ['end', 1 * MIN, 'done'], ['end', 1 * MIN, 'quiet'],
  ]);
});

test('trail recorder: a Codex ship made at its rollout\'s change time enters no later than the calls its batch applied', (t) => {
  const session = startCodex(t);
  const { tracker } = session;
  sweepAt(session, T0 + 6 * MIN);
  appendAndPoll(session, [codex.call(T0 + 7 * MIN, 'call_1', 'shell'), codex.call(T0 + 7 * MIN + 1 * SEC, 'call_2', 'shell')],
    T0 + 7 * MIN + 5 * SEC);
  const trail = trailOf(tracker, CODEX_SESSION);
  assert.deepEqual(trail.crumbs.map(brief), [['enter', 0, false], ['end', 0, 'quiet'], ['enter', 7 * MIN, true], ['work', 7 * MIN, null]]);
  assert.equal(trail.crumbs[3].until - T0, 7 * MIN + 1 * SEC, 'the two calls are one work crumb');
});

test('trail recorder: a Codex rollout read from its start leaves no end for the turns it replays; a turn stopped later does', (t) => {
  const session = startCodex(t);
  const { tracker, world } = session;
  const id = '019f0000-0000-7000-8000-000000000077';
  const file = world.codexFile(id);
  world.clock.set(T0 + 10 * SEC);
  appendJsonl(file, [
    codex.meta(T0 + 1 * SEC, id, world.projectDir),
    codex.event(T0 + 2 * SEC, 'task_started'), codex.event(T0 + 3 * SEC, 'turn_aborted'),
    codex.event(T0 + 4 * SEC, 'task_started'), codex.event(T0 + 5 * SEC, 'turn_aborted'),
  ], T0 + 10 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(trailOf(tracker, id).crumbs.map(brief), [['enter', 10 * SEC, false]]);
  world.clock.set(T0 + 21 * SEC);
  appendJsonl(file, [codex.event(T0 + 20 * SEC, 'task_started'), codex.event(T0 + 21 * SEC, 'turn_aborted')], T0 + 21 * SEC);
  tracker.pollFiles();
  assert.deepEqual(trailOf(tracker, id).crumbs.map(brief), [['enter', 10 * SEC, false], ['end', 21 * SEC, 'aborted']]);
});

test('trail recorder: the catch-up mark reaches the log, never the Tracker\'s listeners; a finished turn replayed ends once, at the enter', (t) => {
  const session = startCodex(t);
  const { tracker, world } = session;
  const id = '019f0000-0000-7000-8000-000000000079';
  // Whether each ship update carried the mark, as the log and the listeners were handed it.
  const marks = { log: [], listeners: [] };
  const observe = tracker.trail.observe;
  t.mock.method(tracker.trail, 'observe', (batch) => {
    marks.log.push(...batch.filter((event) => event.type === 'ship-updated').map((event) => event.catchup === true));
    observe(batch);
  });
  tracker.on('events', (batch) => marks.listeners.push(...batch.filter((event) => event.type === 'ship-updated').map((event) => 'catchup' in event)));
  world.clock.set(T0 + 10 * SEC);
  appendJsonl(world.codexFile(id), [
    codex.meta(T0 + 1 * SEC, id, world.projectDir),
    codex.event(T0 + 2 * SEC, 'task_started'), codex.event(T0 + 3 * SEC, 'turn_aborted'),
    codex.event(T0 + 4 * SEC, 'task_started'), codex.event(T0 + 5 * SEC, 'task_complete'),
  ], T0 + 10 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  const updates = [...session.take(), ...sweepAt(session, T0 + 40 * SEC)].filter((event) => event.type === 'ship-updated');
  assert.deepEqual(updates.map((event) => event.ship.turnOutcome), ['running', 'aborted', 'running', 'completed', 'completed']);
  assert.deepEqual(marks, { log: [true, true, true, true, false], listeners: [false, false, false, false, false] });
  // Unmarked, the replayed stop would have ended the visit aborted.
  assert.deepEqual(trailOf(tracker, id).crumbs.map(brief), [['enter', 10 * SEC, false], ['end', 10 * SEC, 'done']]);
});

test('trail recorder: a trail holds signals only: no prompt, no tool name, no detail, no command', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  const events = appendAndPoll(session, [
    claude.prompt(dir, T0 + 1 * SEC, 'marker-prompt-7781'),
    claude.tool(dir, T0 + 2 * SEC, 'toolu_b', 'Bash', { command: 'marker-command-5520', description: 'marker-detail-4410' }),
    claude.tool(dir, T0 + 2 * SEC, 'toolu_g', 'Grep', { pattern: 'marker-pattern-0093' }),
    claude.tool(dir, T0 + 3 * SEC, 'toolu_t', 'Task', { description: 'marker-task-3317', prompt: 'marker-brief-6604' }),
    claude.result(dir, T0 + 4 * SEC, 'toolu_b'),
    claude.tool(dir, T0 + 5 * SEC, 'toolu_e', 'Edit', { file_path: path.join(dir, 'src', 'a.js'), old_string: 'marker-old-1180' }),
    claude.result(dir, T0 + 6 * SEC, 'toolu_e'),
  ], T0 + 6 * SEC);
  // The ship shows what it is doing; the trail never keeps it.
  assert.deepEqual(ofType(events, 'activity').map((event) => event.detail).filter((detail) => detail && detail.startsWith('marker-')),
    ['marker-detail-4410', 'marker-pattern-0093', 'marker-task-3317']);
  appendAndPoll(session, [claude.result(dir, T0 + 20 * SEC, 'toolu_t')], T0 + 20 * SEC);

  const text = JSON.stringify(tracker.trail.store.list());
  assert.deepEqual(['marker', 'Bash', 'Grep', 'Task', 'Edit', 'private'].filter((word) => text.includes(word)), []);
  const keys = new Map();
  for (const crumb of trailOf(tracker, CLAUDE_SESSION).crumbs) keys.set(crumb.kind, Object.keys(crumb).sort().join(','));
  assert.deepEqual([...keys].sort(), [
    ['build', 'bucket,count,file,isNew,key,kind,ts,until'],
    ['drone', 'kind,name,state,ts'],
    ['enter', 'kind,resumed,ts'],
    ['wait', 'kind,reason,ts,until'],
    ['work', 'counts,kind,ts,until'],
  ]);
  assert.deepEqual(Object.keys(trailOf(tracker, CLAUDE_SESSION)).sort(),
    ['alias', 'crumbs', 'dropped', 'kind', 'model', 'parent', 'project', 'provider', 'session']);
});

test('trail recorder: a trail keeps the live project id; history numbers the project apart and finds it by path', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const key = canonicalProjectPath(dir);
  // An earlier run knew this folder as orion-api; history has no state file and derives its own id.
  writeState(world.statePath, { projects: { 'orion-api': { totalBuilds: 0, firstSeen: 1 } }, pathIds: { [key]: 'orion-api' } });
  appendJsonl(world.codexFile(), [codex.meta(T0, CODEX_SESSION, dir)], T0);
  const { tracker } = world.live();
  tracker.scan(true);

  const replay = world.replay();
  await replay.source.index();
  await replay.source.seek(T0 + 1 * SEC);
  const historyProject = replay.source.snapshot().projects.find((project) => canonicalProjectPath(project.path) === key);

  const trail = trailOf(tracker, CODEX_SESSION);
  assert.equal(trail.project, 'orion-api');
  assert.notEqual(historyProject.id, trail.project);
  assert.equal(projectIdAtPath(tracker.model, canonicalProjectPath(historyProject.path)), trail.project);
});

test('trail recorder: a ship docked at startup with a fractional file time enters at a whole millisecond', (t) => {
  const session = startClaude(t, { mtime: T0 + 123.6 });
  assert.notEqual(session.tracker.model.ships.get(SHIP_ID).lastEvent % 1, 0, 'the file time is fractional');
  const trail = trailOf(session.tracker, CLAUDE_SESSION);
  assert.deepEqual(trail.crumbs.map((crumb) => [crumb.kind, crumb.ts - T0, Number.isSafeInteger(crumb.ts)]), [['enter', 124, true]]);
});

test('trail log: a recorder failure never keeps a batch from the Tracker\'s listeners, and is logged once', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const session = startClaude(t);
  const { dir, tracker } = session;
  t.mock.method(tracker.trail.store, 'work', () => { throw new Error('boom'); });
  for (const i of [1, 2]) {
    const events = appendAndPoll(session, [claude.tool(dir, T0 + i * SEC, `toolu_r${i}`, 'Read', { file_path: path.join(dir, 'a.js') })], T0 + i * SEC);
    assert.deepEqual(events.map((event) => event.type), ['ship-updated', 'activity']);
  }
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), ['[trail] boom']);
});

// A provider ship as the Tracker keeps it, and the recorder over a store at T0.
function recorderOver(records, keepsNoFiles = () => false) {
  const store = createTrailStore({ now: () => T0 });
  const recorder = createTrailRecorder(store, (id) => records.get(id), keepsNoFiles);
  return { store, observe: (...events) => recorder.observe(events) };
}
const codexShip = (fields) => createShipRecord({
  id: 'ship:codex:s-1', name: 'Codex-1', provider: 'codex', project: 'orion-api', kind: 'main', lastEvent: T0,
  session: 's-1', parentSession: null, ...fields,
});
// Events as the live model queues them: each names the ship's project as it is then.
const spawn = (ship) => ({ type: 'ship-spawned', ship: liveShip(ship) });
const update = (ship) => ({ type: 'ship-updated', ship: liveShip(ship) });
const work = (ship, ts) => ({ type: 'activity', shipId: ship.id, ts, tool: 'Read', status: 'Exploring', detail: null, project: ship.project });
const edit = (ship, ts, bucket = 'src') => ({
  type: 'build', project: ship.project, bucket, key: bucket, file: `${bucket}/a.js`, shipId: ship.id, isNew: false, ts,
});
// A Codex ship followed from T0 in orion-api.
function followed(keepsNoFiles) {
  const records = new Map();
  const recorder = recorderOver(records, keepsNoFiles);
  const ship = codexShip();
  records.set(ship.id, ship);
  recorder.observe(spawn(ship));
  return { ...recorder, ship, records };
}

test('trail recorder: an edit whose folded key is longer than the gate keeps is recorded off the map, not dropped', () => {
  const { store, observe, ship } = followed();
  // A Windows-path project folds U+0130 to two UTF-16 units: a 255-unit folder, a 510-unit key.
  const bucket = '\u0130'.repeat(255);
  observe({ ...edit(ship, T0 + 1 * SEC, bucket), key: bucket.toLowerCase(), isNew: true }, { ...edit(ship, T0 + 2 * SEC), isNew: true },
    // Any other key the gate refuses, the same: an empty one, one with a control character.
    { ...edit(ship, T0 + 3 * SEC, 'docs'), key: '' }, { ...edit(ship, T0 + 4 * SEC, 'kit'), key: '\u0001kit' });
  assert.deepEqual(store.list()[0].crumbs.filter((crumb) => crumb.kind === 'build').map((crumb) => [crumb.bucket, crumb.key, crumb.isNew]),
    [[bucket, null, false], ['src', 'src', true], ['docs', null, false], ['kit', null, false]]);
});

const shown = (trail) => [trail.project, trail.kind, trail.parent, ...trail.crumbs.map((crumb) =>
  `${crumb.kind}${crumb.kind === 'end' ? `:${crumb.outcome}` : ''}${crumb.kind === 'build' ? `:${crumb.file}` : ''}@${crumb.ts - T0}` +
  `${crumb.kind === 'wait' ? `..${crumb.until === null ? 'open' : crumb.until - T0}` : ''}`)];
const held = (store) => store.list().reduce((sum, trail) => sum + trail.crumbs.length, 0);

test('trail recorder: a ship that moves project ends its visit in the old trail, open wait and all, and enters the new one; a forgotten one is not made again', () => {
  const { store, observe, ship, records } = followed();
  observe(work(ship, T0 + 1 * SEC));
  Object.assign(ship, { attention: 'question', attentionSince: T0 + 1 * SEC, lastEvent: T0 + 1 * SEC });
  observe(update(ship));
  // A session resumed into a rollout with another folder: ensureProviderShip moves the record.
  Object.assign(ship, { project: 'vega-ui', lastEvent: T0 + 2 * SEC });
  observe(update(ship), work(ship, T0 + 2 * SEC));
  Object.assign(ship, { attention: null, attentionSince: null, lastEvent: T0 + 2500 });
  observe(update(ship));
  // ensureProviderShip can make a ship a drone before its parent is known.
  ship.kind = 'drone';
  observe(update(ship));
  assert.deepEqual(store.list().map(shown), [
    ['orion-api', 'main', null, 'enter@0', `work@${1 * SEC}`, `wait@${1 * SEC}..${2 * SEC}`, `end:quiet@${2 * SEC}`],
    ['vega-ui', 'drone', null, `enter@${2 * SEC}`, `wait@${2 * SEC}..2500`, `work@${2 * SEC}`],
  ]);
  ship.parentSession = 's-0';
  observe(update(ship));
  // The project it is in is forgotten; then the folder's path index hands the ship to a third one.
  store.forgetProject('vega-ui');
  Object.assign(ship, { project: 'lyra-db', lastEvent: T0 + 3 * SEC });
  observe(work(ship, T0 + 3 * SEC), update(ship));
  records.delete(ship.id);
  observe({ type: 'ship-departed', shipId: ship.id, ts: T0 + 9 * MIN });
  assert.deepEqual(store.list().map(shown), [
    ['orion-api', 'main', null, 'enter@0', `work@${1 * SEC}`, `wait@${1 * SEC}..${2 * SEC}`, `end:quiet@${2 * SEC}`],
    ['lyra-db', 'drone', 's-0', `enter@${3 * SEC}`, `work@${3 * SEC}`, `end:quiet@${3 * SEC}`],
  ], 'the forgotten trail is not made again');
  assert.equal(store.size, held(store));
});

test('trail recorder: each crumb goes to the project its event names, however many moves one batch holds', () => {
  // A call and an edit in orion-api, then a move to vega-ui (whose edits keep no file) and an edit there.
  const two = followed((project) => project === 'vega-ui');
  const batch = [work(two.ship, T0 + 1 * SEC), edit(two.ship, T0 + 2 * SEC)];
  Object.assign(two.ship, { project: 'vega-ui', lastEvent: T0 + 3 * SEC });
  two.observe(...batch, update(two.ship), edit(two.ship, T0 + 4 * SEC));
  assert.deepEqual(two.store.list().map(shown), [
    ['orion-api', 'main', null, 'enter@0', 'work@1000', 'build:src/a.js@2000', 'end:quiet@3000'],
    ['vega-ui', 'main', null, 'enter@3000', 'build:null@4000'],
  ]);

  // orion-api, then vega-ui, then lyra-db, in one batch; and orion-api, vega-ui and back.
  for (const last of ['lyra-db', 'orion-api']) {
    const { store, observe, ship } = followed();
    Object.assign(ship, { project: 'vega-ui', lastEvent: T0 + 1 * SEC });
    const moves = [update(ship), work(ship, T0 + 2 * SEC)];
    Object.assign(ship, { project: last, lastEvent: T0 + 3 * SEC });
    observe(...moves, update(ship));
    assert.deepEqual(store.list().map(shown), last === 'lyra-db' ? [
      ['orion-api', 'main', null, 'enter@0', 'end:quiet@1000'],
      ['vega-ui', 'main', null, 'enter@1000', 'work@2000', 'end:quiet@3000'],
      ['lyra-db', 'main', null, 'enter@3000'],
    ] : [
      ['orion-api', 'main', null, 'enter@0', 'end:quiet@1000', 'enter@3000'],
      ['vega-ui', 'main', null, 'enter@1000', 'work@2000', 'end:quiet@3000'],
    ]);
    assert.equal(store.size, held(store));
  }
});

test('trail recorder: a move on the update that ends a wait opens no wait in the new trail; a turn done on it ends there', () => {
  for (const [attention, after] of [[null, []], ['done', ['end:done@2000']]]) {
    const { store, observe, ship } = followed();
    Object.assign(ship, { attention: 'question', attentionSince: T0 + 1 * SEC, lastEvent: T0 + 1 * SEC });
    observe(update(ship));
    Object.assign(ship, { project: 'vega-ui', attention, attentionSince: null, lastEvent: T0 + 2 * SEC });
    observe(update(ship));
    assert.deepEqual(store.list().map(shown), [
      ['orion-api', 'main', null, 'enter@0', 'wait@1000..2000', 'end:quiet@2000'],
      ['vega-ui', 'main', null, 'enter@2000', ...after],
    ], `attention ${attention}`);
  }
});

test('trail log: a project at or above the home folder, or with no known folder, keeps nothing of where its edits are', (t) => {
  let home;
  t.mock.method(os, 'homedir', () => home);
  const ship = codexShip();
  // The file an edit under alice/ keeps, or null; one kept as null names no bucket or key either.
  const kept = (homeFolder, folder) => {
    home = homeFolder;
    const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => ship, projectPath: () => folder, now: () => T0 });
    log.observe([spawn(ship), { ...edit(ship, T0 + 1 * SEC, 'alice'), key: 'key-of-alice', file: 'alice/notes.md' }]);
    const [crumb] = log.store.list()[0].crumbs.filter((each) => each.kind === 'build');
    if (crumb.file !== null) return crumb.file;
    assert.deepEqual([crumb.bucket, crumb.key], ['.', null]);
    assert.ok(!JSON.stringify(log.store.list()).includes('alice'), `${homeFolder}, ${folder}`);
    return null;
  };
  const posix = ['/home/alice/code/orion', '/home/alice', '/home', '/', undefined, null, '/home/alice/x/../..'];
  const kept1 = ['alice/notes.md', null, null, null, null, null, null];
  assert.deepEqual(posix.map((folder) => kept('/home/alice', folder)), kept1);
  // A home folder spelled with a trailing separator is the same folder.
  assert.deepEqual(posix.map((folder) => kept('/home/alice/', folder)), kept1);
  const windows = ['C:\\Users\\alice\\code', 'c:\\users\\ALICE', 'C:\\Users', 'C:\\', 'D:\\Users'];
  const kept2 = ['alice/notes.md', null, null, null, 'alice/notes.md'];
  for (const homeFolder of ['C:\\Users\\alice', 'C:\\Users\\alice\\', 'C:/Users/alice/']) {
    assert.deepEqual(windows.map((folder) => kept(homeFolder, folder)), kept2, homeFolder);
  }
  // With no home folder in canonical form, no project keeps a file.
  for (const homeFolder of ['', 'alice', '/', '//server/alice']) {
    assert.deepEqual(['/srv/code', 'D:\\code'].map((folder) => kept(homeFolder, folder)), [null, null], homeFolder);
  }

  // The answer follows the project's folder: a project recovered to another folder is asked again.
  home = '/home/alice';
  let folder = '/home/alice/code/orion';
  const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => ship, projectPath: () => folder, now: () => T0 });
  log.observe([spawn(ship), edit(ship, T0 + 1 * SEC)]);
  folder = '/home';
  log.observe([edit(ship, T0 + 2 * SEC)]);
  assert.deepEqual(log.store.list()[0].crumbs.filter((crumb) => crumb.kind === 'build').map((crumb) => crumb.file), ['src/a.js', null]);
});

test('trail recorder: a ship or a drone that leaves after its trail was forgotten does not make the trail again', () => {
  const records = new Map();
  const { store, observe } = recorderOver(records);
  const parent = createShipRecord({
    id: 'ship:orion-api:s-1', name: 'Claude-1', provider: 'claude', project: 'orion-api', kind: 'main', lastEvent: T0, session: 's-1',
  });
  const drone = createShipRecord({
    id: 'drone:toolu_1', name: 'Claude-2', provider: 'claude', project: 'orion-api', kind: 'drone', lastEvent: T0 + 1 * SEC, parentSession: 's-1',
  });
  records.set(parent.id, parent);
  records.set(drone.id, drone);
  observe(spawn(parent), spawn(drone));
  // The project is forgotten while the recorder still follows both there (the live model moved the
  // ship with no event that names the new project); then the drone returns and the ship warps out.
  store.forgetProject('orion-api');
  observe({ type: 'ship-departed', shipId: drone.id, ts: T0 + 2 * SEC }, { type: 'ship-departed', shipId: parent.id, ts: T0 + 3 * SEC });
  assert.deepEqual([store.list(), store.size], [[], 0]);
});

test('trail recorder: a trail emptied while its ships are followed is looked up again, so a session keeps one trail', () => {
  const records = new Map();
  const { store, observe } = recorderOver(records);
  const parent = createShipRecord({
    id: 'ship:orion-api:s-1', name: 'Claude-1', provider: 'claude', project: 'orion-api', kind: 'main', lastEvent: T0, session: 's-1',
  });
  const drone = createShipRecord({
    id: 'drone:toolu_1', name: 'Claude-2', provider: 'claude', project: 'orion-api', kind: 'drone', lastEvent: T0 + 1 * SEC, parentSession: 's-1',
  });
  records.set(parent.id, parent);
  records.set(drone.id, drone);
  observe(spawn(parent), spawn(drone));
  // The parent warps out; its trail is emptied (here by a forget) while the drone is out; the
  // parent comes back, then the drone times out.
  observe({ type: 'ship-departed', shipId: parent.id, ts: T0 + 2 * SEC });
  store.forgetProject('orion-api');
  parent.lastEvent = T0 + 3 * SEC;
  observe(spawn(parent));
  observe({ type: 'ship-departed', shipId: drone.id, ts: T0 + 4 * SEC });
  assert.deepEqual(store.list().map(shown), [['orion-api', 'main', null, 'enter@3000', 'drone@4000']]);
  assert.equal(store.size, held(store));
});

test('trail log: through the Tracker, a project above the home folder keeps no file; edits there merge into one crumb', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  // The home folder of the invented user is inside the project.
  t.mock.method(os, 'homedir', () => path.join(dir, 'alice'));
  const file = world.claudeFile();
  appendJsonl(file, [claude.prompt(dir, T0)], T0);
  const session = { world, file, ...world.live() };
  session.tracker.scan(true);
  const edits = (i, name) => [claude.tool(dir, T0 + i * SEC, `toolu_e${i}`, 'Edit', { file_path: path.join(dir, name) }),
    claude.result(dir, T0 + i * SEC, `toolu_e${i}`)];
  appendAndPoll(session, [...edits(1, 'src/a.js'), ...edits(2, 'src/b.js'), ...edits(3, 'alice/c.js')], T0 + 3 * SEC);
  const builds = trailOf(session.tracker, CLAUDE_SESSION).crumbs.filter((crumb) => crumb.kind === 'build');
  assert.deepEqual(builds.map((crumb) => [crumb.file, crumb.bucket, crumb.key, crumb.count]), [[null, '.', null, 3]]);
});

test('trail recorder: a wait whose reason changes ends where the new wait begins', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_b', 'Bash', { command: 'x' }),
    claude.tool(dir, T0 + 2 * SEC, 'toolu_e', 'Edit', { file_path: path.join(world.root, 'elsewhere', 'x.js') }),
  ], T0 + 2 * SEC);
  pollAt(session, T0 + 12 * SEC);
  // The permission is granted at 190 s; the app sees the still running Bash call stalled at 195 s.
  appendAndPoll(session, [claude.result(dir, T0 + 190 * SEC, 'toolu_e')], T0 + 195 * SEC);
  const waits = trailOf(tracker, CLAUDE_SESSION).crumbs.filter((crumb) => crumb.kind === 'wait');
  assert.deepEqual(waits.map((crumb) => [crumb.reason, crumb.ts - T0, crumb.until === null ? null : crumb.until - T0]),
    [['permission', 12 * SEC, 195 * SEC], ['stalled', 195 * SEC, null]]);
});

test('trail recorder: a drone that never returns times out on its parent\'s trail; the parent back later enters again', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  appendAndPoll(session, [claude.tool(dir, T0 + 1 * SEC, 'toolu_t1', 'Task', { description: 'Survey' })], T0 + 1 * SEC);
  pollAt(session, T0 + 4 * MIN);
  sweepAt(session, T0 + 6 * MIN);
  sweepAt(session, T0 + 16 * MIN);
  appendAndPoll(session, [claude.prompt(dir, T0 + 17 * MIN, 'back')], T0 + 17 * MIN);
  assert.deepEqual(trailOf(tracker, CLAUDE_SESSION).crumbs.map(brief), [
    ['enter', 0, false], ['work', 1 * SEC, null], ['drone', 1 * SEC, 'launched'], ['wait', 4 * MIN, 'stalled'],
    ['end', 6 * MIN, 'quiet'], ['drone', 16 * MIN, 'timed-out'], ['enter', 17 * MIN, true],
  ]);
});

test('trail log: an event that throws skips only itself; a departure later in the batch still ends the visit', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const ship = codexShip();
  const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => ship, projectPath: () => '/srv/code/orion', now: () => T0 });
  log.observe([spawn(ship)]);
  t.mock.method(log.store, 'work', () => { throw new Error('boom'); });
  // Its last record, as the Tracker keeps it when the ship warps out.
  ship.lastEvent = T0 + 3 * SEC;
  const departure = { type: 'ship-departed', shipId: ship.id, ts: T0 + 3 * SEC };
  log.observe([work(ship, T0 + 1 * SEC), edit(ship, T0 + 2 * SEC), departure]);
  // The ship is no longer followed: a later event of its id leaves nothing.
  log.observe([work(ship, T0 + 4 * SEC), edit(ship, T0 + 5 * SEC)]);
  assert.deepEqual(shown(log.store.list()[0]), ['orion-api', 'main', null, 'enter@0', 'build:src/a.js@2000', 'end:quiet@3000']);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), ['[trail] boom']);
});

test('trail recorder: a Claude Task drone launched and returned in one batch is logged from the record that left in it', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  const events = appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_t1', 'Task', { description: 'Survey' }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_t1'),
  ], T0 + 2 * SEC);
  // The drone came and went in the batch: its record is out of the ships by the time the log reads it.
  assert.deepEqual(['ship-spawned', 'ship-departed'].map((type) => ofType(events, type).length), [1, 1]);
  assert.equal(tracker.ships.size, 1);
  assert.deepEqual(trailOf(tracker, CLAUDE_SESSION).crumbs.map((crumb) => [crumb.kind, crumb.state ?? null, crumb.ts - T0]),
    [['enter', null, 0], ['work', null, 1 * SEC], ['drone', 'launched', 1 * SEC], ['drone', 'returned', 2 * SEC]]);
  // The record is kept only until its batch has gone out.
  assert.equal(tracker.model.departed.size, 0);
});

test('trail log: a started Tracker applies the log\'s limits every 30 seconds', (t) => {
  const world = createWorld(t);
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: T0 });
  const { tracker } = world.live();
  const sent = [];
  tracker.on('trail', (batch) => sent.push(...batch));
  tracker.start();
  // A crumb on each of 181 days: one more day than the log keeps.
  const trail = tracker.trail.store.session({ provider: 'claude', project: 'orion-api', session: 's-1', kind: 'main', parent: null });
  for (let day = 180; day >= 0; day -= 1) tracker.trail.store.enter(trail, T0 - day * DAY);
  assert.equal(tracker.trail.store.size, 181);
  t.mock.timers.tick(29_999);
  assert.deepEqual([tracker.trail.store.size, sent.length], [181, 0]);
  t.mock.timers.tick(1);
  assert.deepEqual([tracker.trail.store.size, trail.crumbs[0].ts], [180, T0 - 179 * DAY]);
  // The cut session goes to an open SHIP'S LOG with the save, not with the next batch.
  assert.deepEqual(sent.map((each) => [each.type, each.project, each.session.rowTotal]), [['trail', 'orion-api', 180]]);
});

test('trail log: a home folder reached through a link counts at its real path too; one that does not resolve, as spelled', (t) => {
  t.mock.method(os, 'homedir', () => '/home/alice');
  const ship = codexShip();
  const resolved = [];
  // The file an edit under alice/ keeps in a project at `folder`, or null.
  const kept = (realPath, folder) => {
    const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => ship, projectPath: () => folder, now: () => T0, realPath });
    log.observe([spawn(ship), { ...edit(ship, T0 + 1 * SEC, 'alice'), file: 'alice/notes.md' }]);
    return log.store.list()[0].crumbs.find((crumb) => crumb.kind === 'build').file;
  };
  const linked = (at) => {
    resolved.push(at);
    return at === '/home/alice' ? '/usr/home/alice' : at;
  };
  const folders = ['/usr/home', '/usr/home/alice', '/usr', '/home', '/usr/home/alice/code', '/usr/local', '/home/alice/code'];
  assert.deepEqual(folders.map((folder) => kept(linked, folder)), [null, null, null, null, 'alice/notes.md', 'alice/notes.md', 'alice/notes.md']);
  assert.deepEqual(resolved, folders.map(() => '/home/alice'));
  // Resolved once per log, never per project: one log asked about two projects.
  resolved.length = 0;
  const places = { 'orion-api': '/usr/home', 'atlas-web': '/usr/local' };
  const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => ship, projectPath: (id) => places[id], now: () => T0, realPath: linked });
  log.observe([spawn(ship), edit(ship, T0 + 1 * SEC), { ...edit(ship, T0 + 2 * SEC), project: 'atlas-web' }]);
  assert.deepEqual(resolved, ['/home/alice']);
  const broken = () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
  assert.deepEqual(['/usr/home', '/home'].map((folder) => kept(broken, folder)), ['alice/notes.md', null]);
  assert.deepEqual(['/usr/home', '/home'].map((folder) => kept(() => 'home/alice', folder)), ['alice/notes.md', null]);
});

test('trail recorder: an edit in a worktree of the project leaves a build crumb for the same file in the project', (t) => {
  const session = startClaude(t);
  const { dir, tracker } = session;
  appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_w1', 'Edit', { file_path: path.join(dir, '.claude', 'worktrees', 'fix-x', 'src', 'renderer', 'a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_w1'),
  ], T0 + 2 * SEC);
  const [crumb] = trailOf(tracker, CLAUDE_SESSION).crumbs.filter((each) => each.kind === 'build');
  assert.deepEqual([crumb.file, crumb.bucket, crumb.key], [path.join('src', 'renderer', 'a.js'), 'src', 'src']);
});
