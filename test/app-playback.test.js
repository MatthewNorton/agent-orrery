'use strict';

// src/renderer/app/playback.js: the Timeline's NEW SYSTEM line, which shows a live project's
// arrival, and the hidden live region that says it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { appLayer, runApp } = require('./support/renderer-source');
const { fakeDocument, fakeTimers, spyText } = require('./support/fake-dom');

const IDS = ['history-bar', 'history-play', 'history-speed', 'history-scrubber', 'history-time', 'history-live',
  'history-markers', 'history-project-event', 'history-project-event-region'];

/** The Timeline in LIVE, over a range that holds project p, Orion; `ids` are the elements the page has. */
function timeline(ids = IDS) {
  const document = fakeDocument(ids);
  const app = appLayer(), S = app.state;
  Object.assign(S.playback, { mode: 'live', available: true, minTs: 0, maxTs: 1000 });
  S.store.projects.set('p', { id: 'p', name: 'Orion', firstSeen: 500 });
  runApp(['app/toast.js', 'app/playback.js'], app, { document, globals: fakeTimers(document) });
  app.wireHistoryBar();
  const region = document.getElementById('history-project-event-region');
  const said = region ? spyText(region) : [];
  return { app, S, document, said, line: document.getElementById('history-project-event') };
}

test('timeline: a new system that arrives behind a modal dialog shows at once, and is said once the dialog closes', () => {
  const { app, S, document, said, line } = timeline();
  const dialog = document.body.appendChild(document.createElement('dialog'));
  dialog.showModal(); // Settings
  S.liveProjectEvents.set('p', 1);
  app.renderHistory();
  assert.deepEqual([line.textContent, line.classList.contains('hidden'), said], ['NEW SYSTEM · Orion', false, []],
    'seen at once; the region, hidden behind the dialog, waits');
  dialog.close();
  document.runTasks();
  assert.deepEqual(said, ['NEW SYSTEM · Orion'], 'said as the dialog closes');
  S.historyMarkerKey = ''; // the markers are drawn again
  app.renderHistory();
  assert.deepEqual(said, ['NEW SYSTEM · Orion'], 'and once');
});

test('timeline: with no history range the line goes, and its region is emptied too', () => {
  const { app, S, said, line } = timeline();
  S.liveProjectEvents.set('p', 1);
  app.renderHistory();
  Object.assign(S.playback, { available: false, minTs: null, maxTs: null }); // the history index is gone
  app.renderHistory();
  assert.deepEqual([line.textContent, line.classList.contains('hidden'), said], ['', true, ['NEW SYSTEM · Orion', '']]);
});

test('timeline: a page without the hidden region still draws its markers and the line', () => {
  const { app, S, document, line } = timeline(IDS.filter((id) => id !== 'history-project-event-region'));
  S.liveProjectEvents.set('p', 1);
  app.renderHistory();
  assert.deepEqual([document.getElementById('history-markers').children.length, line.textContent], [1, 'NEW SYSTEM · Orion']);
});
