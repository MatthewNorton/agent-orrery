'use strict';

// src/renderer/app/panels/log/timeline.js: a session's Timeline in the SHIP'S LOG, the disclosure
// that holds its rows, with the real panel (app/panels/log/panel.js), which says whether it is open.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readRenderer } = require('./support/renderer-source');
const { textOf, withClass } = require('./support/fake-dom');
const { loadPanel, row, session, trailEvent, did, didPlanet } = require('./support/ship-log-page');

const full = did({ planets: [didPlanet({ key: 'src', planet: 'src', words: '9 edits to 8 files', files: ['src/a.js'], more: 7 }), didPlanet()] });
const planetLines = ($) => withClass($('log-list'), 'log-did-planet');
const toggles = ($) => withClass($('log-list'), 'log-timeline');
const bodies = ($) => withClass($('log-list'), 'log-rows');
const open = ($) => toggles($).map((button, i) => [button.getAttribute('aria-expanded'), bodies($)[i].hidden]);

test('timeline: the Timeline opens and closes its rows, and stays as the viewer left it through a redraw, with focus kept', () => {
  const { app, $, document, live } = loadPanel();
  const two = [session({ did: full, to: 3000 }), session({ id: 'b2', ship: 'Vega-2', to: 1000 })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: two } } });
  assert.deepEqual(open($), [['false', true], ['false', true]], 'closed by default');
  toggles($)[0].focus();
  toggles($)[0].fire('click');
  assert.deepEqual(open($), [['true', false], ['false', true]]);
  live(trailEvent(session({ ship: 'Orion-1b', did: full, to: 3100 }), 2));
  assert.deepEqual([open($), document.activeElement.dataset.key], [[['true', false], ['false', true]], JSON.stringify(['a1', 'timeline'])]);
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

test('timeline: a filter other than All opens every Timeline it shows, counting the rows it lets through; All closes them again', () => {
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

test('timeline: a picked row is let go when its Timeline closes, by a click or by All closing it; a picked planet line is not', () => {
  const { app, $, rows, chip, marked, S } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: full })] } } });
  toggles($)[0].fire('click');
  rows()[0].fire('click');
  assert.deepEqual([S.shipLog.picked !== null, marked.at(-1)], [true, ['docs', 'docs']]);
  toggles($)[0].fire('click');
  assert.deepEqual([S.shipLog.picked, marked.at(-1), rows()[0].getAttribute('aria-pressed'), withClass($('log-list'), 'log-files').length],
    [null, [null], 'false', 2], 'released: nothing pressed, no row files listed, its planet dark');
  // A filter other than All opens the Timeline; All closes it again and lets its picked row go.
  chip('Edits').fire('click');
  rows()[0].fire('click');
  assert.equal(rows()[0].getAttribute('aria-pressed'), 'true');
  chip('All').fire('click');
  assert.deepEqual([S.shipLog.picked, marked.at(-1), open($)], [null, [null], [['false', true]]]);
  // A picked planet line stays picked while a Timeline opens and closes.
  planetLines($)[0].fire('click');
  toggles($)[0].fire('click');
  toggles($)[0].fire('click');
  assert.deepEqual([S.shipLog.picked !== null, planetLines($)[0].getAttribute('aria-pressed'), marked.at(-1)], [true, 'true', ['src', 'src']]);
});

test('timeline: two rows whose parts would join the same way have two keys', () => {
  const { app } = loadPanel();
  const at = (words, object) => app.shipLogRowKey(session(), row({ kind: 'drone', words, object, planet: null, key: null, files: [] }));
  assert.notEqual(at('Launched drone', 'a|b'), at('Launched drone|a', 'b'));
});

test('timeline: what main sends is shown as text, never as markup', () => {
  assert.doesNotMatch(readRenderer('app/panels/log/timeline.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});
