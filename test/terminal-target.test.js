'use strict';

// How resolveTerminalTarget (src/main/terminal/target.js) ranks a session's tails: both sides of
// the 24 h limit on the date of a Codex rollout's own id, ids in capitals, a UUIDv7 dated at time
// 0, a Codex tail whose name gives no session id, and Claude tails, whose names are not read as
// rollout ids. The clock is fixed for each test. Then, with the live Tracker, an agent that waits on
// the user past the hot window: its transcripts are no longer polled while its ship is still shown.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolveTerminalTarget } = require('../src/main/terminal/target');
const { createTerminalFocus } = require('../src/main/terminal/focus');
const {
  SEC, MIN, T0, SLUG, SHIP_ID, CLAUDE_SESSION, CODEX_SESSION, CODEX_SHIP_ID, CODEX_PARENT, codexShipId, v7,
  codexLaterFile, appendJsonl, createWorld, claude, codex,
} = require('./support/transcripts');
const { startClaude, startCodex, appendAndPoll, pollAt, sweepAt } = require('./support/live-session');

const NOW = Date.UTC(2026, 10, 1, 12);
const HOUR = 60 * 60 * 1000;
const DIR = path.resolve('/work/rollouts');
const V4_THREAD = '9d5c1a2e-4b6f-4c3d-9e8f-0a1b2c3d4e5f';

const rollout = (time, thread, own) => path.join(DIR, `rollout-${time}-${thread}${own ? `_${own}` : ''}.jsonl`);

// The transcript Open Terminal asks about for a ship whose session has these tails, in this order.
function chosen(provider, session, files) {
  const shipId = provider === 'claude' ? `ship:alpha:${session}` : codexShipId(session);
  const tracker = {
    ships: new Map([[shipId, { id: shipId, project: 'alpha', kind: 'main', provider, name: 'Ship-1' }]]),
    projects: new Map([['alpha', {}]]),
    files: new Map(files.map((file) => [file, { provider, project: 'alpha', session }])),
  };
  return resolveTerminalTarget(tracker, shipId).session.transcriptPath;
}

// `winner` is chosen over `loser`, whichever was tailed first.
function ranksAbove(provider, session, winner, loser) {
  for (const files of [[winner, loser], [loser, winner]]) {
    assert.equal(chosen(provider, session, files), winner, files.map((file) => path.basename(file)).join(', '));
  }
}

test('a Codex rollout id dated up to 24 h past the clock ranks by its time, and one dated later below it', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const thread = v7(NOW - HOUR);
  const first = rollout('2026-11-01T11-00-00', thread);
  const later = (ms, time) => rollout(time, thread, v7(ms, '000000000002'));
  // Named for an earlier local time than the first, as after the wall clock went back.
  for (const ms of [NOW + 23 * HOUR, NOW + 24 * HOUR]) ranksAbove('codex', thread, later(ms, '2026-11-01T10-00-00'), first);
  // Named for a later local time than the first.
  for (const ms of [NOW + 24 * HOUR + 1, NOW + 25 * HOUR]) ranksAbove('codex', thread, first, later(ms, '2026-11-01T13-00-00'));
  // Two dated past the limit rank by their names, whatever their ids say.
  ranksAbove('codex', thread, later(NOW + 24 * HOUR + 1, '2026-11-01T13-00-00'), later(NOW + 25 * HOUR, '2026-11-01T12-00-00'));
});

test('a Codex rollout named in capitals ranks by the time in its id, as one named in lower case', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const thread = v7(NOW - HOUR);
  const first = rollout('2026-11-01T11-00-00', thread);
  const capitals = rollout('2026-11-01T10-00-00', thread.toUpperCase(), v7(NOW - HOUR / 2, '00000000000A').toUpperCase());
  ranksAbove('codex', thread, capitals, first);
  ranksAbove('codex', thread, capitals, rollout('2026-11-01T10-30-00', thread, v7(NOW - HOUR + 1, '00000000000a')));
  ranksAbove('codex', thread, rollout('2026-11-01T09-00-00', thread, v7(NOW - HOUR / 4, '00000000000b')), capitals);
});

