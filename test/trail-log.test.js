'use strict';

// src/main/trail/log.js: the panel's worded sessions, kept while nothing they depend on changed,
// and the `trail` events for the sessions the log changed since the last batch.

const test = require('node:test');
const assert = require('node:assert/strict');
const words = require('../src/main/trail/words');
const { createTrailLog } = require('../src/main/trail/log');
const { SEC, DAY, T0, ref } = require('./support/trail');

const idle = () => false;

// A log in memory, and a count of the sessions it words (each call of words.sessionView).
function logOf(t) {
  const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => undefined, projectPath: () => null, now: () => T0 });
  const worded = t.mock.method(words, 'sessionView');
  const enter = (session, ts = T0, project = 'orion-api') => log.store.enter(log.store.session(ref(session, project)), ts);
  const end = (session, ts) => log.store.end(log.store.session(ref(session)), ts, 'done');
  const fresh = (running = idle) => words.projectLog(log.store.list(), 'orion-api', { running, rev: 0 }).sessions;
  return { log, enter, end, fresh, worded: () => worded.mock.callCount(), reset: () => worded.mock.resetCalls() };
}

test('trail log: the panel\'s answer words only the sessions that changed since it was last worded', (t) => {
  const { log, enter, end, fresh, worded, reset } = logOf(t);
  for (const [i, session] of ['s-1', 's-2', 's-3'].entries()) enter(session, T0 - i * SEC);
  assert.equal(log.view('orion-api', idle).sessions.length, 3);
  assert.equal(worded(), 3);

  reset();
  log.view('orion-api', idle);
  assert.equal(worded(), 0, 'nothing changed: nothing worded');

  end('s-2', T0 + 1 * SEC);
  const after = log.view('orion-api', idle);
  assert.equal(worded(), 1, 'one session changed');
  assert.deepEqual(after.sessions, fresh(), 'what was kept is what it would word now');

  // A tool call that counts in the session's newest work crumb changes no crumb count.
  const s3 = log.store.session(ref('s-3'));
  log.store.work(s3, T0 + 3 * SEC, 'Exploring');
  log.view('orion-api', idle);
  reset();
  const before = s3.crumbs.length;
  log.store.work(s3, T0 + 4 * SEC, 'Exploring');
  assert.equal(s3.crumbs.length, before);
  assert.deepEqual(log.view('orion-api', idle).sessions, fresh());
  assert.equal(worded(), 1, 'a merged crumb is a change too');

  reset();
  const flying = (session) => session.session === 's-3';
  assert.deepEqual(log.view('orion-api', flying).sessions, fresh(flying));
  assert.equal(worded(), 1, 'a ship flies one now');

  reset();
  log.view('orion-api', flying, words.EXPORT);
  assert.equal(worded(), 3, 'the export words every session afresh');
});

test('trail log: a session is worded with its project\'s path, and worded again when that path changes', () => {
  const paths = { 'orion-api': '/srv/code/orion' };
  const log = createTrailLog({ dir: null, forgotten: () => ({}), shipRecord: () => undefined, projectPath: (id) => paths[id], now: () => T0 });
  const session = log.store.session(ref('s-1'));
  log.store.enter(session, T0);
  // Stored before an edit in a worktree counted in the project.
  log.store.build(session, { ts: T0 + SEC, file: '.claude/worktrees/fix-x/src/a.js', bucket: '.claude', key: '.claude', isNew: false });
  const planets = (view) => view.sessions[0].route.stops.map((stop) => stop.planet);
  assert.deepEqual(planets(log.view('orion-api', idle)), ['src']);
  assert.deepEqual(planets(log.view('orion-api', idle, words.EXPORT)), ['src'], 'the export too');
  assert.deepEqual(log.updates(true, () => idle).map((event) => event.session.route.stops.map((stop) => stop.planet)), [['src']]);
  delete paths['orion-api']; // the project forgotten: no path to read the crumb by
  assert.deepEqual(planets(log.view('orion-api', idle)), ['.claude'], 'the kept wording is not used for another path');
  assert.equal(session.crumbs[1].file, '.claude/worktrees/fix-x/src/a.js', 'the stored crumb is as it was');
});

