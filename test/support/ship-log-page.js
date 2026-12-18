'use strict';

// A page with the SHIP'S LOG (app/panels/log/: panel.js, route.js, did.js, timeline.js), the real state
// (app/state.js), event reducer (app/store.js) and chrome queue (app/chrome-queue.js), and a system
// view stand-in that records what the panel asks of it: for test/app-panels-log*.test.js.

const { appLayer, logsOf, runApp } = require('./renderer-source');
const { fakeDocument, withClass } = require('./fake-dom');

const IDS = ['log-panel', 'log-list', 'log-project', 'log-count', 'log-tools', 'compact-log-button'];
/** The panel's files, in the order index.html loads them. */
const LOG_FILES = ['app/panels/log/panel.js', 'app/panels/log/route.js', 'app/panels/log/did.js', 'app/panels/log/timeline.js'];

/**
 * The log's parts in a page whose element by id is `$`: `inLog(name)` the elements of a class in its
 * list, `chip(label)` a filter chip.
 */
const logParts = ($) => ({
  inLog: (name) => withClass($('log-list'), name),
  chip: (label) => withClass($('log-tools'), 'chip').find((b) => b.textContent === label),
});

/** A row as main words it (src/main/trail/words.js). */
const row = (over = {}) => ({
  ts: 1000, time: '14:02', kind: 'edit', words: 'Edited 2 files in', object: 'docs', planet: 'docs', key: 'docs',
  files: ['docs/a.md', 'docs/b.md'], more: 0, ...over,
});
/** A route stop as main words it. */
const stop = (planet) => ({ key: planet.toLowerCase(), planet });
/** What a session did, as main words it: nothing to say unless the test says. */
const did = (over = {}) => ({ planets: [], morePlanets: 0, lines: [], ...over });
/** A planet line of it. */
const didPlanet = (over = {}) => ({
  key: 'docs', planet: 'docs', words: '2 edits to 2 files', files: ['docs/b.md', 'docs/a.md'], more: 0, ...over,
});
/** A session as main words it. */
const session = (over = {}) => ({
  id: 'a1', ship: 'Orion-1', provider: 'claude', kind: 'main', parent: null, model: 'opus', from: 0, to: 2000,
  span: 'Dec 16 · 14:02–14:40', ending: 'done', endingText: 'Finished', stats: '2 edits · 1 planet · 0 drones',
  leftOff: null, rows: [row()], rowTotal: 1, route: { stops: [], earlier: 0, cut: false }, did: did(), ...over,
});
const trailEvent = (s, rev, over = {}) => ({ type: 'trail', project: 'p', rev, total: 2, id: s ? s.id : 'a1', session: s, ...over });

// With `layout`, the real folds and layout (app/modules.js, app/panels/layout.js) say whether the
// panel is open; without, `panel.state` does. The view records the planets lit (`marked`) and the
// routes it was asked to draw and take away (`routes`: ['show', stops, color, first] or ['clear']);
// it draws `view.drawn(stops)` of a route's stops, all of them unless the test says.
function loadPanel({ layout = false } = {}) {
  const document = fakeDocument(IDS);
  const app = appLayer();
  const marked = [], routes = [];
  app.state.store.projects.set('p', { id: 'p', name: 'orion-api' });
  app.state.current = { view: 'system', projectId: 'p', planetName: null };
  const view = {
    drawn: (stops) => stops.length,
    onDrawn: null,
    markPlanet: (...args) => { marked.push(args); return true; },
    // What it is told when a planet drawn later changes how many stops are drawn: `view.onDrawn`.
    showRoute: (stops, color, first, onDrawn) => { routes.push(['show', stops, color, first]); view.onDrawn = onDrawn; return view.drawn(stops); },
    clearRoute: () => { routes.push(['clear']); },
  };
  app.state.activeView = view;
  const counts = [], toasts = [], exports = [];
  const panel = { state: 'open' };
  Object.assign(app, {
    projectName: (id) => (app.state.store.projects.get(id) || { name: id }).name,
    setRailCount: (...args) => counts.push(args),
    showToast: (text) => toasts.push(text),
    syncExpanded() {},
    ...(layout
      ? { syncPanelsMenu() {}, foldedByExpanded: () => false, titleWithKey() {}, keyChips: () => '', dismissToast() {} }
      : { panelState: (key) => (key === 'log' ? panel.state : 'open') }),
  });
  // The bridge's export: each call's arguments, answered by `bridge.answer`.
  const bridge = { answer: async () => ({ ok: true, name: 'log.md' }) };
  const window = { AU: { trailExport: (...args) => { exports.push(args); return bridge.answer(...args); } } };
  if (layout) window.AUR_PANEL_LAYOUT = require('../../src/renderer/panel-layout.js');
  const files = [...(layout ? ['app/modules.js', 'app/panels/layout.js'] : []), 'app/chrome-queue.js', 'app/store.js', ...LOG_FILES];
  const AUR = runApp(files, app, { document, window });
  const logs = logsOf({ AUR });
  app.wireShipLog();
  const $ = (id) => document.getElementById(id);
  const { inLog, chip } = logParts($);
  const rows = () => inLog('log-row');
  // A LIVE batch as boot.js takes it: the reducer, then the chrome it dirties, drawn now.
  const live = (ev) => { app.applyEvent(ev); app.renderChromeNow(app.chromeMaskFor(ev)); };
  const exportButton = () => withClass($('log-tools'), 'log-export')[0];
  const sections = () => inLog('log-session');
  // Opens every closed Timeline, as a viewer does before picking one of its rows.
  const openTimelines = () => inLog('log-timeline')
    .filter((button) => button.getAttribute('aria-expanded') === 'false').forEach((button) => button.fire('click'));
  return {
    AUR, app, document, $, rows, chip, marked, routes, view, counts, live, S: app.state, toasts, exports, bridge, logs,
    exportButton, panel, sections, openTimelines,
  };
}

module.exports = { loadPanel, logParts, LOG_FILES, row, session, stop, trailEvent, did, didPlanet };
