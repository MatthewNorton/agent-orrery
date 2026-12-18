'use strict';

// src/renderer/app/agent-focus.js: the cockpit's status line, which tells the followed agent's terminal
// request, and the hidden live region that says it; and the live regions in the chrome the cockpit makes
// inert, which wait until it exits; the Fleet row's glyph, which gets focus back on exit; and an entry
// left before its system came.

const test = require('node:test');
const assert = require('node:assert/strict');
const { fleetRowButton, readRenderer, runApp } = require('./support/renderer-source');
const { fakeDocument, fakeFrames, fakeTimers, spyText } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');
const { TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');

const IDS = ['agent-focus', 'agent-focus-frame', 'agent-focus-exit', 'agent-focus-folder', 'agent-focus-terminal',
  'agent-focus-name', 'agent-focus-context', 'agent-focus-provider', 'agent-focus-status', 'agent-focus-project',
  'agent-focus-action-status', 'agent-focus-action-region'];

/**
 * The cockpit following ship `s` of project `p`, with main holding each terminal request in `asked`.
 * The cockpit's root holds its region, and the page has the history bar, which the cockpit makes inert,
 * with a live region of its own; `runFrames` runs the animation frames asked for.
 */
function cockpit() {
  const document = fakeDocument(IDS), asked = [], { requestAnimationFrame, runFrames } = fakeFrames();
  const root = document.body.appendChild(document.getElementById('agent-focus'));
  root.appendChild(document.getElementById('agent-focus-action-region'));
  const bar = Object.assign(document.body.appendChild(document.createElement('section')), { id: 'history-bar' });
  const barRegion = bar.appendChild(document.createElement('span'));
  // The page has no agent rows, the only other thing an exit looks for.
  const query = document.querySelector;
  document.querySelector = (selector) => (selector.startsWith('.agent-row') ? null : query(selector));
  const C = {
    CHROME: { PROJECT: 1, FOCUS: 2, AGENTS: 4, NEEDS_YOU: 8 }, AGENT_FOCUS_VANTAGES: { forward: {} },
    AGENT_FOCUS_ENVIRONMENTS: { exterior: { camera: 'exterior', label: 'Exterior', asset: null } },
  };
  const state = {
    current: { view: 'system', projectId: 'p' }, activeView: { setShipFocus() {} },
    store: { projects: new Map([['p', { id: 'p', name: 'p', exists: true }]]), ships: new Map([['s', { id: 's', project: 'p', status: 'Building' }]]) },
    projectControl: { projectId: null }, terminalRequestSerial: 0, playback: { mode: 'live' }, replayTransitionPending: false,
    agentFocus: { shipId: 's' }, unheard: new Map(),
  };
  const app = {
    state, const: C, projectName: (id) => id, scheduleChrome() {}, clearNeedsYouNote() {}, fleetRowButton: fleetRowButton(document),
    renderChromeNow() { app.renderAgentFocus(); },
  };
  runApp(['app/toast.js', 'app/project/control.js', 'app/agent-focus.js'], app, {
    document, window: { AU: { openTerminal() { const held = deferred(); asked.push(held); return held.promise; } }, matchMedia: () => ({ matches: false }) },
    aur: { providerMeta: () => ({ key: 'claude', label: 'Claude' }), attentionMeta: () => null, shipTint: () => '#fff', modelLabel: () => '' },
    globals: { ...fakeTimers(document), requestAnimationFrame, CSS: { escape: String } },
  });
  app.wireAgentFocus();
  const status = document.getElementById('agent-focus-action-status');
  // Every write into the live region, the same text included.
  const said = spyText(document.getElementById('agent-focus-action-region'));
  return { app, asked, said, document, status, bar, barRegion, runFrames };
}

/** The cockpit page, out of the cockpit, with a second ship `t` and what entering needs; `barSaid` is every write into the history bar's region. */
function enterable() {
  const page = cockpit();
  const { app } = page, S = app.state;
  S.agentFocus.shipId = null;
  S.store.ships.set('t', { id: 't', project: 'p', status: 'Building' });
  Object.assign(S.activeView, { focusShip: () => true, clearShipFocus() {} });
  Object.assign(app, { endTravel() {}, renderAgents() {} });
  return { ...page, barSaid: spyText(page.barRegion) };
}

test('cockpit: a region the cockpit makes inert waits, and says only its latest write once, after focus is back on exit', async () => {
  const p = enterable();
  // The agent row the viewer entered from, which gets focus back.
  const row = p.bar.appendChild(p.document.createElement('button'));
  row.focus();
  const atFocus = [];
  row.addEventListener('focusin', () => atFocus.push([...p.barSaid]));
  await p.app.enterAgentFocus('s');
  p.runFrames();
  p.app.sayInRegion(p.barRegion, 'Task added');
  p.app.sayInRegion(p.barRegion, 'Task done');
  assert.deepEqual([p.bar.inert, p.barSaid], [true, []], 'hidden by inert, so held');
  p.document.fire('keydown', { key: 'Escape' });
  p.document.runTasks();
  assert.deepEqual([p.bar.inert, p.barSaid], [false, []], 'not before focus is back');
  p.runFrames();
  assert.deepEqual([atFocus, p.barSaid], [[[]], ['Task done']]);
  const dialog = p.document.body.appendChild(p.document.createElement('dialog'));
  dialog.showModal();
  dialog.close();
  p.document.runTasks();
  assert.deepEqual(p.barSaid, ['Task done'], 'once');
});

test('cockpit: what waited is said in a task after an exit that leaves focus where it is', async () => {
  const p = enterable();
  await p.app.enterAgentFocus('s');
  p.app.sayInRegion(p.barRegion, 'Task added');
  p.app.exitAgentFocus(false); // the followed ship left
  assert.deepEqual(p.barSaid, [], 'not in the exit\'s own turn');
  p.document.runTasks();
  assert.deepEqual(p.barSaid, ['Task added']);
});

test('cockpit: a write held by inert while a modal dialog stays open past the exit is said once, as that dialog closes', async () => {
  const p = enterable();
  await p.app.enterAgentFocus('s');
  p.app.sayInRegion(p.barRegion, 'Task added');
  const dialog = p.document.body.appendChild(p.document.createElement('dialog'));
  dialog.showModal();
  p.app.exitAgentFocus(false);
  p.document.runTasks();
  assert.deepEqual(p.barSaid, [], 'still behind the dialog');
  dialog.close();
  p.document.runTasks();
  assert.deepEqual(p.barSaid, ['Task added']);
  dialog.showModal();
  dialog.close();
  p.document.runTasks();
  assert.deepEqual(p.barSaid, ['Task added'], 'once');
});

test('cockpit: switching ships makes the chrome inert again before what waited would be said, so it keeps waiting', async () => {
  const p = enterable();
  await p.app.enterAgentFocus('s');
  p.app.sayInRegion(p.barRegion, 'Task added');
  await p.app.enterAgentFocus('t'); // exits 's' and enters 't' in one turn
  p.document.runTasks();
  assert.deepEqual([p.app.state.agentFocus.shipId, p.bar.inert, p.barSaid], ['t', true, []]);
  p.app.exitAgentFocus(false);
  p.document.runTasks();
  assert.deepEqual(p.barSaid, ['Task added']);
});

test('cockpit: while the cockpit holds the chrome\'s regions, its own region and one outside the chrome are written at once', async () => {
  const p = enterable();
  await p.app.enterAgentFocus('s');
  const outsideRegion = p.document.body.appendChild(p.document.createElement('p'));
  const outside = spyText(outsideRegion);
  p.app.sayInRegion(p.barRegion, 'Task added');
  p.app.sayInRegion(p.document.getElementById('agent-focus-action-region'), 'Opening terminal…');
  p.app.sayInRegion(outsideRegion, 'Saved');
  assert.deepEqual([p.barSaid, p.said, outside], [[], ['Opening terminal…'], ['Saved']]);
});

test('cockpit: a waiting region taken off the page before the exit says nothing that throws', async () => {
  const p = enterable();
  await p.app.enterAgentFocus('s');
  p.app.sayInRegion(p.barRegion, 'Task added');
  assert.deepEqual(p.barSaid, [], 'held');
  p.barRegion.remove();
  p.app.exitAgentFocus(true);
  assert.doesNotThrow(() => { p.runFrames(); p.document.runTasks(); });
});

test('cockpit: the live region is written only when the note changes, so redraws do not announce it again', async () => {
  const { app, asked, said, status } = cockpit();
  app.renderAgentFocus();
  app.renderAgentFocus(); // a ship event
  assert.deepEqual(said, []);
  const request = app.requestProjectTerminal('p', 's');
  asked[0].resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await request;
  app.renderAgentFocus();
  app.renderAgentFocus();
  assert.deepEqual([said, status.textContent], [['Opening terminal…', NOT_FOUND], NOT_FOUND],
    'the request and its failure, once each');
});

test('cockpit: a failure that comes back behind a modal dialog shows in the status line at once, and is said once the dialog closes', async () => {
  const { app, asked, said, document, status } = cockpit();
  const dialog = document.body.appendChild(document.createElement('dialog'));
  const request = app.requestProjectTerminal('p', 's');
  dialog.showModal(); // Settings, opened over the cockpit
  asked[0].resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await request;
  app.renderAgentFocus(); // a ship event while it is open
  assert.deepEqual([status.textContent, status.dataset.state, said], [NOT_FOUND, 'failure', ['Opening terminal…']],
    'seen at once, text and look; the region, hidden behind the dialog, waits');
  dialog.close();
  document.runTasks();
  assert.deepEqual(said, ['Opening terminal…', NOT_FOUND], 'said as the dialog closes, with no ship event');
  app.renderAgentFocus();
  assert.equal(said.length, 2, 'and once');
});

test('cockpit: Escape with a modal dialog over the cockpit is left to the dialog, and the cockpit stays', () => {
  const { app, document } = cockpit();
  const exits = [];
  app.exitAgentFocus = (restore) => exits.push(restore);
  const dialog = document.body.appendChild(document.createElement('dialog'));
  dialog.showModal(); // Settings, opened over the cockpit
  const sent = document.fire('keydown', { key: 'Escape' });
  assert.deepEqual([sent.prevented, exits], [0, []], 'not taken from the dialog, whose cancel closes it');
  dialog.close();
  const next = document.fire('keydown', { key: 'Escape' });
  assert.deepEqual([next.prevented, exits], [1, [true]], 'with the dialog closed, Escape leaves the cockpit');
});

test('cockpit: a request out for another agent shows in the status line and is not said, where it would sound like a refusal', async () => {
  const { app, asked, said, status } = cockpit();
  app.renderAgentFocus();
  const request = app.requestProjectTerminal('p', 'another'); // Shift N, say
  app.renderAgentFocus();
  assert.deepEqual([status.textContent, said], ['A terminal request is already in progress.', []]);
  asked[0].resolve({ ok: true });
  await request;
  app.renderAgentFocus();
  assert.deepEqual([status.textContent, said], ['', []], 'the viewer hears nothing of it from the cockpit');
});

test('cockpit: the status line and its hidden live region are two elements, told apart by id', () => {
  const html = readRenderer('index.html');
  assert.ok(html.includes('<p id="agent-focus-action-status" aria-hidden="true"></p>'), 'the status line, styled by its id');
  assert.ok(html.includes('<p class="sr-status" id="agent-focus-action-region" role="status" aria-live="polite" aria-atomic="true"></p>'),
    'the region, hidden by .sr-status');
});

test('cockpit: leaving gives focus back to the Fleet row\'s glyph, the button that entered, when the row was drawn again', async () => {
  const p = enterable();
  const fleetRow = () => {
    const row = Object.assign(p.document.createElement('div'), { className: 'agent-row' });
    row.append(Object.assign(p.document.createElement('button'), { className: 'agent-glyph' }),
      Object.assign(p.document.createElement('button'), { className: 'agent-body' }));
    return p.document.body.appendChild(row);
  };
  const old = fleetRow();
  old.children[0].focus();
  await p.app.enterAgentFocus('s');
  old.remove(); // the Fleet drawn again
  const fresh = fleetRow();
  const query = p.document.querySelector;
  p.document.querySelector = (selector) => (selector === '.agent-row[data-ship-id="s"]' ? fresh : query(selector));
  p.app.exitAgentFocus(true);
  p.runFrames();
  assert.equal(p.document.activeElement.className, 'agent-glyph');
  assert.ok(p.document.activeElement === fresh.children[0], 'the glyph of the row on the page');
});

test('a newer glyph click keeps its cockpit when an earlier Fleet row finishes loading', async () => {
  const { app, document } = enterable();
  const S = app.state, answer = deferred();
  Object.assign(S, { streamEpoch: 1, routeRequestGeneration: 0 });
  S.store.projects.set('q', { id: 'q', name: 'Other project' });
  S.store.ships.set('other', { id: 'other', project: 'q' });
  runApp(['app/replay.js', 'app/route.js'], app, { document, window: { AU: { getSystem: () => answer.promise } } });
  app.expectShipLog = () => {};
  app.goSystem = id => app.openSystem(id);
  app.setView = () => assert.fail('the older request replaced the cockpit');
  const opening = app.openFleetSystem('other');
  await app.enterAgentFocus('s');
  answer.resolve({ project: { id: 'q' }, planets: [] });
  await opening;
  assert.equal(S.agentFocus.shipId, 's');
  assert.equal(S.current.projectId, 'p');
});

test('cockpit: a ship view left while its system was on its way does not open when the system comes', async () => {
  const p = enterable();
  const S = p.app.state, answer = deferred(), focused = [];
  S.current = { view: 'universe', projectId: null };
  S.activeView.focusShip = (id) => { focused.push(id); return true; };
  p.app.openSystem = async () => { await answer.promise; S.current = { view: 'system', projectId: 'p' }; };
  const entering = p.app.enterAgentFocus('s');
  assert.equal(S.agentFocus.pendingShipId, 's');
  p.app.exitAgentFocus(false); // a Fleet row's body, opening its system
  answer.resolve();
  await entering;
  assert.deepEqual([S.agentFocus.shipId, S.agentFocus.pendingShipId, focused, p.bar.inert], [null, null, [], false]);
});

test('cockpit: glyph, body, glyph on one ship follows it once the second entry\'s system comes, whichever answer lands first', async () => {
  const p = enterable();
  const S = p.app.state, answers = [], focused = [];
  S.current = { view: 'universe', projectId: null };
  S.routeRequestGeneration = 0;
  S.activeView.focusShip = (id) => { focused.push(id); return true; };
  // As app/route.js's: each call is a new route, and an answer for a route since dropped shows nothing.
  p.app.openSystem = async () => {
    const request = ++S.routeRequestGeneration, answer = deferred();
    answers.push(answer);
    await answer.promise;
    if (request === S.routeRequestGeneration) S.current = { view: 'system', projectId: 'p' };
  };
  const first = p.app.enterAgentFocus('s');
  p.app.exitAgentFocus(false); // the body leaves the entry and drops its route (openFleetSystem)
  S.routeRequestGeneration += 1;
  const second = p.app.enterAgentFocus('s');
  answers[0].resolve();
  await first;
  assert.equal(S.agentFocus.pendingShipId, 's', 'the first answer does not end the second entry');
  answers[1].resolve();
  await second;
  assert.deepEqual([S.agentFocus.shipId, S.agentFocus.pendingShipId, focused], ['s', null, ['s']]);
});