test('a Codex rollout id dated at time 0 ranks below every later UUIDv7 and above a tail whose id is none', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const zero = rollout('2026-11-01T09-00-00', V4_THREAD, v7(0));
  ranksAbove('codex', V4_THREAD, zero, rollout('2026-11-01T11-00-00', V4_THREAD));
  ranksAbove('codex', V4_THREAD, rollout('2026-11-01T08-00-00', V4_THREAD, v7(NOW - HOUR)), zero);
});

test('a UUIDv4 thread\'s Codex rollout ranks above a tail of the thread whose name gives no session id', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  ranksAbove('codex', V4_THREAD, rollout('2026-11-01T11-00-00', V4_THREAD), path.join(DIR, 'session.jsonl'));
});

test('a Codex rollout whose own id is dated past the limit still ranks above a tail of the thread whose name gives no session id', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const thread = v7(NOW - HOUR);
  const future = rollout('2026-11-01T13-00-00', thread, v7(NOW + 25 * HOUR, '000000000002'));
  ranksAbove('codex', thread, future, path.join(DIR, 'session.jsonl'));
});

test('Claude tails rank by file name, then by path, with no name read as a rollout id', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const session = 'c1a0de00-0000-4000-8000-000000000001';
  // Read as Codex rollout ids, the second would rank first: the first's is dated past the limit.
  ranksAbove('claude', session, path.join(DIR, `${v7(NOW + 25 * HOUR)}.jsonl`), path.join(DIR, `${v7(NOW)}.jsonl`));
  ranksAbove('claude', session, path.join(DIR, 'b', `${session}.jsonl`), path.join(DIR, 'a', `${session}.jsonl`));
});

// The agent asks the user at ASKED. At WAITED its transcripts have been past the hot window (15 min)
// for a minute, and the hour a ship that needs you stays in view has not run out.
const ASKED = T0 + 1 * SEC;
const WAITED = ASKED + 16 * MIN;

// The agent writes its question, and a poll a few seconds later sees that it waits on the user.
function ask(session, record) {
  appendAndPoll(session, [record], ASKED);
  pollAt(session, ASKED + 5 * SEC);
}

// The clock moves to `at`, where the ships are swept, the folders scanned and the tails polled.
function waitTill(session, at) {
  sweepAt(session, at);
  session.tracker.scan(false);
  pollAt(session, at);
}

// The transcript Open Terminal asks about for a ship or project, or why there is none.
function asked(tracker, id) {
  const target = resolveTerminalTarget(tracker, id);
  return target.session ? target.session.transcriptPath : target.code;
}

const askClaude = (session) => claude.tool(session.dir, ASKED, 'toolu_ask', 'AskUserQuestion');
const askCodex = () => codex.call(ASKED, 'call-ask', 'request_user_input');

test('a Claude agent that has waited on you past the hot window is still looked up by its transcript', (t) => {
  const session = startClaude(t);
  const { tracker } = session;
  ask(session, askClaude(session));
  waitTill(session, WAITED);
  assert.equal(tracker.files.size, 0, 'its transcript is no longer polled');
  assert.equal(tracker.ships.get(SHIP_ID).attention, 'question');
  const expected = {
    projectId: SLUG,
    session: { provider: 'claude', sessionId: CLAUDE_SESSION, transcriptPath: session.file,
      registryDirectory: path.join(session.world.root, 'claude', 'sessions') },
  };
  // The Needs you row and the cockpit ask by ship, the project card by project.
  for (const id of [SHIP_ID, SLUG]) assert.deepEqual(resolveTerminalTarget(tracker, id), expected, id);
});

