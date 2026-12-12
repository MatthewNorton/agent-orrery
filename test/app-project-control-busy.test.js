'use strict';

// src/renderer/app/project/control.js and forget.js on a page, drawn through the real chrome queue
// (app/chrome-queue.js): the project card's busy actions, Open Terminal and Forget.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp, settled } = require('./support/renderer-source');
const { fakeDocument, fakeTimers, withClass } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');

// The system view of project p with its card drawn. Main holds each terminal and forget it is asked
// for in `asked` until the test answers it; frames run when the test runs them. Given `ids`, the page
// holds those elements, and what the card puts on it, and no others.
function page(ids) {
  const document = fakeDocument(ids), frames = [], asked = [], logged = [];
  document.body.appendChild(document.getElementById('project-card'));
  const ask = (kind) => (id) => { const held = deferred(); asked.push({ kind, id, held }); return held.promise; };
  const project = (id) => ({ id, name: id, exists: true, totalBuilds: 0, lastActivity: 0 });
  const state = {
    current: { view: 'system', projectId: 'p' }, store: { projects: new Map([['p', project('p')], ['q', project('q')]]), ships: new Map() },
    projectControl: { projectId: null }, terminalRequestSerial: 0, projectForget: { projectId: null, pending: false, note: '' },
    playback: { mode: 'live' }, replayTransitionPending: false, replayBusy: false, unheard: new Map(),
  };
  const app = {
    state, const: { CHROME: { PROJECT: 1, FOCUS: 2 } }, shipsInProject: () => [], playbackReferenceTs: () => 0,
    moduleHead: (card) => card.appendChild(document.createElement('h2')), renderAgentFocus() {}, adoptLiveRestart() {},
  };
  runApp(['app/toast.js', 'app/chrome-queue.js', 'app/project/control.js', 'app/project/forget.js'], app, {
    document, window: { AU: { openTerminal: ask('terminal'), projectForget: ask('forget') } },
    aur: { ProjectVcsStatus: { renderDetails() {} }, log: (...args) => logged.push(args.join(' ')) },
    globals: { requestAnimationFrame: (fn) => frames.push(fn), ...fakeTimers(document) },
  });
  app.renderProjectCard();
  const button = (cls) => withClass(document.getElementById('project-card'), cls)[0];
  const shown = (cls) => [button(cls).textContent, button(cls).disabled];
  const runFrames = () => { while (frames.length) frames.shift()(); };
  return { app, state, asked, logged, button, shown, runFrames, document };
}

test('the card says its status in one live region on the card, which outlasts the card being drawn afresh', async () => {
  const { app, state, asked, document } = page(['project-card']);
  const card = document.getElementById('project-card');
  const region = document.getElementById('project-card-status');
  const request = app.requestProjectTerminal('p');
  app.renderProjectCard();
  asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await request;
  app.renderProjectCard();
  assert.equal(document.getElementById('project-card-status'), region, 'the same region');
  assert.deepEqual([region.parentNode === card, region.getAttribute('role'), region.getAttribute('aria-live'), region.getAttribute('aria-atomic')],
    [true, 'status', 'polite', 'true']);
  assert.match(region.textContent, /could not be found/);
  const shown = withClass(document.getElementById('project-card'), 'project-control-status')[0];
  assert.equal(shown.getAttribute('role'), null, 'the card\'s own line is not a second region saying it');
  state.store.projects.get('p').exists = false;
  app.renderProjectCard();
  assert.equal(region.textContent, '', 'a card with no actions says nothing');
});

test('a terminal request whose cockpit render throws as it goes up leaves the card\'s button free once its frame has run', async () => {
  const { app, asked, shown, runFrames } = page();
  let focusRenders = 0;
  app.renderAgentFocus = () => { if (focusRenders++ === 0) throw new Error('focus render failed'); };
  await assert.rejects(app.requestProjectTerminal('p'), /focus render failed/);
  assert.deepEqual(shown('project-terminal'), ['Opening…', true], 'drawn as the request went up');
  runFrames();
  assert.deepEqual([shown('project-terminal'), asked], [['Open Terminal', false], []], 'and main was not asked');
});

