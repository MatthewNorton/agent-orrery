'use strict';

// src/renderer/app/agent-focus.js: the cockpit's status line, which tells the followed agent's terminal
// request, and the hidden live region that says it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readRenderer, rendererSource, runApp } = require('./support/renderer-source');
const { mayReach, selectorsOf } = require('./support/selector-reach');
const { fakeDocument, fakeTimers, spyText } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');
const { TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');

const IDS = ['agent-focus', 'agent-focus-frame', 'agent-focus-exit', 'agent-focus-folder', 'agent-focus-terminal',
  'agent-focus-name', 'agent-focus-context', 'agent-focus-provider', 'agent-focus-status', 'agent-focus-project',
  'agent-focus-action-status', 'agent-focus-action-region'];

/** The cockpit following ship `s` of project `p`, with main holding each terminal request in `asked`. */
function cockpit() {
  const document = fakeDocument(IDS), asked = [];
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
    state, const: C, projectName: (id) => id, scheduleChrome() {}, clearNeedsYouNote() {},
    renderChromeNow() { app.renderAgentFocus(); },
  };
  runApp(['app/toast.js', 'app/project/control.js', 'app/agent-focus.js'], app, {
    document, window: { AU: { openTerminal() { const held = deferred(); asked.push(held); return held.promise; } }, matchMedia: () => ({ matches: false }) },
    aur: { providerMeta: () => ({ key: 'claude', label: 'Claude' }), attentionMeta: () => null, shipTint: () => '#fff', modelLabel: () => '' },
    globals: fakeTimers(document),
  });
  app.wireAgentFocus();
  const status = document.getElementById('agent-focus-action-status');
  // Every write into the live region, the same text included.
  const said = spyText(document.getElementById('agent-focus-action-region'));
  return { app, asked, said, document, status };
}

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

// The cockpit's hidden live region as index.html writes it; the app changes nothing of it but its text.
const REGION_HTML = '<p class="sr-status" id="agent-focus-action-region" role="status" aria-live="polite" aria-atomic="true"></p>';
const REGION = {
  tag: 'p', id: 'agent-focus-action-region', classes: ['sr-status'],
  attrs: ['class', 'id', 'role', 'aria-live', 'aria-atomic'],
};

// The selectors in `css` that may reach the region, of the rules that name the cockpit or a status
// region by its own class or attributes; one with an escape, or with a test of the class or id
// attribute, could name either, so it is kept too.
const REGION_NAMES = ['agent-focus', ...REGION.classes, ...REGION.attrs.filter((name) => name !== 'class' && name !== 'id')];
const reachingRegion = (css) => selectorsOf(css)
  .filter((selector) => /\\|\[\s*(?:(?:\*|[\w-]*)\|)?(class|id)\b/i.test(selector) || REGION_NAMES.some((name) => selector.toLowerCase().includes(name)))
  .filter((selector) => mayReach(selector, REGION));

test('cockpit: no stylesheet rule for the cockpit reaches its hidden live region', () => {
  const css = rendererSource('styles', (file) => file.endsWith('.css'));
  assert.ok(selectorsOf(css).includes('.agent-focus-actions button'), 'the cockpit rules are read');
  assert.deepEqual(rendererSource('app').split('\n').filter((line) => /actionRegion|agent-focus-action-region/.test(line)).map((line) => line.trim()),
    ["actionRegion: document.getElementById('agent-focus-action-region'),", "A.sayInRegion(els.actionRegion, presentation.elsewhere ? '' : presentation.note);"],
    'where the app names the region, it writes only its text');
  const html = readRenderer('index.html');
  assert.ok(html.includes(REGION_HTML), 'the region is as REGION says');
  // The one rule for a <p> elsewhere in the cockpit: its header, which closes before the region.
  const open = html.indexOf('<header class="agent-focus-ident">');
  const ident = html.slice(open + 1).split('</header>')[0];
  assert.ok(open >= 0 && !ident.includes('<header') && !ident.includes(REGION.id), 'the header does not hold the region');
  const expected = ['.agent-focus-ident p', '.sr-status'];
  assert.deepEqual(reachingRegion(css), expected);
  // Rules that would reach it, each caught when added to the stylesheets.
  for (const selector of [
    '.agent-focus-actions p', '.agent-focus:not(.hidden) .agent-focus-actions p', '.agent-focus-actions p:not(:first-child)',
    '.agent-focus-actions #agent-focus-exit ~ p', 'p[role=status]', 'p[ROLE=status]', 'p[r\\6f le=status]', '.sr\\-status',
    '[class*="status"]', 'p[ID$="-region"]', '[*|class*="status"]', 'p[|id$="-region"]',
  ]) assert.deepEqual(reachingRegion(`${css}\n${selector} { position: static }`), [...expected, selector]);
});
