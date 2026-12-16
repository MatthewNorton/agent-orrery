'use strict';

// src/main/attention-notifier.js: the desktop notification main raises for an agent that comes to
// need you, and what a click on it does.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createAttentionNotifier, SHIP_THROTTLE_MS, GLOBAL_THROTTLE_MS, NOTIFICATIONS_KEPT,
} = require('../src/main/attention-notifier');
const { focusableWindow, fakeNotifications } = require('./support/main-wiring');

/** An agent's public shape, as a ship-updated event carries it. */
const ship = (id, attention = 'permission', project = 'p') => ({ id, name: id, project, attention });
const updated = (id, attention, project) => ({ type: 'ship-updated', ship: ship(id, attention, project) });

/**
 * A notifier over fakes; `state` says whether it is live, which window there is and what time it is.
 * Given the test `t`, what it warns is in `warned`.
 */
function setup({ t, Notification, supported, showThrows, live = true, win = focusableWindow(), names = {} } = {}) {
  const fakes = fakeNotifications({ supported, showThrows });
  const state = { live, win, enabled: true, now: 1_000_000 };
  const answered = [], warned = [];
  if (t) t.mock.method(console, 'warn', (message) => warned.push(message));
  const notifier = createAttentionNotifier({
    Notification: Notification === undefined ? fakes.Notification : Notification,
    isLive: () => state.live,
    getWindow: () => state.win,
    projectName: (id) => names[id] ?? (id === 'p' ? 'Orrery' : id),
    answer: (shown) => answered.push(shown),
    enabled: () => state.enabled,
    now: () => state.now,
  });
  /** `id` comes to need you: its attention goes from none to `attention`. */
  const needs = (id, attention = 'permission') => notifier.observe([updated(id, null), updated(id, attention)]);
  const titles = () => fakes.made.map((n) => n.options.title);
  return { notifier, fakes, made: fakes.made, state, answered, warned, needs, titles };
}

test('an agent that comes to need you raises one sticky notification that names it, what it waits on and its project', () => {
  const { made, needs } = setup();
  needs('Claude-3');
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].options, { title: 'Claude-3 needs you', body: 'Needs permission · Orrery', timeoutType: 'never' },
    'no timeout, so it can still be clicked; silent is left as it was');
  assert.equal(made[0].shown, true);
});

test('a project name is shown as one plain line of at most 80 characters', () => {
  const { notifier, made } = setup({ names: { evil: 'Repo\nsecond line\u202Eexe.txt' + 'y'.repeat(300) } });
  notifier.observe([updated('Claude-3', null, 'evil'), updated('Claude-3', 'permission', 'evil')]);
  assert.equal(made[0].options.body, 'Needs permission · ' + ('Repo second lineexe.txt' + 'y'.repeat(300)).slice(0, 79) + '…');
});

test('only a change from no attention to one that needs you raises one, in the renderer\'s words', () => {
  const { notifier, titles, made, state } = setup();
  notifier.observe([{ type: 'ship-spawned', ship: ship('spawned-waiting') }]);
  notifier.observe([updated('stalled', 'stalled'), updated('stalled', 'permission')]);
  notifier.observe([updated('done', null), updated('done', 'done')]);
  assert.deepEqual(titles(), [], 'spawned waiting, from another attention, or done: none');
  notifier.observe([updated('Codex-1', null), updated('Codex-1', 'question')]);
  assert.deepEqual([titles(), made[0].options.body], [['Codex-1 needs you'], 'Question · Orrery']);
  state.now += SHIP_THROTTLE_MS;
  notifier.observe([updated('Codex-1', 'question')]);
  assert.equal(made.length, 1, 'a ship-updated that keeps the attention raises none');
});

test('nothing is raised when notifications are unsupported, missing (as in every test mode), or their check throws', (t) => {
  const { made: unsupported, needs: needsUnsupported } = setup({ supported: false });
  needsUnsupported('Claude-3');
  assert.equal(unsupported.length, 0);
  // With no Notification class there is none to count: a try at one would throw and be warned.
  const missing = setup({ t, Notification: null });
  missing.needs('Claude-3');
  assert.deepEqual(missing.warned, []);
  t.mock.restoreAll();
  const { made, needs, warned } = setup({ t, supported: () => { throw new Error('no session'); } });
  needs('Claude-3');
  needs('Codex-1');
  assert.equal(made.length, 0);
  assert.deepEqual(warned, ['[notify] notification support check failed: no session'], 'said once');
});