test('trail log: the kept wordings are bounded', (t) => {
  const { log, enter, worded, reset } = logOf(t);
  enter('s-0', T0, 'vega-ui');
  for (let i = 1; i <= 1000; i++) enter(`s-${i}`, T0 - i * SEC);
  log.updates(true, () => idle);
  assert.equal(worded(), 1001);
  reset();
  log.view('vega-ui', idle);
  assert.equal(worded(), 1, 'the wording used longest ago was let go');
});

test('trail log: a batch\'s updates word only the sessions that changed, build `running` only then, and nothing while LIVE is not shown', (t) => {
  const { log, enter, end, worded, reset } = logOf(t);
  let built = 0;
  const running = () => { built++; return idle; };
  for (const [i, session] of ['s-1', 's-2', 's-3'].entries()) enter(session, T0 - i * SEC);
  enter('s-9', T0, 'vega-ui');
  const first = log.updates(true, running);
  assert.deepEqual(first.map((each) => [each.project, each.total]), [['orion-api', 3], ['orion-api', 3], ['orion-api', 3], ['vega-ui', 1]]);
  assert.equal(built, 1);

  reset();
  assert.deepEqual(log.updates(true, running), []);
  assert.equal(built, 1, 'a batch that changed nothing builds nothing');

  end('s-2', T0 + 1 * SEC);
  const [update, ...more] = log.updates(true, running);
  assert.deepEqual(more, []);
  assert.equal(worded(), 1, 'one changed session among several: one worded');
  const s2 = log.store.list().find((session) => session.session === 's-2');
  assert.deepEqual([update.type, update.project, update.total, update.id, update.session.id, update.session.ending, 'seq' in update],
    ['trail', 'orion-api', 3, words.panelId(s2), words.panelId(s2), 'done', false]);
  assert.equal(update.rev, log.view('orion-api', idle).rev);

  reset();
  built = 0;
  end('s-1', T0 + 2 * SEC);
  assert.deepEqual(log.updates(false, running), [], 'history is shown');
  assert.deepEqual([worded(), built], [0, 0]);
  assert.deepEqual(log.updates(true, running), [], 'the changes made while history was shown were let go');
});

test('trail log: what the log lets go goes out too: a session cut, or one dropped, with its project\'s new total', (t) => {
  const { log, enter, fresh } = logOf(t);
  // One session past the per-session cap: retain cuts its oldest crumbs.
  const long = log.store.session(ref('s-long'));
  for (let i = 0; i <= log.store.limits.perSession; i++) log.store.drone(long, T0 - (3000 - i) * SEC, 'launched', `Claude-${i}`);
  enter('s-2');
  const before = log.view('orion-api', idle).sessions.find((session) => session.id === words.panelId(long));
  log.updates(true, () => idle);
  log.save();
  const [cut, ...more] = log.updates(true, () => idle);
  assert.deepEqual(more, []);
  assert.deepEqual([cut.id, cut.total], [words.panelId(long), 2]);
  assert.ok(cut.session.rowTotal < before.rowTotal, `${cut.session.rowTotal} < ${before.rowTotal}`);
  assert.deepEqual(log.view('orion-api', idle).sessions, fresh(), 'no kept wording outlives the cut');

  // A session whose every crumb is on a day past the days kept: retain drops it.
  const old = log.store.session(ref('s-old'));
  log.store.drone(old, T0 - 400 * DAY, 'launched', 'Claude-9');
  const days = log.store.session(ref('s-days'));
  for (let i = 0; i < log.store.limits.days; i++) log.store.drone(days, T0 - (i + 1) * DAY, 'launched', 'Claude-8');
  log.updates(true, () => idle);
  log.save();
  const gone = log.updates(true, () => idle).find((each) => each.id === words.panelId(old));
  assert.deepEqual(gone, { type: 'trail', project: 'orion-api', rev: gone.rev, total: 3, id: words.panelId(old), session: null });
  assert.equal(log.view('orion-api', idle).total, 3);
});

