'use strict';

// src/renderer/app/store.js: what a build event changes for the open planet, and a click on the desktop
// notification main raised, which main sends as an attention-answer event.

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

// ---------- a click on the desktop notification main raised ----------

const answerPage = () => needsYouPage({ files: ['app/store.js'] });
const answer = (id) => ({ type: 'attention-answer', seq: 1, shipId: id, name: id });

test('store: an attention-answer is answered for its agent once the batch it came in has been applied', async () => {
  const page = answerPage();
  const answered = [];
  page.app.answerNeedsYouNotification = async (shown) => {
    answered.push([shown.id, shown.name, page.state.store.ships.has(shown.id)]);
  };
  page.app.applyEvent(answer('Claude-3'));
  page.app.applyEvent({ type: 'ship-spawned', ship: agent('Claude-3', 'p') });
  assert.deepEqual(answered, [], 'not inside the batch');
  await turns();
  assert.deepEqual(answered, [['Claude-3', 'Claude-3', true]], 'with the rest of its batch applied');
});

test('store: an attention-answer whose answer fails is logged, not left uncaught', async () => {
  const page = answerPage();
  page.app.answerNeedsYouNotification = async () => { throw new Error('no scene'); };
  page.app.applyEvent(answer('Claude-3'));
  await turns();
  assert.deepEqual(page.logged, ['attention-answer handler failed: Error: no scene']);
});

test('store: a ship-updated that comes to need you raises no notification in the page any more', () => {
  const page = answerPage();
  let made = 0;
  page.window.Notification = class { constructor() { made++; } };
  page.app.applyEvent({ type: 'ship-updated', ship: agent('Claude-3', 'p') });
  assert.deepEqual([made, page.state.store.ships.get('Claude-3').attention], [0, 'permission']);
});