test('nothing is raised while history shows; an agent already waiting when live comes back raises none', () => {
  const { made, needs, notifier, state } = setup({ live: false });
  needs('Claude-3');
  state.live = true;
  notifier.observe([updated('Claude-3', 'permission')]);
  assert.equal(made.length, 0);
  needs('Codex-1');
  assert.equal(made.length, 1, 'a new one in live does');
});

test('one notification per agent per 30 s, and one for any agent per 10 s', () => {
  const { needs, titles, state } = setup();
  needs('Claude-3');
  state.now += SHIP_THROTTLE_MS - 1;
  needs('Claude-3');
  assert.deepEqual(titles(), ['Claude-3 needs you'], 'the same agent inside 30 s');
  state.now += 1;
  needs('Claude-3');
  needs('Codex-1');
  assert.deepEqual(titles(), ['Claude-3 needs you', 'Claude-3 needs you'], 'another agent inside 10 s');
  state.now += GLOBAL_THROTTLE_MS;
  needs('Codex-1');
  assert.equal(titles().length, 3);
});

test('an agent that departed and came back is not held by its own earlier notification', () => {
  const { notifier, needs, titles, state } = setup();
  needs('Claude-3');
  notifier.observe([{ type: 'ship-departed', shipId: 'Claude-3', ts: 0 }]);
  state.now += GLOBAL_THROTTLE_MS;
  notifier.observe([{ type: 'ship-spawned', ship: ship('Claude-3', null) }, updated('Claude-3', 'question')]);
  assert.equal(titles().length, 2);
});

test('a notification whose show() throws is logged, not kept, and holds no throttle', (t) => {
  const { notifier, needs, warned, made } = setup({ t, showThrows: true });
  needs('Claude-3');
  needs('Codex-1');
  assert.deepEqual([made.length, notifier.keptCount, warned.length], [2, 0, 2]);
  assert.match(warned[0], /^\[notify\] notification failed: no notification server$/);
});

test('a click restores a minimized window, shows and focuses it, then answers for its agent', () => {
  const { needs, made, state, answered, notifier } = setup();
  state.win.minimized = true;
  needs('Claude-3');
  made[0].emit('click');
  assert.deepEqual([state.win.calls, answered, notifier.keptCount],
    [['restore', 'show', 'focus'], [{ id: 'Claude-3', name: 'Claude-3' }], 0]);
});

test('a click with the window destroyed or gone does nothing more', (t) => {
  const warned = [];
  t.mock.method(console, 'warn', (message) => warned.push(message));
  for (const gone of ['destroyed', 'missing']) {
    const { needs, made, state, answered } = setup();
    const win = state.win;
    if (gone === 'destroyed') win.destroyed = true; else state.win = null;
    needs('Claude-3');
    made[0].emit('click');
    assert.deepEqual([win.calls, answered, warned], [[], [], []], gone);
  }
});

test('a click while history shows brings the window forward and answers nothing', () => {
  const { needs, made, state, answered } = setup();
  needs('Claude-3');
  state.live = false;
  made[0].emit('click');
  assert.deepEqual([state.win.calls, answered], [['show', 'focus'], []]);
});

test('turned off, nothing is raised and no throttle is spent; still watched, so on again raises the next one', () => {
  const { notifier, needs, made, state, titles } = setup();
  needs('Claude-3');
  state.enabled = false;
  state.now += GLOBAL_THROTTLE_MS;
  needs('Codex-1');
  assert.deepEqual(titles(), ['Claude-3 needs you'], 'off: none for Codex-1');
  notifier.observe([updated('Claude-3', null)]);
  assert.equal(made[0].closed, true, 'one shown before still closes once its agent no longer waits');
  state.enabled = true;
  notifier.observe([updated('Codex-1', 'permission')]);
  assert.deepEqual(titles(), ['Claude-3 needs you'], 'Codex-1 already needed you: no late notification');
  needs('Ollama-1');
  assert.deepEqual(titles(), ['Claude-3 needs you', 'Ollama-1 needs you'], 'at once: the off time spent no throttle');
});

