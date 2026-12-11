'use strict';

// src/renderer/app/store.js: what a build event changes for the open planet, and the desktop
// notification of an agent that comes to need you.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp, turns } = require('./support/renderer-source');
const { agent, needsYouPage } = require('./support/needs-you-page');

// The open planet is `key`; build(key) sends a build that main gave that key.
function setup(key) {
  const planet = { name: 'Docs', key, builds: 0 };
  const refreshed = [];
  const state = {
    store: { projects: new Map([['p', { id: 'p', path: null, totalBuilds: 0 }]]), ships: new Map(), feed: [], buildHistogram: null },
    current: { view: 'planet', projectId: 'p', planetName: planet.name },
  };
  const app = runApp(['app/store.js'], {
    state, const: {},
    activePlanetData: () => (state.current.view === 'planet' ? planet : null),
    refreshPlanetSystem: (projectId) => refreshed.push(projectId),
  }).app;
  const build = (eventKey, more = {}) => app.applyEvent({ type: 'build', project: 'p', bucket: 'as-written', key: eventKey, shipId: 's', isNew: false, ts: 1, ...more });
  return { state, planet, refreshed, build };
}

test('store: a build counts on the open planet when it carries the planet\'s key, and only then', () => {
  const { state, planet, build } = setup('docs');
  // Main gives one key to every casing it counts as the folder; the renderer reads nothing into it.
  build('docs', { bucket: 'Docs' });
  build('docs', { bucket: 'DOCS' });
  build('Docs', { bucket: 'Docs' });
  build('src');
  build('docs', { project: 'other' });
  assert.deepEqual([planet.builds, state.store.projects.get('p').totalBuilds], [2, 4]);
});

test('store: a build that no bucket holds counts on no open planet, not even the one its folder names', () => {
  const { state, planet, build } = setup('docs');
  build(null, { bucket: 'Docs' });
  assert.deepEqual([planet.builds, state.store.projects.get('p').totalBuilds], [0, 1]);
});

test('store: every build that starts a planet is passed on with its project, for a planet card to follow', () => {
  const { state, refreshed, build } = setup('src');
  build('src');
  build('docs', { isNew: true });
  build('lib', { isNew: true, project: 'other' });
  // No planet is open yet (one may be opening): the card's own code decides what the build means.
  state.current.view = 'system';
  build('web', { isNew: true });
  assert.deepEqual(refreshed, ['p', 'other', 'p']);
});

test('store: a build adds nothing to a count that is already the largest main keeps', () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  const { state, planet, build } = setup('docs');
  Object.assign(state.store.projects.get('p'), { totalBuilds: MAX });
  state.store.ships.set('s', { id: 's', builds: MAX });
  planet.builds = MAX;
  build('docs');
  assert.deepEqual([state.store.projects.get('p').totalBuilds, state.store.ships.get('s').builds, planet.builds], [MAX, MAX, MAX]);
  state.store.ships.set('s', { id: 's' });
  build('docs');
  assert.equal(state.store.ships.get('s').builds, 1, 'a ship with no count yet has its first');
});

// ---------- the desktop notification of an agent that needs you ----------

const notifyingPage = () => needsYouPage({ files: ['app/store.js'] });
/** `id` comes to need you: a ship-updated whose attention is newly set. */
const needs = (page, id) => page.app.applyEvent({ type: 'ship-updated', ship: agent(id, 'p') });
const calm = (page, id) => page.app.applyEvent({ type: 'ship-updated', ship: agent(id, 'p', null) });
/** The ship ids whose notifications are kept, oldest first, and whether each is the one raised last for it. */
const kept = (page) => [...page.state.notificationShown].map(([id, notification]) =>
  [id, notification === page.notifications.findLast((n) => n.title === id + ' needs you')]);

test('store: an agent that comes to need you raises a notification whose click is wired to that agent', () => {
  const answered = [];
  const page = notifyingPage();
  page.app.answerNeedsYouNotification = (shown) => answered.push(shown);
  needs(page, 'Claude-3');
  const [notification] = page.notifications;
  assert.deepEqual([notification.title, notification.body], ['Claude-3 needs you', 'Needs permission · p']);
  notification.fire('click');
  assert.deepEqual(answered, [{ id: 'Claude-3', name: 'Claude-3' }]);
  assert.deepEqual(kept(page), [['Claude-3', true]], 'kept referenced for its click');
});

test('store: a notification\'s click whose answer fails is logged, not left uncaught', async () => {
  const page = notifyingPage();
  page.app.answerNeedsYouNotification = async () => { throw new Error('no scene'); };
  needs(page, 'Claude-3');
  page.notifications[0].fire('click');
  await turns();
  assert.deepEqual(page.logged, ['click handler failed: Error: no scene']);
});

test('store: the latest 20 notifications are kept for their clicks; the oldest is released first', () => {
  const page = notifyingPage();
  for (let i = 0; i < 22; i++) needs(page, 'Claude-' + i);
  assert.deepEqual([page.notifications.length, page.state.notificationShown.size], [22, 20]);
  assert.deepEqual(kept(page).slice(0, 2), [['Claude-2', true], ['Claude-3', true]], 'Claude-0 and Claude-1 released');
  assert.deepEqual(kept(page).at(-1), ['Claude-21', true]);
});

test('store: an agent notified again keeps only its newest notification, now the latest kept', () => {
  const page = notifyingPage();
  for (let i = 0; i < 20; i++) needs(page, 'Claude-' + i);
  calm(page, 'Claude-0');
  needs(page, 'Claude-0');
  needs(page, 'Claude-20');
  assert.deepEqual([page.notifications.length, kept(page).slice(0, 1), kept(page).slice(-2)],
    [22, [['Claude-2', true]], [['Claude-0', true], ['Claude-20', true]]], 'Claude-1 went, not Claude-0');
});

for (const permission of ['denied', 'default']) {
  test(`store: with notification permission ${permission}, no notification is raised or kept`, () => {
    const page = notifyingPage();
    page.window.Notification.permission = permission;
    needs(page, 'Claude-3');
    assert.deepEqual([page.notifications.length, page.state.notificationShown.size, page.state.notificationByShip.size], [0, 0, 0]);
  });
}
