'use strict';

// src/renderer/app/panels/log.js, the SHIP'S LOG, with the real state (app/state.js), event
// reducer (app/store.js) and chrome queue (app/chrome-queue.js): the log a system's answer carries,
// its filters, a picked row, the empty states, and the LIVE `trail` events that keep it current.

const test = require('node:test');
const assert = require('node:assert/strict');
const { appLayer, logsOf, readRenderer, runApp, settled } = require('./support/renderer-source');
const { fakeDocument, textOf, withClass } = require('./support/fake-dom');

const IDS = ['log-panel', 'log-list', 'log-project', 'log-count', 'log-tools', 'compact-log-button'];

/** A row as main words it (src/main/trail/words.js). */
const row = (over = {}) => ({
  ts: 1000, time: '14:02', kind: 'edit', words: 'Edited 2 files in', object: 'docs', planet: 'docs', key: 'docs',
  files: ['docs/a.md', 'docs/b.md'], more: 0, ...over,
});
/** A session as main words it. */
const session = (over = {}) => ({
  id: 'a1', ship: 'Orion-1', provider: 'claude', kind: 'main', parent: null, model: 'opus', from: 0, to: 2000,
  span: 'Dec 16 · 14:02–14:40', ending: 'done', endingText: 'Finished', stats: '2 edits · 1 planet · 0 drones',
  leftOff: null, rows: [row()], rowTotal: 1, ...over,
});
const trailEvent = (s, rev, over = {}) => ({ type: 'trail', project: 'p', rev, total: 2, id: s ? s.id : 'a1', session: s, ...over });

// With `layout`, the real folds and layout (app/modules.js, app/panels/layout.js) say whether the
// panel is open; without, `panel.state` does.
function loadPanel({ layout = false } = {}) {
  const document = fakeDocument(IDS);
  const app = appLayer();
  const marked = [];
  app.state.store.projects.set('p', { id: 'p', name: 'orion-api' });
  app.state.current = { view: 'system', projectId: 'p', planetName: null };
  app.state.activeView = { markPlanet: (...args) => { marked.push(args); return true; } };
  const counts = [], toasts = [], exports = [];
  const panel = { state: 'open' };
  Object.assign(app, {
    projectName: (id) => (app.state.store.projects.get(id) || { name: id }).name,
    setRailCount: (...args) => counts.push(args),
    showToast: (text) => toasts.push(text),
    ...(layout
      ? { syncPanelsMenu() {}, syncExpanded() {}, foldedByExpanded: () => false, titleWithKey() {}, keyChips: () => '', dismissToast() {} }
      : { panelState: (key) => (key === 'log' ? panel.state : 'open') }),
  });
  // The bridge's export: each call's arguments, answered by `bridge.answer`.
  const bridge = { answer: async () => ({ ok: true, name: 'log.md' }) };
  const window = { AU: { trailExport: (...args) => { exports.push(args); return bridge.answer(...args); } } };
  if (layout) window.AUR_PANEL_LAYOUT = require('../src/renderer/panel-layout.js');
  const files = [...(layout ? ['app/modules.js', 'app/panels/layout.js'] : []), 'app/chrome-queue.js', 'app/store.js', 'app/panels/log.js'];
  const AUR = runApp(files, app, { document, window });
  const logs = logsOf({ AUR });
  app.wireShipLog();
  const $ = (id) => document.getElementById(id);
  const rows = () => withClass($('log-list'), 'log-row');
  const chip = (label) => withClass($('log-tools'), 'chip').find((b) => b.textContent === label);
  // A LIVE batch as boot.js takes it: the reducer, then the chrome it dirties, drawn now.
  const live = (ev) => { app.applyEvent(ev); app.renderChromeNow(app.chromeMaskFor(ev)); };
  const exportButton = () => withClass($('log-tools'), 'log-export')[0];
  const sections = () => withClass($('log-list'), 'log-session');
  return { AUR, app, document, $, rows, chip, marked, counts, live, S: app.state, toasts, exports, bridge, logs, exportButton, panel, sections };
}

