'use strict';

// src/renderer/app/ideas-list.js: the IDEAS panel's status line, a live region.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./support/renderer-source');
const { fakeDocument } = require('./support/fake-dom');

// Any two status lines: a start that went up, then its failure.
const STARTED = 'Started';
const FAILED = 'Failed';

test('ideas: a start\'s answer that comes back behind a modal dialog is said in the status line once the dialog closes', () => {
  const document = fakeDocument();
  const els = Object.fromEntries(['panel', 'count', 'form', 'input', 'create', 'status'].map((name) => [name, document.createElement('div')]));
  // The list stays empty; only the status line is looked at.
  els.list = { contains: () => false, querySelectorAll: () => [], appendChild() {}, firstChild: null, scrollTop: 0 };
  document.body.append(els.panel, els.status);
  const state = {
    ideaPanel: { items: [], busy: false, status: STARTED, error: false, els, renderKey: null, visibleLimit: 10, focusAfterRender: null },
    playback: { mode: 'live' }, replayTransitionPending: false, store: { projects: new Map() }, unheard: new Map(),
  };
  const app = { state, const: {}, setRailCount() {}, projectSubtitles: () => new Map(), ideaMutationsDisabled: () => false, byProjectName: () => 0 };
  runApp(['app/toast.js', 'app/ideas-list.js'], app, { document, window: {} });
  const said = [];
  let text = '';
  Object.defineProperty(els.status, 'textContent', { get: () => text, set: (next) => { said.push(next); text = next; } });
  app.renderIdeas();
  app.renderIdeas(); // a redraw
  const dialog = document.body.appendChild(document.createElement('dialog'));
  dialog.showModal();
  state.ideaPanel.status = FAILED;
  app.renderIdeas();
  assert.deepEqual(said, [STARTED], 'once, and not behind the dialog');
  dialog.close();
  app.renderIdeas();
  assert.deepEqual(said, [STARTED, FAILED], 'said as it closes, once');
});
