'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { appLayer, runRenderer, settled, withoutBoot } = require('./support/renderer-source');
const { fakeDocument, textOf, withClass } = require('./support/fake-dom');

const KEY = 'agent-universe.last-visit.v1';
const START = Date.UTC(2026, 9, 1);
const ship = { id: 's', name: 'Claude-3', project: 'p', attention: null };
const project = { id: 'p', name: 'Orion', path: 'C:\\sample\\Orion', lastActivity: START - 100 };
const edit = (seq, file = 'src\\test.js', more = {}) => ({
  type: 'build', seq, ts: START + 6000, file, project: 'p', shipId: 's', ...more,
});

function setup({ saved = null, projects = [project], ships = [ship] } = {}) {
  let now = START;
  const document = fakeDocument([]);
  const window = document.defaultView;
  const id = (name) => document.getElementById('away-' + name);
  for (const key of ['dialog', 'open', 'time', 'summary', 'close', 'dismiss', 'projects', 'needs', 'note', 'replay', 'live']) {
    const node = document.createElement(key === 'dialog' ? 'dialog' : 'button');
    node.id = key === 'live' ? 'history-live' : 'away-' + key;
    document.body.appendChild(node);
  }
  id('open').hidden = true;
  const storage = new Map([[KEY, JSON.stringify(saved)]]);
  const localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const globals = { window, document, localStorage, Date: class extends Date { static now() { return now; } } };
  runRenderer('util.js', globals);
  window.AUR.living = require('../src/renderer/settlement/layout');
  const app = window.AUR.app = appLayer();
  const state = app.state;
  for (const file of ['store', 'replay', 'playback', 'away/activity', 'away/panel']) {
    runRenderer('app/' + file + '.js', globals);
  }
  runRenderer('app/boot.js', globals, withoutBoot);
  const actions = [];
  Object.assign(app, {
    activePlanetData: () => null, chromeMaskFor: () => 0, scheduleChrome() {},
    shipsSorted: () => [...state.store.ships.values()],
    jumpToProject: (id) => actions.push(['project', id]), showShipOnMap: (id) => actions.push(['ship', id]),
  });
  state.streamEpoch = 1;
  state.playback.indexing = false;
  app.seedStore({ projects, ships });
  app.wireAway();
  const send = (events, mode = 'live') => app.handleSequencedEvents(events, { streamEpoch: 1, mode });
  const advance = (ms) => { now += ms; };
  return { app, document, window, send, advance, storage, state, actions, id };
}

test('one quiet timeline entry per real absence, independent of duplicate blur and visibility events', () => {
  const { window, document, id, advance, send, actions, storage } = setup();
  window.blur();
  document.hidden = true;
  advance(35_000);
  document.fire('visibilitychange');
  assert.equal(storage.get(KEY), String(START));
  send([edit(1), edit(1), edit(2, 'SRC/test.js'), edit(3, 'other/test.js')]);
  advance(30_000);
  window.focus();
  assert.equal(id('open').hidden, true);
  document.hidden = false;
  document.fire('visibilitychange');
  assert.equal(id('dialog').open, false);
  assert.equal(id('open').hidden, false);
  id('open').fire('click');
  assert.equal(id('summary').textContent, '1 project · 1 agent · 3 edits · 2 files · 0 turns finished');
  assert.match(textOf(id('projects')), /Claude-3/);
  assert.doesNotMatch(textOf(id('projects')), /test\.js|sample/);
  assert.deepEqual([...storage], [[KEY, 'null']]);
  id('projects').firstChild.fire('click');
  assert.deepEqual(actions, [['project', 'p']]);
  assert.equal(id('dialog').open, false);
  id('open').fire('click');
  id('dismiss').fire('click');
  assert.equal(id('open').hidden, true);
  assert.equal(id('dialog').open, false);
});

test('only a new ready signal counts, live requests update independently and locate the correct ship', () => {
  const { window, advance, send, id, app, actions } = setup();
  window.blur();
  advance(61_000);
  const done = { ...ship, attention: 'done', attentionSince: START + 5000 };
  const request = { ...ship, id: 'q', name: 'Codex-2', attention: 'question' };
  send([
    { type: 'ship-updated', ship: done, seq: 1 },
    { type: 'ship-updated', ship: done, seq: 2 },
    { type: 'ship-updated', ship: { ...done, id: 'other', turnOutcome: 'aborted' }, seq: 3 },
    { type: 'ship-spawned', ship: request, seq: 4 },
  ]);
  window.focus();
  id('open').fire('click');
  assert.match(textOf(id('summary')), /1 turn finished$/);
  assert.match(textOf(id('needs')), /Codex-2/);
  const button = withClass(id('needs'), 'away-item')[0];
  app.away.sync([request]);
  assert.equal(withClass(id('needs'), 'away-item')[0] === button, true, 'stable focus');
  button.fire('click');
  assert.deepEqual(actions, [['ship', 'q']]);
  id('open').fire('click');
  app.away.sync([]);
  assert.equal(id('needs').hidden, true);
  assert.equal(id('replay').hidden, true);
});

