'use strict';

// Which Claude records move a ship's time in the live Tracker (src/main/live/claude-records.js) and
// the history ReplaySource, fed the same transcript: only a record that shows work
// (claudeRecordToSignals in src/main/transcripts/claude.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { SEC, MIN, T0, CLAUDE_SESSION, SHIP_ID, appendJsonl, createWorld, claude, iso } = require('./support/transcripts');
const { runBoth, replayAt, times } = require('./support/both-models');

// Records of Claude Code's own, none of which shows work. Invented contents.
const own = (dir, ts) => [
  { type: 'attachment', timestamp: iso(ts), cwd: dir, sessionId: CLAUDE_SESSION, attachment: { type: 'note' } },
  { type: 'queue-operation', timestamp: iso(ts), sessionId: CLAUDE_SESSION, operation: 'dequeue' },
  { type: 'system', subtype: 'note', timestamp: iso(ts), cwd: dir, sessionId: CLAUDE_SESSION },
  { type: 'pr-link', timestamp: iso(ts), sessionId: CLAUDE_SESSION },
];
const ships = (snapshot) => snapshot.ships.map((ship) => [ship.id, ship.lastEvent - T0]);

function append(world, live, at) {
  world.clock.set(at);
  appendJsonl(world.claudeFile(), own(world.projectDir, at), at);
  live.tracker.pollFiles();
  live.tracker.sweepShips();
}

test('agree: records Claude Code writes after a turn ends move no ship time and put off no done', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.turnDone(dir, T0 + 1 * SEC)],
  });
  append(world, live, T0 + 4 * SEC);
  append(world, live, T0 + 8 * SEC);
  world.clock.set(T0 + 12 * SEC);
  live.tracker.pollFiles();
  assert.deepEqual(times(live.tracker.snapshot()), [1 * SEC, 1 * SEC]);
  assert.equal(live.tracker.snapshot().ships[0].attention, 'done', 'done 10 s after the turn end');
  assert.deepEqual(times(await replayAt(world, T0 + 8 * SEC)), [1 * SEC, 1 * SEC]);
});

test('agree: a record Claude Code writes after the ship has gone makes no ship', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.turnDone(dir, T0 + 1 * SEC)],
  });
  world.clock.set(T0 + 7 * MIN);
  live.tracker.sweepShips();
  assert.deepEqual(live.tracker.snapshot().ships, [], 'gone 5 minutes after its last work');
  append(world, live, T0 + 20 * MIN);
  assert.deepEqual(live.tracker.snapshot().ships, []);
  assert.deepEqual((await replayAt(world, T0 + 20 * MIN)).ships, []);
});

test('agree: a quiet spell in a turn with only records Claude Code writes lets the ship go after 5 minutes', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.tool(dir, T0 + 1 * SEC, 'toolu_b', 'Bash', {})],
  });
  append(world, live, T0 + 3 * MIN);
  append(world, live, T0 + 6 * MIN);
  assert.deepEqual(live.tracker.snapshot().ships, []);
  assert.deepEqual((await replayAt(world, T0 + 6 * MIN)).ships, []);
});

test('agree: a tool result under an id history does not carry as written is work, and closes its call', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.tool(dir, T0 + 1 * SEC, 'call|1', 'AskUserQuestion', {})],
  });
  world.clock.set(T0 + 6 * MIN);
  appendJsonl(world.claudeFile(), [claude.result(world.projectDir, T0 + 6 * MIN, 'call|1')], T0 + 6 * MIN);
  live.tracker.pollFiles();
  live.tracker.sweepShips();
  const facts = (snapshot) => snapshot.ships.map((ship) => [ship.id, ship.lastEvent - T0, ship.attention]);
  assert.deepEqual(facts(live.tracker.snapshot()), [[SHIP_ID, 6 * MIN, null]]);
  assert.deepEqual(facts(await replayAt(world, T0 + 6 * MIN)), [[SHIP_ID, 6 * MIN, null]]);
});

test('agree: a call and its result meet only by the same text: no drone for an id that is no text, none back for a padded id', async (t) => {
  const kinds = (snapshot) => snapshot.ships.map((ship) => ship.kind);
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.tool(dir, T0 + 1 * SEC, 7, 'Agent', {})],
  });
  assert.deepEqual(kinds(live.tracker.snapshot()), ['main']);
  assert.deepEqual(kinds(await replayAt(world, T0 + 1 * SEC)), ['main']);

  const dir = world.projectDir;
  world.clock.set(T0 + 3 * SEC);
  appendJsonl(world.claudeFile(), [
    claude.tool(dir, T0 + 2 * SEC, ' toolu_p', 'Agent', {}), claude.result(dir, T0 + 3 * SEC, 'toolu_p'),
  ], T0 + 3 * SEC);
  live.tracker.pollFiles();
  assert.deepEqual(kinds(live.tracker.snapshot()), ['main', 'drone']);
  assert.deepEqual(kinds(await replayAt(world, T0 + 3 * SEC)), ['main', 'drone']);
});

test('agree: two edits in one record with no ids of their own count two builds', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => {
      const edit = (name) => claude.tool(dir, T0 + 1 * SEC, undefined, 'Edit', { file_path: `${dir}/src/${name}` }).message.content[0];
      const both = claude.tool(dir, T0 + 1 * SEC, undefined, 'Edit', {});
      both.message.content = [edit('a.js'), edit('b.js')];
      return [claude.prompt(dir, T0), both];
    },
  });
  const builds = (snapshot) => snapshot.projects[0].totalBuilds;
  assert.equal(builds(live.tracker.snapshot()), 2);
  assert.equal(builds(await replayAt(world, T0 + 1 * SEC)), 2);
});

// The records a transcript can open with that show no work: undated ones, and dated ones of Claude Code's own.
const OPENINGS = {
  undated: () => [{ type: 'mode', sessionId: CLAUDE_SESSION }, { type: 'permission-mode', sessionId: CLAUDE_SESSION }],
  'dated, of its own': own,
};

for (const [name, opening] of Object.entries(OPENINGS)) {
  test(`agree: a transcript found while the app runs, opening with records that show no work (${name}), gets its ship at its first that does`, async (t) => {
    const world = createWorld(t);
    const dir = world.projectDir;
    const { tracker } = world.live();
    // Not a startup scan: at startup a transcript written in the last 5 minutes gets a ship from its
    // file's time, whatever its records say.
    tracker.scan(true);
    world.clock.set(T0 + 5 * SEC);
    appendJsonl(world.claudeFile(), opening(dir, T0 + 5 * SEC), T0 + 5 * SEC);
    tracker.scan(false);
    tracker.pollFiles();
    assert.deepEqual(tracker.snapshot().ships, []);
    // Live's scan has made the project from the folder; history makes one only from a record.
    const early = await replayAt(world, T0 + 5 * SEC);
    assert.deepEqual([early.ships, early.projects], [[], []]);

    world.clock.set(T0 + 9 * SEC);
    appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 + 8 * SEC)], T0 + 9 * SEC);
    tracker.pollFiles();
    assert.deepEqual(ships(tracker.snapshot()), [[SHIP_ID, 8 * SEC]]);
    assert.deepEqual(ships(await replayAt(world, T0 + 9 * SEC)), [[SHIP_ID, 8 * SEC]]);
  });
}