test('a Codex agent that has waited on you past the hot window is still looked up by its rollout', (t) => {
  const session = startCodex(t);
  const { tracker } = session;
  ask(session, askCodex());
  waitTill(session, WAITED);
  assert.equal(tracker.files.size, 0, 'its rollout is no longer polled');
  const ship = tracker.ships.get(CODEX_SHIP_ID);
  assert.equal(ship.attention, 'question');
  assert.deepEqual(resolveTerminalTarget(tracker, CODEX_SHIP_ID), {
    projectId: ship.project,
    session: { provider: 'codex', sessionId: CODEX_SESSION, transcriptPath: session.file, registryDirectory: null },
  });
});

test('a waiting Codex thread is looked up by its newest rollout once its older one went cold, and once both did', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  // Its folder and name sort after the newer rollout's, so it is tailed after it.
  const older = path.join(world.codexRoot, '2026', '07', '22', `rollout-2026-07-22T09-00-00-${CODEX_SESSION}.jsonl`);
  const newer = codexLaterFile(world);
  appendJsonl(older, [codex.meta(T0 - 14 * MIN, CODEX_SESSION, dir)], T0 - 14 * MIN);
  appendJsonl(newer, [codex.laterMeta(T0, dir)], T0);
  const session = { world, file: newer, ...world.live() };
  const { tracker } = session;
  tracker.scan(true);
  assert.equal(tracker.files.size, 2);
  ask(session, askCodex());
  waitTill(session, ASKED + 2 * MIN);
  assert.deepEqual([...tracker.files.keys()], [newer], 'the older rollout went cold');
  assert.equal(asked(tracker, CODEX_SHIP_ID), newer);
  waitTill(session, WAITED);
  assert.equal(tracker.files.size, 0, 'both went cold');
  assert.equal(tracker.ships.get(CODEX_SHIP_ID).attention, 'question');
  assert.equal(asked(tracker, CODEX_SHIP_ID), newer);
});

test('a Codex drone whose parent has waited on you past the hot window asks about the parent\'s rollout', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const child = '019f0000-0000-7000-8000-000000000555';
  const [parentFile, childFile] = [world.codexFile(CODEX_PARENT), world.codexFile(child)];
  appendJsonl(parentFile, [codex.meta(T0, CODEX_PARENT, dir)], T0);
  const subagent = { thread_source: 'subagent', parent_thread_id: CODEX_PARENT };
  appendJsonl(childFile, [codex.meta(T0, child, dir, subagent)], T0);
  const session = { world, file: parentFile, ...world.live() };
  const { tracker } = session;
  tracker.scan(true);
  ask(session, askCodex());
  // The drone works on while its parent waits.
  for (const at of [ASKED + 8 * MIN, WAITED]) {
    appendJsonl(childFile, [codex.event(at, 'task_started')], at);
    waitTill(session, at);
  }
  assert.deepEqual([...tracker.files.keys()], [childFile], 'only the drone\'s rollout is still polled');
  const parent = tracker.ships.get(codexShipId(CODEX_PARENT));
  const drone = tracker.ships.get(codexShipId(child));
  assert.deepEqual([parent.attention, drone.kind, drone.parentName], ['question', 'drone', parent.name]);
  assert.equal(asked(tracker, drone.id), parentFile);
});

test('a waiting agent whose transcript was deleted gets no terminal', async (t) => {
  await t.test('deleted while polled: its tail goes with it', (st) => {
    const session = startClaude(st);
    ask(session, askClaude(session));
    fs.rmSync(session.file);
    waitTill(session, WAITED);
    assert.equal(session.tracker.ships.get(SHIP_ID).attention, 'question');
    assert.equal(asked(session.tracker, SHIP_ID), 'TERMINAL_NOT_FOUND');
  });
  await t.test('deleted once cold: its kept tail names a file the focus does not find', async (st) => {
    const session = startClaude(st);
    ask(session, askClaude(session));
    waitTill(session, WAITED);
    fs.rmSync(session.file);
    const target = resolveTerminalTarget(session.tracker, SHIP_ID);
    assert.equal(target.session.transcriptPath, session.file);
    const runs = [];
    const focus = createTerminalFocus({ platform: 'win32', run: (...args) => { runs.push(args); return 'FOCUSED'; } });
    assert.deepEqual(await focus.focus({ ...target.session, cwd: session.dir, projectPath: session.dir }),
      { ok: false, code: 'TERMINAL_NOT_FOUND' });
    assert.equal(runs.length, 0, 'no helper looks for its process');
  });
});

