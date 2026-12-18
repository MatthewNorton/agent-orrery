'use strict';

// src/renderer/app/panels/log/route.js: a SHIP'S LOG session's route on the system map, turned on
// and off from its section's header, one at a time, following its session's newer wordings.

const test = require('node:test');
const assert = require('node:assert/strict');
const { textOf, withClass } = require('./support/fake-dom');
const { loadPanel, session, stop, trailEvent } = require('./support/ship-log-page');

const routed = (over = {}) => session({ route: { stops: [stop('src'), stop('docs')], earlier: 0, cut: false }, ...over });
const buttons = ($) => withClass($('log-list'), 'log-route');
const labels = ($) => buttons($).map((b) => b.getAttribute('aria-label'));
const notes = ($) => withClass($('log-list'), 'log-route-note').map((n) => (n.hidden ? null : textOf(n)));

test('route: a session with a stop has a real button that says which way it goes; one with none has none', () => {
  const { app, $ } = loadPanel();
  const none = session({ id: 'b2', ship: 'Vega-2', to: 1000 });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [routed(), none] } } });
  const [button] = buttons($);
  assert.equal(buttons($).length, 1);
  assert.deepEqual([button.tagName, button.type, button.title, button.getAttribute('aria-pressed')],
    ['BUTTON', 'button', 'Show the route of Orion-1 on the map', null], 'the label carries the state: no aria-pressed');
  assert.deepEqual(labels($), ['Show the route of Orion-1 on the map']);
  assert.equal(button.parentNode.className, 'log-head');
  assert.deepEqual(notes($), [null], 'the line under the header shows only with the route');
});

test('route: the button draws the route in its provider\'s tint and takes it away again', () => {
  const { AUR, app, $, routes } = loadPanel();
  const s = routed();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [s] } } });
  buttons($)[0].fire('click');
  assert.deepEqual(routes, [['show', s.route.stops, AUR.providerMeta('claude').color, 1]]);
  assert.deepEqual([labels($), buttons($)[0].title, buttons($)[0].classList.contains('is-on')], [['Hide the route'], 'Hide the route', true]);
  assert.deepEqual(notes($), ['Route on the map: 2 stops']);
  buttons($)[0].fire('click');
  assert.deepEqual(routes.at(-1), ['clear']);
  assert.deepEqual([labels($), notes($), app.state.shipLog.route], [['Show the route of Orion-1 on the map'], [null], null]);
});

test('route: one route at a time; turning one on turns the other off', () => {
  const { AUR, app, $, routes } = loadPanel();
  const codex = routed({ id: 'b2', ship: 'Vega-2', provider: 'codex', to: 1000 });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [routed(), codex] } } });
  buttons($)[0].fire('click');
  buttons($)[1].fire('click');
  // The view draws the new one in place of the other: it is not asked to clear first.
  assert.deepEqual(routes.map(([kind, , color]) => (kind === 'show' ? color : kind)),
    [AUR.providerMeta('claude').color, AUR.providerMeta('codex').color]);
  assert.deepEqual(labels($), ['Show the route of Orion-1 on the map', 'Hide the route']);
  assert.deepEqual(notes($), [null, 'Route on the map: 2 stops']);
  assert.equal(app.state.shipLog.route.session.id, 'b2');
});

test('route: leaving the system view turns it off; the system opened again shows none', () => {
  const { app, $, routes } = loadPanel();
  const system = { trail: { rev: 1, total: 1, sessions: [routed()] } };
  app.showShipLog({ projectId: 'p', system });
  buttons($)[0].fire('click');
  app.showShipLog(null);
  assert.equal(app.state.shipLog.route, null);
  app.showShipLog({ projectId: 'p', system });
  assert.deepEqual([labels($), notes($)], [['Show the route of Orion-1 on the map'], [null]]);
  assert.deepEqual(routes.map(([kind]) => kind), ['show'], 'the new view is asked nothing: it draws no route');
});