test('ship\'s log: a system\'s answer draws its sessions, newest first, each with its ending, span, stats and rows as buttons', () => {
  const { app, $, rows, counts } = loadPanel();
  const quiet = session({
    id: 'b2', ship: 'Vega-2', provider: 'codex', to: 1500, ending: 'quiet', endingText: 'Went quiet', model: null,
    leftOff: { time: '13:10', words: 'Last edited', object: 'src/app.js' },
    rows: [row({ kind: 'end', words: 'Went quiet', object: '', planet: null, key: null, files: [], time: '13:10' })],
  });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 4, total: 2, sessions: [session(), quiet] } } });
  assert.equal($('log-panel').classList.contains('hidden'), false);
  assert.equal($('compact-log-button').classList.contains('hidden'), false);
  assert.deepEqual([$('log-project').textContent, $('log-count').textContent, counts.at(-1)], ['orion-api', '2 sessions', ['log', 2, false]]);
  const sessions = withClass($('log-list'), 'log-session');
  assert.deepEqual(sessions.map((s) => withClass(s, 'log-ship')[0].textContent), ['Orion-1', 'Vega-2']);
  assert.deepEqual(sessions.map((s) => withClass(s, 'log-ending')[0].className), ['log-ending is-done', 'log-ending is-quiet']);
  assert.deepEqual(withClass(sessions[0], 'log-meta').map(textOf), ['Dec 16 · 14:02–14:40 · opus', '2 edits · 1 planet · 0 drones']);
  // Only the session that did not finish says where it left off.
  assert.deepEqual(sessions.map((s) => withClass(s, 'log-left-off').map(textOf)), [[], ['Where it left off13:10 Last edited src/app.js']]);
  assert.deepEqual(rows().map((b) => [b.tagName, b.type, b.getAttribute('aria-pressed'), textOf(b)]), [
    ['BUTTON', 'button', 'false', '14:02Edited 2 files in docsdocs'],
    ['BUTTON', 'button', 'false', '13:10Went quiet'],
  ]);
  // Any other view hides the panel and its folded rail's button.
  app.showShipLog(null);
  assert.equal($('log-panel').classList.contains('hidden'), true);
  assert.equal($('compact-log-button').classList.contains('hidden'), true);
});

test('ship\'s log: the filter chips are pressed buttons, and show only the rows of their kind', () => {
  const { app, $, rows, chip } = loadPanel();
  const waits = session({ id: 'c3', ship: 'Lyra-3', to: 1800, rows: [row({ kind: 'wait', words: 'Waited on you: permission,', object: '4 min', planet: null, key: null, files: [] })] });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [session(), waits] } } });
  const pressed = () => ['All', 'Edits', 'Waits', 'Endings'].map((label) => [chip(label).type, chip(label).getAttribute('aria-pressed')]);
  assert.deepEqual(pressed(), [['button', 'true'], ['button', 'false'], ['button', 'false'], ['button', 'false']]);
  chip('Waits').fire('click');
  assert.deepEqual(pressed().map(([, p]) => p), ['false', 'false', 'true', 'false']);
  // A session with no row of the kind is left out.
  assert.deepEqual([withClass($('log-list'), 'log-ship').map((n) => n.textContent), rows().length], [['Lyra-3'], 1]);
  chip('Endings').fire('click');
  assert.deepEqual([rows().length, textOf($('log-list'))], [0, 'No entries of that kind in these sessions.']);
  chip('All').fire('click');
  assert.equal(rows().length, 2);
});

test('ship\'s log: picking a row marks it, lists its files and lights its planet; picking it again lets go', () => {
  const { app, $, rows, marked } = loadPanel();
  const many = row({ ts: 900, time: '14:00', planet: 'src', key: 'src', words: 'Edited 9 files in', object: 'src', files: ['src/a.js'], more: 8 });
  const home = row({ ts: 800, time: '13:59', words: 'Made edits', object: '×2', planet: null, key: null, files: [] });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ rows: [row(), many, home], rowTotal: 3 })] } } });
  rows()[1].fire('click');
  const picked = rows()[1];
  assert.deepEqual([picked.getAttribute('aria-pressed'), picked.classList.contains('is-picked'), rows()[0].getAttribute('aria-pressed')], ['true', true, 'false']);
  assert.deepEqual(withClass($('log-list'), 'log-files').map((list) => list.children.map(textOf)), [['src/a.js', '+ 8 more']]);
  rows()[1].fire('click');
  assert.deepEqual([rows()[1].getAttribute('aria-pressed'), withClass($('log-list'), 'log-files').length], ['false', 0]);
  // A row with no planet lights none: the view is told to take its light back.
  rows()[2].fire('click');
  assert.deepEqual(marked, [['src', 'src'], [null, 'src'], [null, null]]);
});