test('a forget whose card render throws as it goes up leaves the card\'s Forget free once its frame has run', async () => {
  const { app, asked, shown, runFrames } = page();
  const draw = app.renderProjectCard;
  let cardRenders = 0;
  app.renderProjectCard = () => { draw(); if (cardRenders++ === 0) throw new Error('card render failed'); };
  await assert.rejects(app.forgetFromCard('p'), /card render failed/);
  assert.deepEqual(shown('pc-forget'), ['Forget…', true], 'drawn as the forget went up');
  runFrames();
  assert.deepEqual([shown('pc-forget'), asked], [['Forget…', false], []], 'and main was not asked');
});

test('a request still out when the card moves to another project keeps the control, and its answer stays off that card', async () => {
  const { app, state, asked, shown, button } = page();
  const first = app.requestProjectTerminal('p');
  state.current.projectId = 'q';
  app.renderProjectCard();
  // Main takes one request at a time and answers a second BUSY, so q's button waits, saying why.
  assert.deepEqual(shown('project-terminal'), ['Open Terminal', true]);
  assert.equal(button('project-control-status').textContent, 'A terminal request is already in progress.');
  assert.equal(await app.requestProjectTerminal('q'), null, 'q asks nothing while p is out');
  assert.equal(asked.length, 1);
  asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.deepEqual(await first, { ok: false, code: 'TERMINAL_NOT_FOUND' }, 'p\'s request was not dropped');
  app.renderProjectCard();
  assert.deepEqual(shown('project-terminal'), ['Open Terminal', false], 'q\'s button is free once p is answered');
  assert.equal(app.projectControlPresentation('q').note, '', 'and p\'s failure is not q\'s');
});

// A card button's click whose render throws as its action goes up (`raise`) or once main answers.
const THROWN_CLICKS = [
  { button: 'project-terminal', render: 'renderAgentFocus', at: 'raise' },
  { button: 'project-terminal', render: 'renderAgentFocus', at: 'answer' },
  { button: 'pc-forget', render: 'renderProjectCard', at: 'raise' },
  { button: 'pc-forget', render: 'renderProjectCard', at: 'answer' },
];

for (const { button: cls, render, at } of THROWN_CLICKS) {
  test(`a click on the card's ${cls} whose render throws at its ${at} is logged, not left unhandled`, async () => {
    const { app, asked, logged, button } = page();
    const draw = app[render], throwAt = at === 'raise' ? 0 : 1;
    let renders = 0;
    app[render] = () => { draw(); if (renders++ === throwAt) throw new Error('render failed'); };
    const unhandled = await settled(() => {
      button(cls).fire('click');
      if (at === 'answer') asked[0].held.resolve({ ok: true, canceled: true });
    });
    assert.deepEqual([unhandled, logged], [[], ['click handler failed: Error: render failed']]);
  });
}

test('a click on the cockpit\'s Open Terminal whose render throws as it goes up is logged, not left unhandled', async () => {
  const logged = [];
  const document = fakeDocument(['agent-focus', 'agent-focus-frame', 'agent-focus-exit', 'agent-focus-folder', 'agent-focus-terminal']);
  const C = {
    CHROME: { PROJECT: 1, FOCUS: 2, AGENTS: 4 }, AGENT_FOCUS_VANTAGES: { forward: {} },
    AGENT_FOCUS_ENVIRONMENTS: { exterior: { camera: 'exterior', label: 'Exterior', asset: null } },
  };
  const state = {
    current: { view: 'system', projectId: 'p' }, store: { ships: new Map([['s', { id: 's', project: 'p' }]]) },
    projectControl: { projectId: null }, terminalRequestSerial: 0, playback: { mode: 'live' }, replayTransitionPending: false,
    agentFocus: { shipId: 's' },
  };
  const app = { state, const: C, renderChromeNow() { throw new Error('render failed'); }, scheduleChrome() {} };
  runApp(['app/project/control.js', 'app/agent-focus.js'], app, {
    document, window: { AU: { openTerminal: () => new Promise(() => {}) }, matchMedia: () => ({ matches: false }) },
    aur: { log: (...args) => logged.push(args.join(' ')) },
  });
  app.wireAgentFocus();
  const unhandled = await settled(() => document.getElementById('agent-focus-terminal').fire('click'));
  assert.deepEqual([unhandled, logged], [[], ['click handler failed: Error: render failed']]);
});
