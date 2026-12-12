'use strict';

// Which Claude records the live Tracker (src/main/live/claude-records.js) and the history
// ReplaySource apply, fed the same transcript: a record is applied only when history's timestamp
// test accepts it, and only a JSON object is a record.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SEC, T0, CLAUDE_SESSION, SHIP_ID, appendJsonl, createWorld, ofType, claude } = require('./support/transcripts');
const { runBoth } = require('./support/both-models');

const DAY = 24 * 60 * 60 * SEC;
const iso = (ms) => new Date(ms).toISOString();

async function replayAt(world, at) {
  const replay = world.replay();
  await replay.source.index();
  await replay.source.seek(T0);
  await replay.source.advanceTo(at);
  return replay.source.snapshot();
}

test('agree: a Claude record is applied only when its timestamp passes history\'s test', async (t) => {
  const cases = [
    ['missing', undefined, false], ['null', null, false], ['empty', '', false], ['unparsable', 'soon', false],
    ['a number in range', T0 + 1 * SEC, true], ['0', 0, false], ['negative', -1, false],
    ['before 2000', '1999-12-31T23:59:59.000Z', false], ['more than a day ahead', iso(T0 + 2 * DAY), false],
  ];
  for (const [name, timestamp, applied] of cases) await t.test(name, async (st) => {
    const { live, replay } = await runBoth(st, {
      records: (dir) => {
        const edit = claude.tool(dir, T0, 'toolu_e', 'Edit', { file_path: path.join(dir, 'src', 'a.js') });
        if (timestamp === undefined) delete edit.timestamp;
        else edit.timestamp = timestamp;
        return [claude.prompt(dir, T0), edit, claude.result(dir, T0 + 2 * SEC, 'toolu_e')];
      },
    });
    const facts = (events, snapshot) => [ofType(events, 'build').length, snapshot.ships[0].lastEvent - T0];
    const expected = [applied ? 1 : 0, 2 * SEC];
    assert.deepEqual(facts(live.events, live.snapshot), expected, `live, ${name}`);
    assert.deepEqual(facts(replay.events, replay.snapshot), expected, `history, ${name}`);
  });
});

test('agree: a line that is not a JSON object is skipped, and the lines after it in the same read are applied', async (t) => {
  const { live, replay } = await runBoth(t, {
    records: (dir) => [
      claude.prompt(dir, T0), null, 42, 'x', [], true,
      claude.tool(dir, T0 + 1 * SEC, 'toolu_e', 'Edit', { file_path: path.join(dir, 'src', 'a.js') }),
      claude.result(dir, T0 + 2 * SEC, 'toolu_e'),
    ],
  });
  const facts = (events, snapshot) => [ofType(events, 'build').length, snapshot.ships[0].lastEvent - T0];
  assert.deepEqual(facts(live.events, live.snapshot), [1, 2 * SEC]);
  assert.deepEqual(facts(replay.events, replay.snapshot), [1, 2 * SEC]);
});

test('agree: undated records after a turn ends move no ship time and put off no done', async (t) => {
  const { world, live } = await runBoth(t, {
    records: (dir) => [claude.prompt(dir, T0), claude.turnDone(dir, T0 + 1 * SEC)],
  });
  // What Claude Code writes after a turn, undated (a request copy, the last prompt, the mode), and
  // a reply with no time, which either model would act on if it dated it.
  const reply = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'private' }] } };
  const undated = [
    claude.blob(reply), { type: 'last-prompt', sessionId: CLAUDE_SESSION }, { type: 'mode', sessionId: CLAUDE_SESSION },
    { ...reply, cwd: world.projectDir, sessionId: CLAUDE_SESSION },
  ];
  for (const at of [T0 + 6 * SEC, T0 + 10 * SEC]) {
    world.clock.set(at);
    appendJsonl(world.claudeFile(), undated, at);
    live.tracker.pollFiles();
  }
  world.clock.set(T0 + 11 * SEC);
  live.tracker.pollFiles();
  // A scan would date the project's activity by the file's time, apart from this; the times here
  // are the records'.
  const times = (snapshot) => [snapshot.ships[0].lastEvent - T0, snapshot.projects[0].lastActivity - T0];
  assert.deepEqual(times(live.tracker.snapshot()), [1 * SEC, 1 * SEC]);
  assert.equal(live.tracker.snapshot().ships[0].attention, 'done', 'done comes 10 s after the turn end, not after the last undated record');
  // History's timeline ends at a transcript's last dated record, so it reads the bytes live read
  // on its way to a later one: the next prompt, past the time history is asked for.
  appendJsonl(world.claudeFile(), [claude.prompt(world.projectDir, T0 + 20 * SEC)], T0 + 20 * SEC);
  world.clock.set(T0 + 19 * SEC);
  assert.deepEqual(times(await replayAt(world, T0 + 19 * SEC)), [1 * SEC, 1 * SEC]);
});

test('agree: a transcript found while the app runs gets no ship from undated records, and its ship at its first dated one', async (t) => {
  const opening = [{ type: 'mode', sessionId: CLAUDE_SESSION }, { type: 'permission-mode', sessionId: CLAUDE_SESSION }];
  const world = createWorld(t);
  const dir = world.projectDir;
  const { tracker } = world.live();
  // Not a startup scan: at startup a transcript written in the last 5 minutes gets a ship from its
  // file's time, whatever its records say.
  tracker.scan(true);
  world.clock.set(T0 + 5 * SEC);
  appendJsonl(world.claudeFile(), opening, T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(tracker.snapshot().ships, []);
  assert.deepEqual((await replayAt(world, T0 + 5 * SEC)).ships, []);

  world.clock.set(T0 + 9 * SEC);
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 + 8 * SEC)], T0 + 9 * SEC);
  tracker.pollFiles();
  const ships = (snapshot) => snapshot.ships.map((ship) => [ship.id, ship.lastEvent - T0]);
  assert.deepEqual(ships(tracker.snapshot()), [[SHIP_ID, 8 * SEC]]);
  assert.deepEqual(ships(await replayAt(world, T0 + 9 * SEC)), [[SHIP_ID, 8 * SEC]]);
});