test('ship\'s log: an empty log, an unreadable one and a capped one say so in plain words', () => {
  const { app, $, rows, counts } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 0, total: 0, sessions: [] } } });
  assert.deepEqual([textOf($('log-list')), $('log-count').textContent, counts.at(-1)],
    ['No log yet. Sessions in this project are logged as their agents work.', '0 sessions', ['log', 0, true]]);
  for (const trail of [null, undefined, 'garbage', { rev: 1 }, { sessions: [] }]) {
    app.showShipLog({ projectId: 'p', system: { trail } });
    assert.deepEqual([textOf($('log-list')), $('log-count').textContent, rows().length], ["The ship's log could not be read.", '', 0], String(trail));
  }
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 31, sessions: [session({ rowTotal: 45 })] } } });
  assert.equal($('log-count').textContent, '1 of 31 sessions');
  assert.equal(textOf(withClass($('log-list'), 'log-more')[0]), 'The newest 1 of 45 entries');
});

test('ship\'s log: a session main sends with a title says what it was asked, under its header; one with none says nothing', () => {
  const { app, $ } = loadPanel();
  const asked = session({ id: 'b2', title: 'Add a CSV export to the invoices page' });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: [asked, session({ title: null })] } } });
  const sections = withClass($('log-list'), 'log-session');
  assert.deepEqual(sections.map((s) => withClass(s, 'log-asked').map(textOf)), [['Asked: "Add a CSV export to the invoices page"'], []]);
  const line = withClass(sections[0], 'log-asked')[0];
  assert.deepEqual([sections[0].children.indexOf(line), withClass(line, 'log-asked-label')[0].textContent, line.title],
    [1, 'Asked:', 'Add a CSV export to the invoices page'], 'right under the header, the label apart, the whole title on hover');
});

test('ship\'s log: what main sends is shown as text, never as markup', () => {
  const { app, $ } = loadPanel();
  const hostile = '<img src=x onerror=alert(1)>';
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ ship: hostile, rows: [row({ object: hostile, files: [hostile] })] })] } } });
  assert.equal(withClass($('log-list'), 'log-ship')[0].textContent, hostile);
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 2, total: 1, sessions: [session({ title: hostile })] } } });
  assert.equal(withClass($('log-list'), 'log-asked-title')[0].textContent, `"${hostile}"`);
  assert.doesNotMatch(readRenderer('app/panels/log.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('ship\'s log: a LIVE trail event words a session again, newer revisions only, for the project shown', () => {
  const { app, $, live } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 5, total: 1, sessions: [session({ to: 2000 })] } } });
  const ships = () => withClass($('log-list'), 'log-ship').map((n) => n.textContent);
  // The same session at the answer's revision or older is the answer's already; another project is not shown.
  live(trailEvent(session({ ship: 'stale' }), 5));
  live(trailEvent(session({ id: 'z9', ship: 'Elsewhere', to: 9000 }), 9, { project: 'q' }));
  assert.deepEqual(ships(), ['Orion-1']);
  // A new session comes in on top; the session it words again moves to where its newest crumb puts it.
  live(trailEvent(session({ id: 'n2', ship: 'Nova-2', to: 3000 }), 6));
  assert.deepEqual([ships(), $('log-count').textContent], [['Nova-2', 'Orion-1'], '2 sessions']);
  live(trailEvent(session({ ship: 'Orion-1b', to: 4000 }), 7, { total: 2 }));
  assert.deepEqual(ships(), ['Orion-1b', 'Nova-2']);
  // An event that reached the page out of order is older than the wording held, and changes nothing.
  live(trailEvent(session({ id: 'n2', ship: 'Nova-2 old', to: 2500 }), 6));
  live(trailEvent(session({ ship: 'Orion-1 old' }), 6, { total: 1 }));
  assert.deepEqual([ships(), $('log-count').textContent], [['Orion-1b', 'Nova-2'], '2 sessions']);
  // Two sessions' events out of order: each session takes its own, and the total is the newest's.
  live(trailEvent(session({ id: 'm3', ship: 'Mira-3', to: 5000 }), 9, { total: 3 }));
  live(trailEvent(session({ id: 'n2', ship: 'Nova-2b', to: 3500 }), 8, { total: 2 }));
  assert.deepEqual([ships(), $('log-count').textContent], [['Mira-3', 'Orion-1b', 'Nova-2b'], '3 sessions']);
  // An event that changes nothing draws nothing; nor does one while another view is shown.
  app.applyEvent(trailEvent(session({ id: 'n2' }), 8));
  assert.equal(app.chromeMaskFor(trailEvent(session({ id: 'n2' }), 8)), 0);
  app.showShipLog(null);
  app.applyEvent(trailEvent(session(), 20));
  assert.equal(app.chromeMaskFor(trailEvent(session(), 20)), 0);
});

