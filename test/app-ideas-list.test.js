'use strict';

// src/renderer/app/ideas-list.js: the IDEAS panel's status line and the hidden live region that says it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./support/renderer-source');
const { fakeDocument, fakeTimers, spyText } = require('./support/fake-dom');

// Any two status lines: a start that went up, then its failure.
const STARTED = 'Started';
const FAILED = 'Failed';

test('ideas: a start\'s answer that comes back behind a modal dialog shows in the status line at once, and is said once the dialog closes', () => {
  const document = fakeDocument();
  const els = Object.fromEntries(['panel', 'count', 'form', 'input', 'create', 'status', 'region'].map((name) => [name, document.createElement('div')]));
  // The list stays empty; only the status line and its region are looked at.
  els.list = { contains: () => false, querySelectorAll: () => [], appendChild() {}, firstChild: null, scrollTop: 0 };
  els.panel.append(els.status, els.region);
  document.body.append(els.panel);
  const state = {
    ideaPanel: { items: [], busy: false, status: STARTED, error: false, els, renderKey: null, visibleLimit: 10, focusAfterRender: null },
    playback: { mode: 'live' }, replayTransitionPending: false, store: { projects: new Map() }, unheard: new Map(),
  };
  const app = { state, const: {}, setRailCount() {}, projectSubtitles: () => new Map(), ideaMutationsDisabled: () => false, byProjectName: () => 0 };
  runApp(['app/toast.js', 'app/ideas-list.js'], app, { document, window: {}, globals: fakeTimers(document) });
  // Every write into the live region, the same text included.
  const said = spyText(els.region);
  app.renderIdeas();
  app.renderIdeas(); // a redraw
  const dialog = document.body.appendChild(document.createElement('dialog'));
  dialog.showModal();
  Object.assign(state.ideaPanel, { status: FAILED, error: true });
  app.renderIdeas();
  const seen = () => [els.status.textContent, els.status.classList.contains('error')];
  assert.deepEqual([seen(), said], [[FAILED, true], [STARTED]], 'seen at once, text and look; said once, and not behind the dialog');
  dialog.close();
  document.runTasks();
  assert.deepEqual(said, [STARTED, FAILED], 'said as it closes');
  app.renderIdeas();
  assert.equal(said.length, 2, 'and once');
});
