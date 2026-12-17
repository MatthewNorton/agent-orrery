'use strict';

// src/renderer/app/panels/log/did.js: what a session did, at the top of its section in the SHIP'S
// LOG, with the real panel (app/panels/log/panel.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { readRenderer } = require('./support/renderer-source');
const { textOf, withClass } = require('./support/fake-dom');
const { loadPanel, row, session, trailEvent, did, didPlanet } = require('./support/ship-log-page');

const full = did({
  planets: [
    didPlanet({ key: 'src', planet: 'src', words: 'Formed it with 9 edits to 8 files', files: ['src/a.js', 'src/b.js'], more: 6 }),
    didPlanet(),
    didPlanet({ key: null, planet: null, words: 'Made 2 edits', files: [] }),
  ],
  morePlanets: 3,
  lines: [
    { kind: 'tools', words: 'Read or searched files ×40, ran commands ×12' }, { kind: 'waits', words: 'Waited on you twice, 5 min in all' },
    { kind: 'drones', words: 'Drones: 2 sent, 2 came back' },
  ],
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
  // The planets past those listed come before the edits no planet holds; main's lines in main's order.
  assert.deepEqual(box.children.map((child) => [child.className, textOf(child)]), [
    ['log-did-planet', 'srcFormed it with 9 edits to 8 files'],
    ['log-files', 'src/a.jssrc/b.js+ 6 more'],
    ['log-did-planet', 'docs2 edits to 2 files'],
    ['log-files', 'docs/b.mddocs/a.md'],
    ['log-did-line log-did-more', '+ 3 more planets'],
    ['log-did-planet', 'Made 2 edits'],
    ['log-did-line is-tools', 'Read or searched files ×40, ran commands ×12'],
    ['log-did-line is-waits', 'Waited on you twice, 5 min in all'],
    ['log-did-line is-drones', 'Drones: 2 sent, 2 came back'],
  ]);
  // Planet lines are buttons named for their planet; a file list is named, each file's whole path on hover.
  assert.deepEqual(planetLines($).map((b) => [b.tagName, b.type, b.getAttribute('aria-pressed'), b.getAttribute('aria-label')]), [
    ['BUTTON', 'button', 'false', 'Planet src: Formed it with 9 edits to 8 files'],
    ['BUTTON', 'button', 'false', 'Planet docs: 2 edits to 2 files'],
    ['BUTTON', 'button', 'false', 'Made 2 edits'],
  ]);
  const lists = withClass(box, 'log-files');
  assert.deepEqual([lists.map((list) => [list.tagName, list.getAttribute('aria-label')]), lists.flatMap((list) => list.children.map((li) => [li.textContent, li.title]))], [
    [['UL', 'Files'], ['UL', 'Files']],
    [['src/a.js', 'src/a.js'], ['src/b.js', 'src/b.js'], ['+ 6 more', ''], ['docs/b.md', 'docs/b.md'], ['docs/a.md', 'docs/a.md']],
  ]);
  // The rows are in the Timeline, closed, which counts every row the session has.
  assert.deepEqual([textOf(toggles($)[0]), open($), withClass(bodies($)[0], 'log-row').length], ['Timeline 3', [['false', true]], 1]);
  // With no edit no planet holds, the planets past those listed close the planet lines.
  const keyed = did({ planets: [didPlanet()], morePlanets: 2, lines: [{ kind: 'tools', words: 'Planned ×1' }] });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 2, total: 1, sessions: [session({ did: keyed })] } } });
  assert.deepEqual(withClass($('log-list'), 'log-did')[0].children.map(textOf), ['docs2 edits to 2 files', 'docs/b.mddocs/a.md', '+ 2 more planets', 'Planned ×1']);
});

test('did: a session with no edits shows only the lines main sends', () => {
  const { app, $ } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ lines: [{ kind: 'drones', words: 'Drones: 1 sent' }] }) })] } } });
  assert.deepEqual(withClass($('log-list'), 'log-did')[0].children.map(textOf), ['Drones: 1 sent']);
  assert.equal(planetLines($).length, 0);
});

test('did: picking a planet line marks it and lights its planet, as a row does; again, or a row, lets it go', () => {
  const { app, $, rows, marked } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: full })] } } });
  const lists = withClass($('log-list'), 'log-files').length;
  planetLines($)[0].fire('click');
  assert.deepEqual([planetLines($).map((b) => b.getAttribute('aria-pressed')), planetLines($)[0].classList.contains('is-picked')], [['true', 'false', 'false'], true]);
  assert.equal(withClass($('log-list'), 'log-files').length, lists, 'its files show already: no list is added');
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

test('did: two planets whose parts would join the same way are two lines to pick', () => {
  const { app, $, marked } = loadPanel();
  // On a volume that allows '|' in a name: joined with '|', both read a1|did|a|b|c.
  const planets = [didPlanet({ key: 'a|b', planet: 'c' }), didPlanet({ key: 'a', planet: 'b|c' })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ planets }) })] } } });
  assert.notEqual(planetLines($)[0].dataset.key, planetLines($)[1].dataset.key);
  planetLines($)[1].fire('click');
  assert.deepEqual([planetLines($).map((b) => b.getAttribute('aria-pressed')), marked.at(-1)], [['false', 'true'], ['a', 'b|c']]);
  planetLines($)[0].fire('click');
  assert.deepEqual([planetLines($).map((b) => b.getAttribute('aria-pressed')), marked.at(-1)], [['true', 'false'], ['a|b', 'c']]);
});

test('did: what main sends is shown as text, never as markup', () => {
  const { app, $ } = loadPanel();
  const hostile = '<img src=x onerror=alert(1)>';
  const planets = [didPlanet({ planet: hostile, words: hostile, files: [hostile] })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ planets, lines: [{ kind: 'tools', words: hostile }] }) })] } } });
  const box = withClass($('log-list'), 'log-did')[0];
  assert.deepEqual([withClass(box, 'log-planet')[0].textContent, withClass(box, 'log-files')[0].children[0].textContent, withClass(box, 'log-did-line')[0].textContent],
    [hostile, hostile, hostile]);
  assert.doesNotMatch(readRenderer('app/panels/log/did.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('did: a long file path wraps, so the file name at its end stays in view', () => {
  const rule = /\.log-files li \{([^}]*)\}/.exec(readRenderer('styles/log.css'));
  assert.ok(rule, 'the file line has a rule');
  assert.match(rule[1], /overflow-wrap: anywhere/);
  assert.doesNotMatch(rule[1], /nowrap|ellipsis/);
});

test('did: the two lines no planet holds, one naming files and one only counting, are picked apart', () => {
  const { app, $ } = loadPanel();
  const planets = [
    didPlanet({ key: null, planet: null, words: '1 edit to 1 file off the map', files: ['notes/plan.md'] }),
    didPlanet({ key: null, planet: null, words: 'Made 3 edits', files: [] }),
  ];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ did: did({ planets }) })] } } });
  const pressed = () => planetLines($).map((line) => line.getAttribute('aria-pressed'));
  assert.notEqual(planetLines($)[0].dataset.key, planetLines($)[1].dataset.key);
  planetLines($)[0].fire('click');
  assert.deepEqual(pressed(), ['true', 'false'], 'the line clicked is the one marked');
  planetLines($)[1].fire('click');
  assert.deepEqual(pressed(), ['false', 'true']);
});