test('ship\'s log: events that came before the log was fetched are not lost, and a row that had focus keeps it as the log redraws', () => {
  const { app, document, rows, live, S } = loadPanel();
  // In LIVE an event can reach the page between main reading the system and the view opening:
  // those of the system being opened are kept until it shows, and no others.
  app.showShipLog(null);
  app.expectShipLog('p');
  app.applyEvent(trailEvent(session({ ship: 'Orion-1 newer', to: 3000 }), 6));
  app.applyEvent(trailEvent(session({ ship: 'Orion-1 older' }), 4));
  app.applyEvent(trailEvent(session({ id: 'q1', ship: 'Elsewhere' }), 6, { project: 'q' }));
  assert.deepEqual(S.shipLog.recent.map((ev) => ev.session.ship), ['Orion-1 newer', 'Orion-1 older']);
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 5, total: 1, sessions: [session()] } } });
  assert.deepEqual(S.shipLog.trail.sessions.map((s) => s.ship), ['Orion-1 newer']);
  assert.deepEqual([S.shipLog.recent, S.shipLog.opening], [[], null], 'let go once applied');
  rows()[0].focus();
  const key = rows()[0].dataset.key;
  live(trailEvent(session({ ship: 'Orion-1 newest', to: 4000, rows: [row({ ts: 1200, time: '14:05' }), row()] }), 7));
  assert.equal(document.activeElement.dataset.key, key, 'the same row has focus after the redraw');
  // The row gone, focus stays in the list rather than falling to the page.
  live(trailEvent(session({ ship: 'Orion-1 last', to: 5000, rows: [row({ ts: 1300 })] }), 8));
  assert.equal(document.activeElement, document.getElementById('log-list'));
  // Events of the system shown are not kept; those of a system being opened, a bounded few.
  for (let rev = 9; rev < 200; rev++) app.applyEvent(trailEvent(session(), rev));
  assert.equal(S.shipLog.recent.length, 0);
  app.expectShipLog('q');
  for (let rev = 200; rev < 300; rev++) app.applyEvent(trailEvent(session(), rev, { project: 'q' }));
  assert.equal(S.shipLog.recent.length, 40);
});

test('ship\'s log: Export .md sends main the project id alone, and the toast says how it went; canceled says nothing', async () => {
  const { app, exportButton, exports, toasts, bridge, logs } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session()] } } });
  assert.deepEqual([exportButton().type, exportButton().textContent, exportButton().disabled], ['button', 'Export .md', false]);
  const answers = [
    [{ ok: true, name: 'notes.md' }, "Saved the ship's log as notes.md."],
    [{ ok: false, code: 'CANCELED' }, null],
    [{ ok: false, code: 'BUSY' }, "An export of the ship's log is already open."],
    [{ ok: false, code: 'UNKNOWN_PROJECT' }, "The ship's log does not know this project."],
    [{ ok: false, code: 'EMPTY' }, "The ship's log has nothing for this project yet."],
    [{ ok: false, code: 'WRITE_FAILED' }, "The ship's log could not be exported."],
    [{ ok: false, code: 'INVALID' }, "The ship's log could not be exported."],
    [null, "The ship's log could not be exported."],
    [{ ok: true }, "Saved the ship's log."],
  ];
  for (const [answer, said] of answers) {
    toasts.length = 0;
    bridge.answer = async () => answer;
    assert.deepEqual(await settled(() => exportButton().fire('click')), []);
    assert.deepEqual(toasts, said ? [said] : [], JSON.stringify(answer));
  }
  // A bridge call that throws is logged, and told as a failure.
  toasts.length = 0;
  bridge.answer = async () => { throw new Error('gone'); };
  await settled(() => exportButton().fire('click'));
  assert.deepEqual([toasts, logs], [["The ship's log could not be exported."], ['trailExport err']]);
  assert.ok(exports.every((args) => args.length === 1 && args[0] === 'p'), 'main gets the project id and nothing else');
});