test('a second click on the same notification brings the window forward again but answers once', () => {
  const { needs, made, state, answered } = setup();
  needs('Claude-3');
  made[0].emit('click');
  made[0].emit('click');
  assert.deepEqual([state.win.calls, answered.length], [['show', 'focus', 'show', 'focus'], 1]);
});

test('a click whose window throws is logged, not thrown into Electron', (t) => {
  const { needs, made, state, answered, warned } = setup({ t });
  state.win.show = () => { throw new Error('Object has been destroyed'); };
  needs('Claude-3');
  assert.doesNotThrow(() => made[0].emit('click'));
  assert.deepEqual([answered, warned], [[], ['[notify] notification click failed: Object has been destroyed']]);
});

test(`at most ${NOTIFICATIONS_KEPT} shown notifications are kept; past that the oldest is closed`, () => {
  const { needs, made, state, notifier } = setup();
  for (let i = 0; i < NOTIFICATIONS_KEPT + 2; i++) {
    needs('Claude-' + i);
    state.now += SHIP_THROTTLE_MS;
  }
  assert.deepEqual([made.length, notifier.keptCount], [NOTIFICATIONS_KEPT + 2, NOTIFICATIONS_KEPT]);
  assert.deepEqual(made.map((n) => n.closed).slice(0, 3), [true, true, false]);
  assert.equal(made.at(-1).closed, false);
});

test('a notification that fails to show closes no older one to make room', () => {
  const { needs, made, state, notifier, fakes } = setup();
  for (let i = 0; i < NOTIFICATIONS_KEPT; i++) {
    needs('Claude-' + i);
    state.now += SHIP_THROTTLE_MS;
  }
  fakes.showThrows = true;
  needs('Codex-1');
  assert.deepEqual([made.length, notifier.keptCount, made[0].closed], [NOTIFICATIONS_KEPT + 1, NOTIFICATIONS_KEPT, false]);
});

test('an agent\'s notification closes once it no longer needs you, in live or in history', () => {
  for (const [after, live] of [[null, true], ['stalled', true], ['done', true], [null, false]]) {
    const { needs, made, state, notifier } = setup();
    needs('Claude-3');
    state.now += GLOBAL_THROTTLE_MS;
    needs('Codex-1');
    state.live = live;
    notifier.observe([updated('Claude-3', after)]);
    assert.deepEqual([made.map((n) => n.closed), notifier.keptCount], [[true, false], 1], `${after}, live ${live}`);
  }
});

test('an agent\'s notification closes when it departs', () => {
  const { needs, made, notifier } = setup();
  needs('Claude-3');
  notifier.observe([{ type: 'ship-departed', shipId: 'Claude-3', ts: 0 }]);
  assert.deepEqual([made[0].closed, notifier.keptCount], [true, 0]);
});

test('an agent\'s second notification shows with its first already closed', () => {
  const { needs, made, state, notifier } = setup();
  needs('Claude-3');
  state.now += SHIP_THROTTLE_MS;
  needs('Claude-3');
  assert.deepEqual([made.map((n) => [n.shown, n.closed]), notifier.keptCount], [[[true, true], [true, false]], 1]);
});

test('a late close event from an agent\'s earlier notification does not release its newer one', () => {
  const { needs, made, state, notifier } = setup();
  needs('Claude-3');
  made[0].close = function closeLater() { this.closed = true; }; // Electron says 'close' later
  state.now += SHIP_THROTTLE_MS;
  needs('Claude-3');
  made[0].emit('close');
  assert.deepEqual([made[0].closed, notifier.keptCount], [true, 1]);
});

test('a close() that throws does not keep the other agents\' notifications up', () => {
  const { needs, made, state, notifier } = setup();
  needs('Claude-3');
  state.now += GLOBAL_THROTTLE_MS;
  needs('Codex-1');
  made[0].close = () => { throw new Error('already gone'); };
  notifier.observe([updated('Claude-3', null), updated('Codex-1', null)]);
  assert.deepEqual([made[1].closed, notifier.keptCount], [true, 0]);
});

test('a notification is released when it closes, and clear() closes every one still shown', () => {
  const { needs, made, state, notifier } = setup();
  needs('Claude-1');
  state.now += SHIP_THROTTLE_MS;
  needs('Claude-2');
  made[0].emit('close');
  assert.equal(notifier.keptCount, 1);
  notifier.clear();
  assert.deepEqual([notifier.keptCount, made.map((n) => n.closed)], [0, [false, true]]);
});