test('a waiting agent that has warped out gets no terminal of its own, though its tail is kept', (t) => {
  const session = startClaude(t);
  ask(session, askClaude(session));
  waitTill(session, ASKED + 61 * MIN);
  assert.equal(session.tracker.ships.has(SHIP_ID), false);
  assert.ok(session.tracker.model.claudeTails.has(session.file));
  assert.equal(asked(session.tracker, SHIP_ID), 'NOT_FOUND');
  // Its project, now with no agent, gets a fresh shell at its folder, as any dormant project does.
  assert.deepEqual(resolveTerminalTarget(session.tracker, SLUG), { projectId: SLUG });
});

// What Open Terminal asks about for a tracker that shows one ship of the session, polls a tail for
// each of `polled`, and keeps a tail for each of `polled` and `cold` for the run. A Codex tail is
// kept by its rollout key, spelled here as a local file, so only the tail's own path can be the one
// held to the rule.
function lookUp(provider, session, { polled = [], cold = [] }) {
  const shipId = provider === 'claude' ? `ship:alpha:${session}` : codexShipId(session);
  const tail = (file) => ({ provider, project: 'alpha', session, ...(provider === 'codex' ? { path: file } : {}) });
  const kept = (forProvider, key) => new Map(provider !== forProvider ? []
    : [...polled, ...cold].map((file, i) => [key(file, i), tail(file)]));
  return asked({
    ships: new Map([[shipId, { id: shipId, project: 'alpha', kind: 'main', provider, name: 'Ship-1' }]]),
    projects: new Map([['alpha', {}]]),
    files: new Map(polled.map((file) => [file, tail(file)])),
    model: {
      claudeTails: kept('claude', (file) => file),
      codexTailsByRollout: kept('codex', (file, i) => path.join(DIR, `key-${i}.jsonl`)),
    },
  }, shipId);
}

test('a polled tail is asked about before a cold one, whichever ranks higher', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const thread = v7(NOW - HOUR);
  const first = rollout('2026-11-01T11-00-00', thread);
  const later = rollout('2026-11-01T11-30-00', thread, v7(NOW, '000000000002'));
  assert.equal(lookUp('codex', thread, { polled: [first], cold: [later] }), first);
  assert.equal(lookUp('codex', thread, { cold: [first, later] }), later);
});

test('a kept tail whose path is not local and absolute is refused, as a polled one is', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const session = 'c1a0de00-0000-4000-8000-000000000001';
  const thread = v7(NOW - HOUR);
  const cases = [
    ['claude', session, path.join(DIR, `${session}.jsonl`),
      [`\\\\server\\share\\${session}.jsonl`, path.join('relative', `${session}.jsonl`)]],
    // Each refused rollout has an own id, so it would rank above the local one, which has none.
    ['codex', thread, rollout('2026-11-01T11-00-00', thread),
      [`\\\\server\\share\\${path.basename(rollout('2026-11-01T11-30-00', thread, v7(NOW - 1, '000000000002')))}`,
        `/srv/zz\\${path.basename(rollout('2026-11-01T11-40-00', thread, v7(NOW, '000000000003')))}`]],
  ];
  for (const [provider, id, local, refused] of cases) {
    assert.equal(lookUp(provider, id, { cold: refused }), 'TERMINAL_NOT_FOUND', provider);
    assert.equal(lookUp(provider, id, { cold: [...refused, local] }), local, provider);
  }
});