test('route: it survives a redraw of the log, and follows its session\'s newer wording', () => {
  const { app, $, chip, live, routes, panel } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [routed(), session({ id: 'b2', ship: 'Vega-2', to: 1000 })] } } });
  buttons($)[0].fire('click');
  chip('Waits').fire('click');
  chip('All').fire('click');
  live(trailEvent(session({ id: 'b2', ship: 'Vega-2b', to: 1500 }), 2));
  assert.deepEqual([routes.length, labels($), notes($)], [1, ['Hide the route'], ['Route on the map: 2 stops']], 'drawn once, still on');
  // Its session worded again with a new stop: the route is drawn again, with it.
  const grown = routed({ to: 3000, route: { stops: [stop('src'), stop('docs'), stop('test')], earlier: 0, cut: false } });
  live(trailEvent(grown, 3));
  assert.deepEqual(routes.slice(1).map(([kind, stops]) => (kind === 'show' ? stops.map((s) => s.planet) : kind)),
    [['src', 'docs', 'test']]);
  assert.deepEqual(notes($), ['Route on the map: 3 stops']);
  // Folded, the panel still follows it.
  panel.state = 'folded';
  live(trailEvent(routed({ to: 3500, route: { stops: [stop('lib')], earlier: 0, cut: false } }), 4));
  assert.deepEqual(routes.at(-1)[1].map((s) => s.planet), ['lib']);
  // Its session let go: the route goes with it.
  live(trailEvent(null, 5, { id: 'a1', total: 1 }));
  assert.deepEqual([routes.at(-1), app.state.shipLog.route], [['clear'], null]);
});

test('route: earlier stops left out number the first from after them; stops off the map are said', () => {
  const { app, $, routes, view } = loadPanel();
  view.drawn = (stops) => stops.length - 1;
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed({ route: { stops: [stop('src'), stop('docs')], earlier: 12, cut: false } })] } } });
  buttons($)[0].fire('click');
  assert.equal(routes[0][3], 13);
  assert.deepEqual(notes($), ['Route on the map: 2 stops, 1 on planets not drawn; 12 earlier stops not shown']);
});

test('route: a route with no stop the map draws says so in plain words, and its line follows a planet drawn later', () => {
  const { app, $, view } = loadPanel();
  view.drawn = () => 0;
  const three = { stops: [stop('.claude'), stop('.github'), stop('.vscode')], earlier: 4, cut: true };
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [routed({ route: three }), routed({ id: 'b2', ship: 'Vega-2', to: 1000, route: { stops: [stop('.claude')], earlier: 0, cut: false } })] } } });
  buttons($)[0].fire('click');
  assert.deepEqual(notes($), ['Nothing to draw: this session\'s 3 stops are on folders the map does not show.', null]);
  view.onDrawn(1);
  assert.deepEqual(notes($), ['Route on the map: 3 stops, 2 on planets not drawn; 4 earlier stops not shown; the log did not keep all of it', null]);
  buttons($)[1].fire('click');
  assert.deepEqual(notes($), [null, 'Nothing to draw: this session\'s stop is on a folder the map does not show.']);
});

test('route: a planet drawn after the route is shown is said on its line; a word from the view about another route is not', () => {
  const { app, $, view } = loadPanel();
  view.drawn = (stops) => stops.length - 1; // docs has no planet yet
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed()] } } });
  buttons($)[0].fire('click');
  assert.deepEqual(notes($), ['Route on the map: 2 stops, 1 on planets not drawn']);
  const told = view.onDrawn;
  told(2); // the view drew docs, live or in playback, and planned the route again
  assert.deepEqual([notes($), app.state.shipLog.route.drawn], [['Route on the map: 2 stops'], 2]);
  buttons($)[0].fire('click');
  told(1); // the route is gone: what the view says of it changes nothing
  assert.deepEqual([notes($), app.state.shipLog.route], [[null], null]);
});