test('ship\'s log: an event redraws only its session; the other sections, and a pick, replace no node', () => {
  const { app, $, rows, live, sections } = loadPanel();
  const three = [session({ id: 'a1', to: 3000 }), session({ id: 'b2', ship: 'Vega-2', to: 2000 }), session({ id: 'c3', ship: 'Lyra-3', to: 1000 })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 3, sessions: three } } });
  const [a, b, c] = sections();
  live(trailEvent(session({ id: 'b2', ship: 'Vega-2b', to: 2500 }), 2, { total: 3 }));
  const after = sections();
  assert.deepEqual([after[0] === a, after[1] === b, after[2] === c], [true, false, true]);
  assert.equal(withClass(after[1], 'log-ship')[0].textContent, 'Vega-2b');

  // A pick marks its row and lists its files in place.
  const before = sections();
  const buttons = rows();
  buttons[1].fire('click');
  assert.ok(sections().every((section, i) => section === before[i]));
  assert.ok(rows().every((button, i) => button === buttons[i]));
  assert.deepEqual([rows()[1].className, withClass($('log-list'), 'log-files').length], ['log-row is-picked', 1]);
  // The picked row's session worded again: the row is still picked in its new section.
  live(trailEvent(session({ id: 'b2', ship: 'Vega-2c', to: 2600 }), 3, { total: 3 }));
  assert.deepEqual([rows()[1].className, withClass($('log-list'), 'log-files').length], ['log-row is-picked', 1]);
});

test('ship\'s log: folded or hidden, the panel builds no rows and keeps its header line; open again, it builds them', () => {
  const { app, $, rows, live, panel, counts } = loadPanel();
  for (const state of ['folded', 'hidden']) {
    panel.state = state;
    app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session()] } } });
    assert.deepEqual([rows().length, $('log-count').textContent], [0, '1 session'], state);
    live(trailEvent(session({ id: 'n2', ship: 'Nova-2', to: 3000 }), 2));
    assert.deepEqual([rows().length, $('log-count').textContent, counts.at(-1)], [0, '2 sessions', ['log', 2, false]], state);
    panel.state = 'open';
    app.renderChromeNow(app.const.CHROME.LOG); // as app/panels/layout.js does when the panel opens
    assert.deepEqual(withClass($('log-list'), 'log-ship').map((n) => n.textContent), ['Nova-2', 'Orion-1'], state);
  }
});

test('ship\'s log: the layout draws the list as the panel unfolds, or comes back from hidden', () => {
  const { app, rows, live } = loadPanel({ layout: true });
  app.setModuleCollapsed('log', true);
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session()] } } });
  assert.equal(rows().length, 0, 'folded');
  app.setModuleCollapsed('log', false);
  assert.equal(rows().length, 1, 'unfolded');
  app.togglePanelHidden('log');
  live(trailEvent(session({ id: 'n2', ship: 'Nova-2', to: 3000 }), 2));
  assert.equal(rows().length, 0, 'hidden');
  app.togglePanelHidden('log');
  assert.equal(rows().length, 2, 'shown again');
});

test('ship\'s log: an event that changes nothing schedules no redraw', () => {
  const { app } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 5, total: 1, sessions: [session()] } } });
  for (const ev of [trailEvent(session(), 5), trailEvent(session(), 4), trailEvent(session(), 9, { project: 'q' }), trailEvent(session(), 6, { id: 42 })]) {
    app.applyEvent(ev);
    assert.equal(app.chromeMaskFor(ev), 0, JSON.stringify([ev.rev, ev.project, ev.id]));
  }
  const newer = trailEvent(session(), 6);
  app.applyEvent(newer);
  assert.equal(app.chromeMaskFor(newer), app.const.CHROME.LOG);
});

