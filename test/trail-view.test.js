'use strict';

// The ship's log as the chrome gets it from the live Tracker (src/main/tracker.js trailView and
// its `trail` events, src/main/trail/log.js view and updates).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SEC, MIN, T0, SLUG, claude } = require('./support/transcripts');
const { startClaude, appendAndPoll, pollAt, sweepAt } = require('./support/live-session');

// A live Claude session, and the `trail` events its Tracker emits from here on.
function watched(t) {
  const session = startClaude(t);
  const updates = [];
  session.tracker.on('trail', (batch) => updates.push(...batch));
  return { ...session, updates, takeUpdates: () => updates.splice(0) };
}

test('trail view: LIVE finds the log by the project\'s id; history by its path', (t) => {
  const { tracker, dir } = watched(t);
  const live = tracker.trailView({ id: SLUG, path: dir }, true);
  assert.deepEqual([live.total, live.sessions.length], [1, 1]);
  const [shown] = live.sessions;
  assert.deepEqual([shown.ship, shown.provider, shown.ending, shown.endingText], ['Claude-1', 'claude', 'running', 'Still running']);
  assert.deepEqual(shown.rows.map((row) => row.words), ['Came into view']);

  // History numbers projects apart: the same log, by the project's path.
  const then = tracker.trailView({ id: 'history-7', path: dir }, false);
  assert.deepEqual(then.sessions.map((each) => each.id), [shown.id]);

  const none = { rev: live.rev, total: 0, sessions: [] };
  assert.deepEqual(tracker.trailView({ id: 'history-7', path: dir }, true), none, 'LIVE never reads a history id');
  assert.deepEqual(tracker.trailView({ id: 'x', path: path.join(dir, 'elsewhere') }, false), none);
  assert.deepEqual(tracker.trailView({ id: 'x', path: null }, false), none);
  assert.deepEqual(tracker.trailView(null, true), none);
});

test('trail view: each batch that changes a session is followed by one trail event for it, outside the model\'s sequence', (t) => {
  const session = watched(t);
  const { tracker, dir, takeUpdates } = session;
  takeUpdates();
  const events = appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_e1', 'Edit', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_e1'),
  ], T0 + 2 * SEC);
  const [update, ...more] = takeUpdates();
  assert.deepEqual(more, []);
  assert.deepEqual([update.type, update.project, update.total, update.id, 'seq' in update], ['trail', SLUG, 1, update.session.id, false]);
  assert.deepEqual(update.session.rows[0].files, [path.join('src', 'a.js')]);
  assert.equal(tracker.snapshot().eventSequence, events.at(-1).seq, 'the log takes no number of the model\'s');
  assert.ok(events.every((event) => event.type !== 'trail'), 'the model\'s batch is as it was');

  // A poll that changes nothing sends nothing.
  pollAt(session, T0 + 3 * SEC);
  assert.deepEqual(takeUpdates(), []);

  // The ship warps out: the session went quiet, and where it left off is said.
  sweepAt(session, T0 + 2 * SEC + 5 * MIN + 1);
  const [quiet] = takeUpdates();
  assert.ok(quiet.rev > update.rev);
  assert.deepEqual([quiet.session.id, quiet.session.ending, quiet.session.endingText], [update.session.id, 'quiet', 'Went quiet']);
  assert.deepEqual(quiet.session.leftOff, { time: quiet.session.rows.find((row) => row.kind === 'edit').time, words: 'Last edited', object: path.join('src', 'a.js') });
  assert.deepEqual(tracker.trailView({ id: SLUG, path: dir }, true).sessions[0], quiet.session);

  // A forgotten project's log is gone, by id and by path.
  tracker.forgetProject(SLUG);
  for (const live of [true, false]) assert.equal(tracker.trailView({ id: SLUG, path: dir }, live).total, 0);
});

test('trail view: while the window does not show LIVE, a batch that changes the log sends no trail event', (t) => {
  let shown = false;
  const session = startClaude(t, { trackerOptions: { trailShown: () => shown } });
  const { tracker, dir } = session;
  const updates = [];
  tracker.on('trail', (batch) => updates.push(...batch));
  appendAndPoll(session, [claude.tool(dir, T0 + 1 * SEC, 'toolu_h1', 'Read', { file_path: path.join(dir, 'a.js') })], T0 + 1 * SEC);
  assert.deepEqual(updates, []);
  shown = true;
  appendAndPoll(session, [claude.tool(dir, T0 + 2 * SEC, 'toolu_h2', 'Read', { file_path: path.join(dir, 'b.js') })], T0 + 2 * SEC);
  assert.equal(updates.length, 1);
});

test('trail view: a log that cannot be worded leaves the panel without it and never stops a batch', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const session = watched(t);
  const { tracker, dir, takeUpdates } = session;
  t.mock.method(tracker.trail.store, 'list', () => { throw new Error('unreadable'); });
  assert.equal(tracker.trailView({ id: SLUG, path: dir }, true), null);
  const events = appendAndPoll(session, [claude.tool(dir, T0 + 1 * SEC, 'toolu_r1', 'Read', { file_path: path.join(dir, 'a.js') })], T0 + 1 * SEC);
  assert.deepEqual(events.map((event) => event.type), ['ship-updated', 'activity']);
  assert.deepEqual(takeUpdates(), []);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), ['[trail] unreadable']);
});
