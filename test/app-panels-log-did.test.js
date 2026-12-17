'use strict';

// src/renderer/app/panels/log/did.js: what a session did, at the top of its section in the SHIP'S
// LOG, and the Timeline that holds its rows, with the real panel (app/panels/log/panel.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { readRenderer } = require('./support/renderer-source');
const { textOf, withClass } = require('./support/fake-dom');
const { loadPanel, row, session, trailEvent, did, didPlanet } = require('./support/ship-log-page');

const full = did({
  planets: [
    didPlanet({ key: 'src', planet: 'src', words: 'Formed it with 9 edits to 8 files', files: ['src/a.js', 'src/b.js'], more: 6, edits: 9, formed: true }),
    didPlanet(),
    didPlanet({ key: null, planet: null, words: '2 edits off the map', files: [], edits: 2 }),
  ],
  morePlanets: 3, tools: 'Read or searched files ×40, ran commands ×12', waits: 'Waited on you twice, 5 min in all', drones: 'Drones: 2 sent, 2 came back',
});
const planetLines = ($) => withClass($('log-list'), 'log-did-planet');
const toggles = ($) => withClass($('log-list'), 'log-timeline');
const bodies = ($) => withClass($('log-list'), 'log-rows');
const open = ($) => toggles($).map((button, i) => [button.getAttribute('aria-expanded'), bodies($)[i].hidden]);

test('did: a session leads with its planets, their files and its other lines, under its facts and above its Timeline', () => {
  const { app, $ } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ title: 'Add a CSV export', did: full, rowTotal: 3 })] } } });
  const [section] = withClass($('log-list'), 'log-session');
  const box = withClass(section, 'log-did')[0];
  const order = section.children.map((child) => child.className);
  assert.deepEqual(order.slice(order.indexOf('log-asked')), ['log-asked', 'log-meta', 'log-meta', 'log-did', 'log-timeline', 'log-rows']);
  assert.deepEqual(box.children.map((child) => [child.className, textOf(child)]), [
    ['log-did-planet', 'srcFormed it with 9 edits to 8 files'],
    ['log-did-files', 'src/a.jssrc/b.js+ 6 more'],
    ['log-did-planet', 'docs2 edits to 2 files'],
    ['log-did-files', 'docs/b.mddocs/a.md'],
    ['log-did-planet', '2 edits off the map'],
    ['log-did-line', '+ 3 more planets'],
    ['log-did-line', 'Read or searched files ×40, ran commands ×12'],
    ['log-did-line', 'Waited on you twice, 5 min in all'],
    ['log-did-line', 'Drones: 2 sent, 2 came back'],
  ]);
  // Planet lines are buttons named for their planet; a file shows its whole path on hover.
  assert.deepEqual(planetLines($).map((b) => [b.tagName, b.type, b.getAttribute('aria-pressed'), b.getAttribute('aria-label')]), [
    ['BUTTON', 'button', 'false', 'Planet src: Formed it with 9 edits to 8 files'],
    ['BUTTON', 'button', 'false', 'Planet docs: 2 edits to 2 files'],
    ['BUTTON', 'button', 'false', '2 edits off the map'],
  ]);
  assert.deepEqual(withClass(box, 'log-did-file').map((file) => [file.textContent, file.title]), [
    ['src/a.js', 'src/a.js'], ['src/b.js', 'src/b.js'], ['docs/b.md', 'docs/b.md'], ['docs/a.md', 'docs/a.md'],
  ]);
  // The rows are in the Timeline, closed, which counts every row the session has.
  assert.deepEqual([textOf(toggles($)[0]), open($), withClass(bodies($)[0], 'log-row').length], ['Timeline 3', [['false', true]], 1]);
});

test('did: a session with no edits says so plainly, and lines with nothing to say are left out', () => {
  const { app, $ } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ noEdits: 'Made no edits', drones: 'Drones: 1 sent' }) })] } } });
  assert.deepEqual(withClass($('log-list'), 'log-did')[0].children.map(textOf), ['Made no edits', 'Drones: 1 sent']);
  assert.equal(planetLines($).length, 0);
});

test('did: picking a planet line marks it and lights its planet, as a row does; again, or a row, lets it go', () => {
  const { app, $, rows, marked } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: full })] } } });
  planetLines($)[0].fire('click');
  assert.deepEqual([planetLines($).map((b) => b.getAttribute('aria-pressed')), planetLines($)[0].classList.contains('is-picked')], [['true', 'false', 'false'], true]);
  assert.equal(withClass($('log-list'), 'log-files').length, 0, 'its files show already: no list is added');
  planetLines($)[0].fire('click');
  planetLines($)[1].fire('click');
  rows()[0].fire('click');
  assert.deepEqual([planetLines($)[1].getAttribute('aria-pressed'), rows()[0].getAttribute('aria-pressed')], ['false', 'true']);
  planetLines($)[2].fire('click'); // edits no planet holds light none
  assert.deepEqual(marked, [['src', 'src'], [null, 'src'], ['docs', 'docs'], ['docs', 'docs'], [null, null]]);
});

