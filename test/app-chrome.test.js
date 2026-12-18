// @ts-check
'use strict';

// The Fleet rows (src/renderer/app/chrome.js, renderAgents): two buttons in a row, the ship glyph
// that enters the ship view and the body that opens its solar system.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./support/renderer-source');
const { fakeDocument, withClass } = require('./support/fake-dom');

/** The Fleet of ships `a` (an agent in project p, waiting on a permission) and `b` (a drone), drawn. */
function fleet(agentFocus = { shipId: null, pendingShipId: null }, more = []) {
  const document = fakeDocument();
  const ships = [
    { id: 'a', name: 'Alpha', project: 'p', provider: 'claude', status: 'Building', attention: 'permission', kind: 'main' },
    { id: 'b', name: 'Beta', project: 'p', provider: 'codex', status: 'Exploring', attention: null, kind: 'drone' },
    ...more,
  ];
  const state = {
    store: { projects: new Map([['p', { id: 'p', name: 'demo' }]]), ships: new Map(ships.map((s) => [s.id, s])) },
    agentFocus, commandRail: {},
  };
  const entered = [], shown = [];
  const app = {
    state, const: { CHROME: {} }, renderNeedsYou() {},
    enterAgentFocus: (id) => entered.push(id), openFleetSystem: (id) => shown.push(id),
  };
  runApp(['app/chrome.js'], app, { document, window: { AUR_PANEL_LAYOUT: { panelsOn: () => [] } } });
  app.renderAgents();
  const rows = withClass(document.getElementById('agents-list'), 'agent-row');
  const row = (id) => rows.find((r) => r.dataset.shipId === id);
  const glyph = (id) => withClass(row(id), 'agent-glyph')[0];
  const body = (id) => withClass(row(id), 'agent-body')[0];
  return { rows, row, glyph, body, entered, shown };
}

test('Fleet: the glyph enters the ship view and the body opens its solar system', () => {
  const page = fleet();
  page.glyph('a').fire('click');
  assert.deepEqual([page.entered, page.shown], [['a'], []]);
  page.body('a').fire('click');
  page.body('b').fire('click');
  assert.deepEqual([page.entered, page.shown], [['a'], ['a', 'b']], 'no body click enters the ship view');
});

test('Fleet: a row is no button, and holds two, each named for what it does', () => {
  const page = fleet();
  const a = page.row('a');
  assert.equal(a.tagName, 'DIV');
  assert.deepEqual(a.children.map((child) => [child.tagName, child.className, child.type]),
    [['BUTTON', 'agent-glyph', 'button'], ['BUTTON', 'agent-body', 'button']]);
  assert.equal(withClass(page.body('a'), 'agent-glyph').length + withClass(page.glyph('a'), 'agent-body').length, 0, 'no button in a button');
  const glyph = page.glyph('a'), body = page.body('a');
  assert.deepEqual([glyph.getAttribute('aria-label'), glyph.title, glyph.getAttribute('aria-pressed'), glyph.getAttribute('aria-busy')],
    ['Enter agent focus for Alpha in demo', 'Enter agent focus', 'false', 'false']);
  assert.deepEqual([body.getAttribute('aria-label'), body.title], ['Show Alpha in the demo solar system', 'Open solar system']);
});

test('Fleet: the row keeps the classes and data the selectors read; the glyph says it leaves the ship it follows', () => {
  const page = fleet({ shipId: 'a', pendingShipId: 'b' });
  const [a, b] = [page.row('a'), page.row('b')];
  assert.deepEqual([a.className, a.dataset, b.className, b.dataset], [
    'agent-row focused has-attention', { shipId: 'a', provider: 'claude' },
    'agent-row drone pending', { shipId: 'b', provider: 'codex' },
  ]);
  assert.deepEqual([page.glyph('a').getAttribute('aria-label'), page.glyph('a').title, page.glyph('a').getAttribute('aria-pressed')],
    ['Exit agent focus for Alpha', 'Exit agent focus', 'true']);
  assert.equal(page.glyph('b').getAttribute('aria-busy'), 'true');
});

test('Fleet: the body button stretches its lines to its width, so the model tag ends at the right and a long status ellipsizes', () => {
  const fs = require('node:fs'), path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles', 'rail.css'), 'utf8');
  const rule = (selector) => {
    const found = css.match(new RegExp('(?:^|\\}|\\*/)\\s*' + selector.replace('.', '\\.') + '\\s*\\{([^}]*)\\}'));
    return found ? found[1].replace(/\s+/g, ' ') : '';
  };
  assert.match(rule('.agent-body'), /display: flex; flex-direction: column;.*align-items: stretch;/);
  assert.match(rule('.agent-model-tag'), /margin-left: auto;/);
  assert.match(rule('.agent-sub-text'), /min-width: 0; overflow: hidden; text-overflow: ellipsis;/);
});

test('Fleet: while the ship view is on its way only the glyph shows the wait cursor; the body stays a live control', () => {
  const fs = require('node:fs'), path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles', 'rail.css'), 'utf8');
  const waiting = [...css.matchAll(/([^{}]*)\{[^}]*cursor: wait;[^}]*\}/g)].map((m) => m[1].replace(/\/\*[^]*?\*\//g, '').trim());
  assert.deepEqual(waiting, ['.agent-row.pending .agent-glyph']);
});

test('Fleet: the body\'s name is its action and what the row shows describes it: the attention badge and the status line, by ids no ship id goes into', () => {
  const page = fleet();
  const describedBy = (id) => (page.body(id).getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
  const byId = (id, wanted) => withClass(page.body(id), wanted)[0].id;
  assert.deepEqual(describedBy('a'), [byId('a', 'agent-attention-badge'), byId('a', 'agent-sub')]);
  assert.deepEqual(describedBy('b'), [byId('b', 'agent-sub')], 'a row with no badge names none');
  const ids = [...describedBy('a'), ...describedBy('b')];
  assert.equal(new Set(ids).size, ids.length, 'unique across the rows');
  assert.ok(ids.every((id) => /^fleet-row-\d+-\d+$/.test(id)), ids.join(' '));
  assert.equal(page.body('a').getAttribute('aria-label'), 'Show Alpha in the demo solar system');
  // A ship with a model tag is described by it too, between the badge and the status line.
  const tagged = fleet(undefined, [{ id: 'c', name: 'Gamma', project: 'p', provider: 'claude', status: 'Working', attention: 'permission', kind: 'main', model: 'claude-fable-5-2' }]);
  const said = (tagged.body('c').getAttribute('aria-describedby') || '').split(' ');
  assert.deepEqual(said, ['agent-attention-badge', 'agent-model-tag', 'agent-sub'].map((wanted) => withClass(tagged.body('c'), wanted)[0].id));
});
