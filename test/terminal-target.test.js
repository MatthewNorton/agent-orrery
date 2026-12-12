'use strict';

// How resolveTerminalTarget (src/main/terminal/target.js) ranks a session's tails: both sides of
// the 24 h limit on the date of a Codex rollout's own id, ids in capitals, a UUIDv7 dated at time
// 0, a Codex tail whose name gives no session id, and Claude tails, whose names are not read as
// rollout ids. The clock is fixed for each test.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveTerminalTarget } = require('../src/main/terminal/target');
const { codexShipId, v7 } = require('./support/transcripts');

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