test('did: a picked planet line stays picked through its session\'s redraw, and is let go when its planet or its session goes', () => {
  const { app, $, live, chip, marked, S } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [session({ did: full }), session({ id: 'b2', ship: 'Vega-2', to: 1000 })] } } });
  planetLines($)[1].fire('click');
  live(trailEvent(session({ ship: 'Orion-1b', did: full, to: 2500 }), 2));
  assert.deepEqual([S.shipLog.picked !== null, planetLines($)[1].getAttribute('aria-pressed')], [true, 'true']);
  // A filter that leaves its session out lets it go.
  chip('Waits').fire('click');
  assert.deepEqual([S.shipLog.picked, marked.at(-1)], [null, [null]]);
  chip('All').fire('click');
  planetLines($)[1].fire('click');
  live(trailEvent(session({ did: did({ planets: [full.planets[0]] }), to: 2600 }), 3));
  assert.deepEqual([S.shipLog.picked, marked.at(-1)], [null, [null]], 'its planet gone from what the session did');
});

test('did: the Timeline opens and closes its rows, and stays as the viewer left it through a redraw, with focus kept', () => {
  const { app, $, document, live } = loadPanel();
  const two = [session({ did: full, to: 3000 }), session({ id: 'b2', ship: 'Vega-2', to: 1000 })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: two } } });
  assert.deepEqual(open($), [['false', true], ['false', true]], 'closed by default');
  toggles($)[0].focus();
  toggles($)[0].fire('click');
  assert.deepEqual(open($), [['true', false], ['false', true]]);
  live(trailEvent(session({ ship: 'Orion-1b', did: full, to: 3100 }), 2));
  assert.deepEqual([open($), document.activeElement.dataset.key], [[['true', false], ['false', true]], 'a1|timeline']);
  toggles($)[0].fire('click');
  live(trailEvent(session({ ship: 'Orion-1c', did: full, to: 3200 }), 3));
  assert.deepEqual(open($), [['false', true], ['false', true]], 'closed again, it stays closed');
  // A planet line with focus keeps it too.
  planetLines($)[1].focus();
  const key = planetLines($)[1].dataset.key;
  live(trailEvent(session({ ship: 'Orion-1d', did: full, to: 3300 }), 4));
  assert.equal(document.activeElement.dataset.key, key);
  // Another system shown starts with every Timeline closed.
  toggles($)[1].fire('click');
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 9, total: 2, sessions: two } } });
  assert.deepEqual(open($), [['false', true], ['false', true]]);
});

test('did: a filter other than All opens every Timeline it shows, counting the rows it lets through; All closes them again', () => {
  const { app, $, chip } = loadPanel();
  const waited = row({ ts: 900, time: '14:00', kind: 'wait', words: 'Waited on you: permission,', object: '4 min', planet: null, key: null, files: [] });
  const sessions = [session({ rows: [row(), waited], rowTotal: 40 }), session({ id: 'b2', ship: 'Vega-2', to: 1000, rows: [waited] })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions } } });
  toggles($)[1].fire('click');
  chip('Edits').fire('click');
  assert.deepEqual([open($), toggles($).map(textOf)], [[['true', false]], ['Timeline 1']], 'only the session with an edit row, open');
  toggles($)[0].fire('click');
  assert.deepEqual(open($), [['false', true]], 'the viewer can still close one');
  chip('All').fire('click');
  assert.deepEqual([open($), toggles($).map(textOf)], [[['false', true], ['false', true]], ['Timeline 40', 'Timeline 1']]);
});

test('did: what main sends is shown as text, never as markup', () => {
  const { app, $ } = loadPanel();
  const hostile = '<img src=x onerror=alert(1)>';
  const planets = [didPlanet({ planet: hostile, words: hostile, files: [hostile] })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ planets, tools: hostile }) })] } } });
  const box = withClass($('log-list'), 'log-did')[0];
  assert.deepEqual([withClass(box, 'log-planet')[0].textContent, withClass(box, 'log-did-file')[0].textContent, withClass(box, 'log-did-line')[0].textContent],
    [hostile, hostile, hostile]);
  assert.doesNotMatch(readRenderer('app/panels/log/did.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});