test('ship\'s log: a picked row no longer shown, after a redraw or a filter change, is let go and its planet\'s light taken back', () => {
  const { app, rows, chip, live, marked, S } = loadPanel();
  const two = [session({ id: 'a1', to: 3000 }), session({ id: 'b2', ship: 'Vega-2', to: 2000 })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: two } } });
  rows()[0].fire('click');
  chip('Waits').fire('click');
  assert.deepEqual([S.shipLog.picked, marked.at(-1)], [null, [null]], 'filtered out');

  chip('All').fire('click');
  rows()[1].fire('click');
  live(trailEvent(session({ id: 'b2', ship: 'Vega-2', to: 2100, rows: [row({ ts: 1500 })] }), 2));
  assert.deepEqual([S.shipLog.picked, marked.at(-1)], [null, [null]], 'its row gone from its session');

  rows()[0].fire('click');
  live(trailEvent(null, 3, { id: 'a1', total: 1 }));
  assert.deepEqual([S.shipLog.picked, marked.at(-1)], [null, [null]], 'its session let go');
});

test('ship\'s log: a session main let go leaves the panel, with the new total', () => {
  const { app, live, sections, $ } = loadPanel();
  const two = [session({ id: 'a1', to: 3000 }), session({ id: 'b2', ship: 'Vega-2', to: 2000 })];
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 2, sessions: two } } });
  live(trailEvent(null, 2, { id: 'a1', total: 1 }));
  assert.deepEqual([withClass($('log-list'), 'log-ship').map((n) => n.textContent), $('log-count').textContent, sections().length], [['Vega-2'], '1 session', 1]);
  // An older wording of it, late, does not bring it back.
  live(trailEvent(session({ id: 'a1' }), 2, { total: 2 }));
  assert.deepEqual(withClass($('log-list'), 'log-ship').map((n) => n.textContent), ['Vega-2']);
});

test('ship\'s log: with no log read, a LIVE event for the project shown starts one', () => {
  const { app, live, $, S } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: null } });
  live(trailEvent(null, 3, { id: 'a1', total: 0 }));
  assert.equal(S.shipLog.trail, null, 'a removal starts nothing');
  live(trailEvent(session({ id: 'a1' }), 3, { total: 4 }));
  live(trailEvent(session({ id: 'b2', ship: 'Vega-2', to: 1000 }), 3, { total: 4 }));
  assert.deepEqual([withClass($('log-list'), 'log-ship').map((n) => n.textContent), $('log-count').textContent], [['Orion-1', 'Vega-2'], '2 of 4 sessions']);
  assert.doesNotMatch(textOf($('log-list')), /could not be read/);
});

test('ship\'s log: Export .md waits for an empty or unreadable log, and a click while an export is out asks nothing more', async () => {
  const { app, exportButton, exports, bridge, live } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 0, sessions: [] } } });
  assert.equal(exportButton().disabled, true);
  live(trailEvent(session(), 2, { total: 1 }));
  assert.equal(exportButton().disabled, false, 'the first session in LIVE makes the log one to export');
  // A log that could not be read may still be exported: main says how that went.
  app.showShipLog({ projectId: 'p', system: { trail: null } });
  assert.equal(exportButton().disabled, false);
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 3, total: 1, sessions: [session()] } } });
  let answer;
  bridge.answer = () => new Promise((resolve) => { answer = resolve; });
  exportButton().fire('click');
  exportButton().fire('click');
  assert.equal(exports.length, 1);
  answer({ ok: false, code: 'CANCELED' });
  await settled(() => {});
  exportButton().fire('click');
  assert.equal(exports.length, 2, 'the next click after it asks again');
});

test('ship\'s log: several sessions changed before one redraw keep the list newest first', () => {
  const { app, sections } = loadPanel();
  const ships = () => sections().map((s) => withClass(s, 'log-ship')[0].textContent);
  const [e, c, d] = [['e5', 'Echo', 3000], ['c3', 'Cygnus', 2000], ['d4', 'Draco', 1000]].map(([id, ship, to]) => session({ id, ship, to }));
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 3, sessions: [e, c, d] } } });
  assert.deepEqual(ships(), ['Echo', 'Cygnus', 'Draco']);
  // One batch: the oldest becomes the newest, then the middle one moves over the first.
  const batch = [trailEvent({ ...d, to: 9000 }, 2, { total: 3 }), trailEvent({ ...c, to: 8000 }, 3, { total: 3 })];
  let mask = 0;
  for (const ev of batch) { app.applyEvent(ev); mask |= app.chromeMaskFor(ev); }
  app.renderChromeNow(mask);
  assert.deepEqual(ships(), ['Draco', 'Cygnus', 'Echo']);
  // And in the other order of arrival.
  for (const ev of [trailEvent({ ...e, to: 9500 }, 4, { total: 3 }), trailEvent({ ...c, to: 9900 }, 5, { total: 3 })]) app.applyEvent(ev);
  app.renderChromeNow(mask);
  assert.deepEqual(ships(), ['Cygnus', 'Echo', 'Draco']);
});