test('route: its session worded again with the same stops repaints its line and leaves the route drawn', () => {
  const { app, $, live, routes, view } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed()] } } });
  buttons($)[0].fire('click');
  view.drawn = (stops) => stops.length - 1; // what the line says comes from the route as drawn, not from asking again
  // A live session's newer wording: a new session and new stops, to the same planets.
  const later = routed({ to: 2500, route: { stops: [stop('src'), stop('docs')], earlier: 0, cut: false } });
  live(trailEvent(later, 2));
  assert.deepEqual([routes.length, notes($)], [1, ['Route on the map: 2 stops']]);
  assert.equal(app.state.shipLog.route.session.to, 2500, 'it follows the newer wording');
  // The same stops with more of them left out before them: numbered on from another stop, drawn again.
  live(trailEvent(routed({ to: 2600, route: { stops: later.route.stops, earlier: 3, cut: false } }), 3));
  assert.deepEqual(routes.slice(1).map(([kind, , , first]) => (kind === 'show' ? first : kind)), [4]);
  // The same again, now cut by the log: its line says so, and the map, which draws nothing from that, is left as it is.
  live(trailEvent(routed({ to: 2700, route: { stops: later.route.stops, earlier: 3, cut: true } }), 4));
  assert.deepEqual([routes.slice(1).map(([kind, , , first]) => (kind === 'show' ? first : kind)), notes($)],
    [[4], ['Route on the map: 2 stops, 1 on planets not drawn; 3 earlier stops not shown; the log did not keep all of it']]);
});

test('route: a route the log cut says so on its line; one it did not cut says nothing of where it began', () => {
  for (const [cut, note] of [[true, 'Route on the map: 2 stops; the log did not keep all of it'], [false, 'Route on the map: 2 stops']]) {
    const { app, $, routes } = loadPanel();
    app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed({ route: { stops: [stop('src'), stop('docs')], earlier: 0, cut } })] } } });
    buttons($)[0].fire('click');
    assert.deepEqual([routes[0].length, routes[0][3]], [4, 1], 'the view is asked with stops, tint and first only');
    assert.deepEqual(notes($), [note], String(cut));
  }
});

test('route: the log read again from main keeps the route for the same stops, draws it again for new ones, and takes it away with the log', async () => {
  const { AUR, app, $, routes } = loadPanel();
  const system = (sessions) => ({ planets: [], trail: { rev: 9, total: sessions.length, sessions } });
  app.showShipLog({ projectId: 'p', system: system([routed()]) });
  buttons($)[0].fire('click');
  // The same session, a new wording with the same stops.
  AUR.fetchSystem = async () => system([routed({ to: 2500 })]);
  await app.reloadShipLog();
  assert.deepEqual([routes.length, labels($), notes($), app.state.shipLog.route.session.to], [1, ['Hide the route'], ['Route on the map: 2 stops'], 2500]);
  // New stops: drawn again.
  AUR.fetchSystem = async () => system([routed({ to: 2600, route: { stops: [stop('src'), stop('docs'), stop('lib')], earlier: 0, cut: false } })]);
  await app.reloadShipLog();
  assert.deepEqual([routes.slice(1).map(([kind, stops]) => (kind === 'show' ? stops.map((s) => s.planet) : kind)), notes($)],
    [[['src', 'docs', 'lib']], ['Route on the map: 3 stops']]);
  // No log in the answer: the route goes.
  AUR.fetchSystem = async () => ({ planets: [] });
  await app.reloadShipLog();
  assert.deepEqual([routes.at(-1), app.state.shipLog.route, buttons($).length], [['clear'], null, 0]);
});

test('route: a button that had focus keeps it as its session is drawn again', () => {
  const { app, $, document, live } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed()] } } });
  buttons($)[0].focus();
  live(trailEvent(routed({ ship: 'Orion-1b', to: 2500 }), 2));
  assert.equal(document.activeElement, buttons($)[0]);
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Show the route of Orion-1b on the map');
});

test('route: the ship\'s name is set as a label\'s text, never as markup', () => {
  const { app, $ } = loadPanel();
  const hostile = '<img src=x onerror=alert(1)>';
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [routed({ ship: hostile })] } } });
  assert.equal(labels($)[0], `Show the route of ${hostile} on the map`);
  assert.doesNotMatch(buttons($)[0].innerHTML, /img|onerror/);
});

test('route: the only markup the route button\'s file writes is its constant glyph', () => {
  const source = require('./support/renderer-source').readRenderer('app/panels/log/route.js');
  assert.deepEqual(source.match(/\.innerHTML\s*=\s*[^;]+;/g), ['.innerHTML = ICON;']);
  assert.match(source, /const ICON = (?:'[^']*'(?:\s*\+\s*)?)+;/, 'string literals only');
  assert.doesNotMatch(source, /outerHTML|insertAdjacentHTML|document\.write/);
});