test('brief absences, pre-absence and future records, replay batches and store replacements stay out', () => {
  const { window, advance, send, id, app, state } = setup();
  window.blur();
  advance(12_000);
  send([edit(1)]);
  window.focus();
  assert.equal(id('open').hidden, true);
  window.blur();
  advance(61_000);
  send([edit(2), edit(3, 'a', { ts: Infinity }), edit(4, 'b', { ts: START + 99_000 })]);
  send([edit(5, 'b', { ts: START + 13_000 })], 'replay');
  state.playback.mode = 'replay';
  send([edit(6, 'a', { ts: START + 14_000 })], 'replay');
  state.playback.mode = 'live';
  window.focus();
  assert.equal(id('open').hidden, true);
  window.blur();
  advance(61_000);
  send([edit(7, 'a', { ts: START + 82_000 })]);
  app.seedStore({ projects: [project], ships: [ship] });
  window.focus();
  assert.equal(id('open').hidden, true);
});

test('reopening uses only activity after the saved timestamp and never invents closed-interval counts', () => {
  const previous = START - 90_000;
  const { id } = setup({ saved: previous, projects: [
    { ...project, name: project.path, totalBuilds: 900 }, { id: 'old', name: 'Before', lastActivity: previous },
  ] });
  id('open').fire('click');
  assert.equal(textOf(id('summary')), '1 project');
  assert.match(textOf(id('note')), /counts are unknown/);
  assert.doesNotMatch(textOf(id('projects')), /Before|900|sample/);
  assert.equal(id('replay').hidden, true);
  for (const saved of [null, '1', -1, START - 59000, START + 1000]) {
    assert.equal(setup({ saved }).id('open').hidden, true);
  }
});

test('the recap hides path-derived IDs and updates live request names safely', () => {
  const slug = '-Users-sample-private';
  const hidden = { ...project, path: null, id: slug, name: slug };
  const request = { ...ship, project: slug, attention: 'question', name: 'Claude\u2028\u202e-2' };
  const { app, state, id } = setup({ saved: START - 90_000, projects: [hidden], ships: [request] });
  id('open').fire('click');
  assert.doesNotMatch(textOf(id('dialog')) + textOf(id('projects')) + textOf(id('needs')), /private|[\u2028\u202e]/);
  assert.match(textOf(id('projects')), /Unnamed project/);
  assert.match(textOf(id('needs')), /Claude-2/);
  state.store.projects.set(slug, { ...project, id: slug, name: 'Restored' });
  app.away.sync([request]);
  assert.match(textOf(id('needs')), /Restored/);
});

test('memory is bounded even in a burst, files are scoped to projects and dropped upon return', () => {
  const { app, advance } = setup({ projects: [project, { ...project, id: 'q', path: '/sample' }] });
  const away = app.beginAway(START);
  advance(61_000);
  away.observe(edit(1, 'index.js'));
  away.observe(edit(2, 'index.js', { project: 'q' }));
  away.observe(edit(3, 'INDEX.js', { project: 'q' }));
  assert.equal(away.finish(START + 61000).files, 3);
  for (let i = 0; i < 5000; i++) away.observe(edit(i + 4, 'very-private-' + i, { shipId: 'agent-' + i }));
  const summary = away.finish(START + 61000);
  assert.deepEqual([summary.edits, summary.files, summary.agents, summary.limited], [5003, 4096, 256, true]);
  assert.doesNotMatch(JSON.stringify(summary), /very-private|index\.js/);
});

test('summary totals include only retained projects and flag excess activity', () => {
  const projects = Array.from({ length: 65 }, (_, i) => ({ ...project, id: 'p' + i }));
  const { app, advance } = setup({ projects });
  const away = app.beginAway(START);
  advance(61_000);
  for (const [i, p] of projects.entries()) {
    away.observe(edit(i + 1, 'same.js', { project: p.id }));
    away.observe({ type: 'ship-updated', ship: { ...ship, project: p.id, attention: 'done', attentionSince: START + 1000 } });
  }
  const result = away.finish(START + 61000);
  assert.deepEqual([result.rows.length, result.edits, result.files, result.done, result.limited], [64, 64, 64, 64, true]);
});

test('replay ignores a busy index and never plays a failed or superseded seek', async () => {
  for (const superseded of [true, false]) {
    const { window, advance, state, app, send, id, actions } = setup();
    window.blur();
    advance(61_000);
    send([edit(1)]);
    window.focus();
    Object.assign(state.playback, { available: true, minTs: START, maxTs: START + 7000, indexing: true });
    id('open').fire('click');
    assert.equal(id('replay').disabled, true);
    state.playback.indexing = false;
    app.away.setBusy(false);
    app.issueReplay = async (command) => {
      actions.push(command.action);
      state.replayRequest++;
      await Promise.resolve();
      if (superseded) {
        state.replayRequest++;
        state.playback.mode = 'replay';
      }
    };
    assert.deepEqual(await settled(() => id('replay').fire('click')), []);
    assert.deepEqual(actions, ['seek']);
  }
});

test('replay refreshes a stale index on demand and plays only a successful, current seek', async () => {
  for (const covered of [true, false]) {
    const { window, advance, state, app, send, id, actions } = setup();
    window.blur();
    advance(61_000);
    send([edit(1)]);
    window.focus();
    id('open').fire('click');
    app.issueReplay = async (command) => {
      actions.push(command);
      state.replayRequest++;
      if (command.action === 'index' && covered) {
        Object.assign(state.playback, { available: true, minTs: START, maxTs: START + 7000 });
      }
      if (command.action === 'seek') state.playback.mode = 'replay';
    };
    assert.deepEqual(await settled(() => id('replay').fire('click')), []);
    assert.deepEqual(actions, covered
      ? [{ action: 'index' }, { action: 'seek', ts: START + 5000 }, { action: 'play' }]
      : [{ action: 'index' }]);
    if (!covered) assert.match(textOf(id('note')), /does not cover/);
  }
});
