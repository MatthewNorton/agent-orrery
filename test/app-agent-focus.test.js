'use strict';

// src/renderer/app/agent-focus.js: the cockpit's status line, which tells the followed agent's terminal
// request, and the hidden live region that says it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rendererSource, runApp } = require('./support/renderer-source');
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

// The cockpit's hidden live region and what holds it, as index.html places it: each element's tag,
// id, classes and attributes, with the classes the app puts on body and html; `data-*` the app sets take any value.
const REGION_AND_HOLDERS = [
  { tag: 'p', id: 'agent-focus-action-region', classes: ['sr-status'], attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } },
  { tag: 'div', classes: ['agent-focus-actions'], attrs: {} },
  { tag: 'section', id: 'agent-focus', classes: ['agent-focus'], attrs: { role: 'dialog', 'aria-modal': 'true' }, anyAttrs: ['data-camera', 'data-environment', 'data-provider', 'data-vantage'] },
  { tag: 'body', classes: ['agent-focus-active'], attrs: {}, anyAttrs: ['data-view'] }, { tag: 'html', classes: ['keys-off'], attrs: {} },
];

/** Whether one compound selector (`p:not(.sr-status)[data-state='failure']`, say) can match `node`; other pseudo-classes can. */
function compoundMatches(compound, node) {
  const type = /^(\*|[a-z][\w-]*)/.exec(compound);
  if (type && type[1] !== '*' && type[1] !== node.tag) return false;
  for (const [part] of compound.slice(type ? type[0].length : 0).matchAll(/:not\([^)]*\)|:[\w-]+(\([^)]*\))?|[#.][\w-]+|\[[^\]]+\]/g)) {
    if (part.startsWith(':not(')) { if (compoundMatches(part.slice(5, -1), node)) return false; } else if (part[0] === '#') {
      if (part.slice(1) !== node.id) return false;
    } else if (part[0] === '.') { if (!node.classes.includes(part.slice(1))) return false; } else if (part[0] === '[') {
      const [, name, value] = /^\[([\w-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/.exec(part);
      if (!(node.anyAttrs || []).includes(name) && (!(name in node.attrs) || (value !== undefined && node.attrs[name] !== value))) return false;
    }
  }
  return true;
}

/** Whether `selector` can match the first of `path`, the rest being its ancestors, nearest first. */
function selectorMatches(selector, path) {
  const parts = selector.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/).reverse();
  if (!compoundMatches(parts[0], path[0])) return false;
  let at = 1;
  for (let i = 1; i < parts.length; i++) {
    if (parts[i] === '>') { i++; if (!path[at] || !compoundMatches(parts[i], path[at])) return false; at++; continue; }
    while (path[at] && !compoundMatches(parts[i], path[at])) at++;
    if (!path[at++]) return false;
  }
  return true;
}

test('cockpit: no stylesheet rule for the cockpit reaches its hidden live region', () => {
  const css = rendererSource('styles', (file) => file.endsWith('.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}@;]+)\{/g)].flatMap(([, prelude]) => prelude.split(','))
    .map((selector) => selector.trim()).filter((selector) => selector.includes('agent-focus'));
  assert.ok(selectors.includes('.agent-focus-actions button'), 'the cockpit rules are read');
  assert.deepEqual(selectors.filter((selector) => selectorMatches(selector, REGION_AND_HOLDERS)), []);
});