test('ship\'s log: LIVE events never grow the list past the 20 sessions an answer holds', () => {
  const { app, live, sections, $, S } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 0, sessions: [] } } });
  for (let i = 1; i <= 22; i++) live(trailEvent(session({ id: `s${i}`, ship: `Ship-${i}`, to: i * 100 }), 1 + i, { total: i }));
  const ships = () => sections().map((s) => withClass(s, 'log-ship')[0].textContent);
  assert.equal(sections().length, 20);
  assert.deepEqual([ships()[0], ships()[19], $('log-count').textContent], ['Ship-22', 'Ship-3', '20 of 22 sessions']);
  assert.deepEqual([S.shipLog.trail.sessions.length, S.shipLog.revs.size, S.shipLog.drawn.size], [20, 20, 20]);
  // An old session worded again (the log's limits cut it) does not come back in.
  live(trailEvent(session({ id: 's1', ship: 'Ship-1', to: 100 }), 30, { total: 22 }));
  assert.deepEqual([sections().length, ships().includes('Ship-1')], [20, false]);
});

test('ship\'s log: a project renamed while its log shows renames the header', () => {
  const { app, $ } = loadPanel();
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session()] } } });
  assert.equal($('log-project').textContent, 'orion-api');
  const renamed = { type: 'project-updated', project: { id: 'p', name: 'orion-core' } };
  app.applyEvent(renamed);
  const LOG = app.const.CHROME.LOG;
  assert.equal(app.chromeMaskFor(renamed) & LOG, LOG);
  assert.equal(app.chromeMaskFor({ type: 'project-added', project: { id: 'q', name: 'vega' } }) & LOG, LOG);
  app.renderChromeNow(LOG);
  assert.equal($('log-project').textContent, 'orion-core');
});

test('ship\'s log: two drones of one moment are two rows to pick', () => {
  const { app, rows, marked } = loadPanel();
  const launched = (name) => row({ kind: 'drone', words: 'Launched drone', object: name, planet: null, key: null, files: [] });
  app.showShipLog({ projectId: 'p', system: { trail: { rev: 1, total: 1, sessions: [session({ rows: [launched('scout-a'), launched('scout-b')], rowTotal: 2 })] } } });
  rows()[0].fire('click');
  assert.deepEqual(rows().map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
  rows()[1].fire('click');
  assert.deepEqual(rows().map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.equal(marked.length, 2);
});

test('ship\'s log: read again from main, the log drawn is the fresh answer; an answer for a project no longer shown is dropped', async () => {
  const { AUR, app, $ } = loadPanel();
  const asked = () => withClass($('log-list'), 'log-asked').length;
  const answer = (title) => ({ planets: [], trail: { rev: 9, total: 1, sessions: [session({ title })] } });
  app.showShipLog({ projectId: 'p', system: answer('Add a CSV export') });
  assert.equal(asked(), 1);
  const fetched = [];
  AUR.fetchSystem = async (id) => { fetched.push(id); return answer(null); };
  await app.reloadShipLog();
  assert.deepEqual([fetched, asked(), app.state.shipLog.trail.rev], [['p'], 0, 9]);
  // Another system opened while main answered.
  AUR.fetchSystem = async () => {
    app.showShipLog({ projectId: 'q', system: { planets: [], trail: { rev: 1, total: 0, sessions: [] } } });
    return answer('Late words');
  };
  await app.reloadShipLog();
  assert.deepEqual([app.state.shipLog.projectId, asked()], ['q', 0]);
  // No answer leaves the log as it was; no project shown asks nothing.
  app.showShipLog({ projectId: 'p', system: answer('Add a CSV export') });
  AUR.fetchSystem = async () => null;
  await app.reloadShipLog();
  assert.equal(asked(), 1);
  app.showShipLog(null);
  AUR.fetchSystem = async () => { throw new Error('asked with no project'); };
  await app.reloadShipLog();
});