test('trail log: updates whose wording throws are tried once more, then let go', (t) => {
  const { log, enter } = logOf(t);
  t.mock.method(console, 'warn', () => {});
  const broken = () => { throw new Error('no running ships'); };
  enter('s-1');
  assert.deepEqual(log.updates(true, broken), []);
  assert.deepEqual(log.updates(true, () => idle).map((each) => each.session.ship), ['Unnamed ship'], 'the next batch carries it');
  assert.deepEqual(log.updates(true, () => idle), []);

  enter('s-2');
  assert.deepEqual([log.updates(true, broken), log.updates(true, broken)], [[], []]);
  assert.deepEqual(log.updates(true, () => idle), [], 'two failures: let go');
  enter('s-3');
  assert.deepEqual(log.updates(true, broken), []);
  assert.equal(log.updates(true, () => idle).length, 1, 'a failure after a let-go is tried again too');
});

test('trail log: one session whose wording throws stops no other session\'s update, and is sent with the next', (t) => {
  const { log, enter } = logOf(t);
  t.mock.method(console, 'warn', () => {});
  enter('s-1');
  enter('s-2', T0 + 1 * SEC);
  enter('s-9', T0, 'vega-ui');
  words.sessionView.mock.mockImplementationOnce(() => { throw new Error('a crumb it cannot word'); });
  const named = (updates) => updates.map((each) => each.id).sort();
  const ids = Object.fromEntries(log.store.list().map((session) => [session.session, words.panelId(session)]));
  assert.deepEqual(named(log.updates(true, () => idle)), [ids['s-2'], ids['s-9']].sort());
  assert.deepEqual(named(log.updates(true, () => idle)), [ids['s-1']]);
});

test('trail log: a drone whose parent\'s ship name changed is sent again; a parent\'s other changes send the parent alone', (t) => {
  const { log, enter } = logOf(t);
  enter('s-1');
  const parent = log.store.session(ref('s-1'));
  log.store.describe(parent, { alias: 'Orion-1' });
  log.store.enter(log.store.session({ ...ref('s-2'), kind: 'drone', parent: 's-1' }), T0 + 1 * SEC);
  const sent = () => log.updates(true, () => idle).map((each) => [each.session.ship, each.session.parent]);
  assert.deepEqual(sent().sort(), [['Orion-1', null], ['Unnamed ship', 'Orion-1']]);

  log.store.describe(parent, { alias: 'Orion-2' });
  assert.deepEqual(sent().sort(), [['Orion-2', null], ['Unnamed ship', 'Orion-2']]);

  log.store.work(parent, T0 + 2 * SEC, 'Exploring');
  assert.deepEqual(sent(), [['Orion-2', null]]);
});

test('trail log: a project whose sessions cannot be listed stops no other project\'s updates, and is sent with the next', (t) => {
  const { log, enter } = logOf(t);
  t.mock.method(console, 'warn', () => {});
  enter('s-1');
  enter('s-9', T0, 'vega-ui');
  const listed = t.mock.method(words, 'projectSessions');
  listed.mock.mockImplementationOnce(() => { throw new Error('a list it cannot make'); });
  const projects = (updates) => updates.map((each) => each.project);
  assert.deepEqual(projects(log.updates(true, () => idle)), ['vega-ui']);
  assert.deepEqual(projects(log.updates(true, () => idle)), ['orion-api']);
});

test('trail log: a drone that cannot be worded again as its parent is renamed stops nothing, and is sent with the next', (t) => {
  const { log, enter } = logOf(t);
  t.mock.method(console, 'warn', () => {});
  enter('s-1');
  const parent = log.store.session(ref('s-1'));
  log.store.describe(parent, { alias: 'Orion-1' });
  log.store.enter(log.store.session({ ...ref('s-2'), kind: 'drone', parent: 's-1' }), T0 + 1 * SEC);
  log.updates(true, () => idle);

  log.store.describe(parent, { alias: 'Orion-2' });
  // The parent is worded first, then the drone.
  words.sessionView.mock.mockImplementationOnce(() => { throw new Error('a crumb it cannot word'); }, words.sessionView.mock.callCount() + 1);
  const sent = () => log.updates(true, () => idle).map((each) => [each.session.ship, each.session.parent]);
  assert.deepEqual(sent(), [['Orion-2', null]]);
  assert.deepEqual(sent(), [['Unnamed ship', 'Orion-2']]);
});
