'use strict';

// src/renderer/app/chrome-hud.js: the Needs you panel. Each row follows its agent on a click and has
// its own Open Terminal, which asks main for that exact agent's terminal (app/project/control.js).

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');
const { withClass } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');
const IDLE = { text: 'Open Terminal', disabled: false, busy: 'false', note: '' };

test('needs you: a row follows its agent, and its own Open Terminal asks for that agent\'s terminal', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q', 'question'), agent('Calm', 'p', null)] });
  page.draw();
  assert.deepEqual(page.rows().map((r) => r.id), ['Codex-1', 'Claude-3'],
    'only the agents that need you, in the Fleet\'s order: a question before a permission');
  page.followOf('Codex-1').fire('click');
  assert.deepEqual([page.followed, page.asked.length], [['Codex-1'], 0], 'the row\'s own click only follows');

  const terminal = page.terminalOf('Claude-3');
  assert.equal(terminal.getAttribute('aria-label'), 'Open terminal for Claude-3');
  assert.deepEqual(page.keyTitled.map((el) => el.getAttribute('aria-label')), ['Open terminal for Codex-1'],
    'the first row names Shift N in its title, the others do not');
  terminal.fire('click');
  assert.deepEqual(page.asked.map((a) => a.id), ['Claude-3'], 'the ship\'s own ID, never its project\'s');
  assert.deepEqual(page.followed, ['Codex-1'], 'and Open Terminal does not follow');
});

test('needs you: a request out keeps every row busy through a redraw, and two fast clicks ask once', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  const terminal = page.terminalOf('Claude-3');
  terminal.fire('click');
  terminal.fire('click'); // the row drawn before the first click: its button is the old one
  assert.equal(page.asked.length, 1);
  page.draw();
  assert.deepEqual(page.rows().map(({ id, text, disabled, busy, note }) => [id, text, disabled, busy, note]),
    [['Claude-3', 'Opening…', true, 'true', ''], ['Codex-1', 'Open Terminal', true, 'true', '']]);
  page.terminalOf('Codex-1').fire('click');
  assert.equal(page.asked.length, 1, 'another agent waits too: main answers one request at a time');
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.deepEqual(page.rows().map(({ text, disabled }) => [text, disabled]), [['Open Terminal', false], ['Open Terminal', false]]);
});

test('needs you: the requested row\'s accessible name says Opening while the request is out, as its button does', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  page.terminalOf('Codex-1').fire('click');
  const names = () => page.rows().map((r) => [r.text, page.terminalOf(r.id).getAttribute('aria-label')]);
  assert.deepEqual(names(), [['Open Terminal', 'Open terminal for Claude-3'], ['Opening…', 'Opening terminal for Codex-1']]);
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.deepEqual(names(), [['Open Terminal', 'Open terminal for Claude-3'], ['Open Terminal', 'Open terminal for Codex-1']]);
});

test('needs you: a request from another project\'s card keeps the rows busy, and its answer still lands', async () => {
  const page = needsYouPage({ ships: [agent('Codex-1', 'q')], view: 'system', projectId: 'p' });
  page.draw();
  const card = page.app.requestProjectTerminal('p');
  page.draw(); // the rows read the control; drawing them does not take it over
  assert.deepEqual(page.rows()[0], { id: 'Codex-1', text: 'Open Terminal', disabled: true, busy: 'true', note: '' });
  page.terminalOf('Codex-1').fire('click');
  page.asked[0].held.resolve({ ok: true });
  assert.deepEqual(await card, { ok: true, code: null }, 'the card\'s request was not dropped');
  assert.deepEqual(page.asked.map((a) => a.id), ['p']);
});

test('needs you: a row\'s request for an agent of another project than the card\'s is not dropped when the card draws', async () => {
  const page = needsYouPage({ ships: [agent('Codex-1', 'q')], view: 'system', projectId: 'p' });
  page.draw();
  page.terminalOf('Codex-1').fire('click');
  assert.deepEqual(page.card(), ['Open Terminal', true], 'the card waits while the row\'s request is out');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Codex-1', note: NOT_FOUND }, 'the failure is told in the row');
  page.draw();
  page.draw();
  assert.equal(page.rows()[0].note, NOT_FOUND, 'and stays there as the card and the rows draw again');
  assert.deepEqual(page.card(), ['Open Terminal', false]);
  assert.equal(page.app.projectControlPresentation('p').note, '', 'the card never shows another project\'s failure');
  assert.deepEqual(page.toasts, []);
});

test('needs you: a row\'s note goes when its agent stops needing you, and with the next request', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_BLOCKED' });
  await turns();
  assert.match(page.rows()[0].note, /found but stayed in the background/);
  page.terminalOf('Claude-3').fire('click');
  assert.equal(page.rows()[0].note, '', 'a new request clears it');
  page.asked[1].held.resolve({ ok: false, code: 'FAILED' });
  await turns();
  assert.equal(page.rows()[0].note, 'Could not open the terminal. Try again.');
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p', null));
  page.draw();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p'));
  page.draw();
  assert.equal(page.rows()[0].note, '', 'a later wait starts clean');
});

test('needs you: the page has one lasting polite live region for a row\'s failure, in the panel', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const panel = /<section[^>]*id="needs-you-panel"[\s\S]*?<\/section>/.exec(html)[0];
  const region = /<p[^>]*id="needs-you-status"[^>]*>/.exec(panel);
  assert.deepEqual([Boolean(region), / role="status"/.test(region?.[0]), / aria-live="polite"/.test(region?.[0]),
    html.split('id="needs-you-status"').length - 1], [true, true, true, 1]);
});

test('needs you: a row\'s failure is written once into the panel\'s live region; the row\'s own note is not a second one', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  const region = page.document.getElementById('needs-you-status');
  page.draw();
  assert.equal(region.textContent, '');
  page.terminalOf('Codex-1').fire('click');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  const said = [];
  const write = Object.getOwnPropertyDescriptor(region, 'textContent');
  Object.defineProperty(region, 'textContent', {
    get: () => write.value, set: (text) => { if (text !== write.value) said.push(text); write.value = text; },
  });
  page.draw(); // a ship event
  page.draw();
  const note = withClass(page.document.getElementById('needs-you-list'), 'project-control-status')[0];
  assert.deepEqual([region.textContent, said, note.textContent, note.getAttribute('role')],
    ['Codex-1 · ' + NOT_FOUND, [], NOT_FOUND, null], 'redraws leave the region as it is');
  page.terminalOf('Codex-1').fire('click');
  assert.deepEqual(said, [''], 'the next request empties it, so the same failure is told again');
});

/** A page whose row for Claude-3 (project p, shown) told a failure. */
async function rowFailed() {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')], view: 'system', projectId: 'p' });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.equal(page.rows()[0].note, NOT_FOUND);
  return page;
}

test('needs you: a request from the cockpit clears the row\'s earlier failure', async () => {
  const page = await rowFailed();
  const cockpit = page.app.requestProjectTerminal('p', 'Claude-3'); // as the cockpit's Open Terminal asks
  assert.equal(page.rows()[0].note, '', 'gone as the request starts');
  page.asked[1].held.resolve({ ok: true });
  await cockpit;
  assert.equal(page.rows()[0].note, '');
});

test('needs you: a request from the project card clears the row\'s earlier failure', async () => {
  const page = await rowFailed();
  page.draw();
  withClass(page.document.getElementById('project-card'), 'project-terminal')[0].fire('click');
  assert.deepEqual([page.asked.map((a) => a.id), page.rows()[0].note], [['Claude-3', 'p'], '']);
});

// ---------- the rows are drawn again, and keyboard focus keeps its place in them ----------

test('test page: an element knows its document without listing it, so a failing assertion does not print the document through it', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  const terminal = page.terminalOf('Claude-3');
  assert.deepEqual([terminal.ownerDocument === page.document, Object.keys(terminal).includes('ownerDocument')], [true, false]);
});

/** Where focus is: on which control of which row of the list as drawn now, or elsewhere. */
function focused(page) {
  const active = page.document.activeElement;
  for (const { id } of page.rows()) {
    if (page.terminalOf(id) === active) return 'terminal ' + id;
    if (page.followOf(id) === active) return 'follow ' + id;
  }
  return 'elsewhere';
}

test('needs you: focus on a row\'s Open Terminal stays on that row\'s new button through a redraw', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  page.terminalOf('Codex-1').focus();
  page.draw();
  assert.equal(focused(page), 'terminal Codex-1');
});

/** Two rows drawn, and Codex-1's Open Terminal pressed from the keyboard: its request is out. */
function pressed() {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  const terminal = page.terminalOf('Codex-1');
  terminal.focus();
  terminal.fire('click'); // as Enter on it does
  return page;
}

test('needs you: pressing a row\'s Open Terminal keeps focus in the row, and gives it back to the button once it is enabled', async () => {
  const page = pressed();
  assert.deepEqual([page.terminalOf('Codex-1').disabled, focused(page)], [true, 'follow Codex-1']);
  page.draw(); // a ship event while the request is out
  assert.equal(focused(page), 'follow Codex-1');
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'terminal Codex-1');
  page.draw();
  assert.equal(focused(page), 'terminal Codex-1');
});

test('needs you: a failed request ends with focus on Open Terminal, ready to try again', async () => {
  const page = pressed();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual([focused(page), page.rows()[1].note], ['terminal Codex-1', NOT_FOUND]);
});

test('needs you: focus moved during the request, to another row or out of the list, stays where it was put', async () => {
  const page = pressed();
  page.followOf('Claude-3').focus();
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'follow Claude-3');

  page.terminalOf('Codex-1').focus();
  page.terminalOf('Codex-1').fire('click');
  page.document.createElement('input').focus();
  page.asked[1].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'elsewhere', 'not pulled back into the list');
  page.followOf('Codex-1').focus(); // the viewer's own choice, after the fallback was dropped
  page.draw();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: a follow button the viewer tabs back to with no redraw between keeps focus when the request settles', async () => {
  const page = pressed();
  page.document.createElement('input').focus();
  page.followOf('Codex-1').focus();
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: a follow button the viewer chose during history keeps focus back in live', async () => {
  const page = pressed();
  page.state.playback.mode = 'replay';
  page.draw();
  page.asked[0].held.resolve({ ok: true }); // settles in history, where the button stays disabled
  await turns();
  assert.equal(focused(page), 'follow Codex-1');
  page.document.createElement('input').focus(); // to the timeline, say, and back
  page.followOf('Codex-1').focus();
  page.state.playback.mode = 'live';
  page.draw();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: a row\'s failure is dropped in history and stays gone back in live', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.equal(page.rows()[0].note, NOT_FOUND);
  page.state.playback.mode = 'replay'; // the agent still waits at the time sought
  page.draw();
  assert.deepEqual(page.rows().map(({ id, disabled, note }) => [id, disabled, note]), [['Claude-3', true, '']]);
  page.state.playback.mode = 'live';
  page.draw();
  assert.equal(page.rows()[0].note, '');
});

test('needs you: a row\'s failure that comes back after history started is a toast', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  page.state.playback.mode = 'replay';
  page.draw();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual([page.rows()[0].note, page.state.needsYouNote.text, page.toasts], ['', '', ['Claude-3 · ' + NOT_FOUND]]);
});

test('needs you: focus on a row\'s follow button stays through a ship event\'s redraw', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  page.followOf('Codex-1').focus();
  page.state.store.ships.set('Codex-1', { ...agent('Codex-1', 'q'), status: 'Gathering Resources' });
  page.app.renderChromeNow(page.app.const.CHROME.AGENTS);
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: a redraw takes no focus from outside the list, and gives none when the focused row left', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  const outside = page.document.createElement('input');
  outside.focus();
  page.draw();
  assert.equal(page.document.activeElement === outside, true);

  const left = page.terminalOf('Claude-3');
  left.focus();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p', null));
  page.draw();
  assert.deepEqual([focused(page), page.document.activeElement === left], ['elsewhere', true], 'no control of the list took it');
  assert.deepEqual(page.rows().map((r) => r.id), ['Codex-1']);
});

test('needs you: an agent whose project folder is gone gets no Open Terminal, as on the card, and Shift N asks nothing', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.state.store.projects.get('p').exists = false;
  page.draw();
  const list = page.document.getElementById('needs-you-list');
  assert.deepEqual(withClass(list, 'needs-row').map((row) => [row.dataset.shipId, withClass(row, 'needs-terminal').length]),
    [['Claude-3', 0], ['Codex-1', 1]]);
  await page.app.openShipTerminal({ id: 'Claude-3', name: 'Claude-3' }, 'toast'); // as Shift N on the first row
  assert.deepEqual([page.asked.length, page.toasts], [0, ['Claude-3 · This project or agent is unavailable.']]);
});

test('needs you: an agent that left between the draw and the click is not asked for; a toast says so', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.state.store.ships.delete('Claude-3');
  page.terminalOf('Claude-3').fire('click');
  await turns();
  assert.deepEqual([page.asked.length, page.toasts], [0, ['Claude-3 · This project or agent is unavailable.']]);
});

test('needs you: an agent that stopped needing you before the click still gets its own terminal; a failure is a toast', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p', null));
  page.terminalOf('Claude-3').fire('click');
  assert.deepEqual(page.asked.map((a) => a.id), ['Claude-3']);
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual([page.rows(), page.toasts], [[], ['Claude-3 · ' + NOT_FOUND]], 'its row has gone, so the toast tells it');
});

test('needs you: in history the control stays, disabled, and asks nothing', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.state.playback.mode = 'replay';
  page.draw();
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Claude-3', disabled: true });
  page.terminalOf('Claude-3').fire('click'); // as a click that reached it would
  await turns();
  assert.deepEqual([page.asked.length, page.rows()[0].note, page.toasts], [0, '', []]);
});

test('needs you: a request that settles after the viewer moved to another project tells its row, not the new card', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')], view: 'system', projectId: 'p' });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  Object.assign(page.state.current, { projectId: 'q' });
  page.draw();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  page.draw();
  assert.deepEqual([page.rows()[0].note, page.card()], [NOT_FOUND, ['Open Terminal', false]]);
  assert.equal(page.app.projectControlPresentation('q').note, '');
});

// ---------- the rows follow the history commands, which change what a terminal control allows ----------

const PLAYBACK = { available: true, indexing: false, minTs: 1, maxTs: 9, cursorTs: 9, playing: false, speed: 1, truncated: false };

/** Main's replay answers, held until the test gives them. */
function heldReplays(page) {
  const held = [];
  page.AU.replay = () => { held.push(deferred()); return held.at(-1).promise; };
  return held;
}

test('needs you: a history command in flight disables the rows, and its settling frees them without a ship event', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  const held = heldReplays(page);
  const command = page.app.issueReplay({ action: 'speed', speed: 10 });
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Claude-3', disabled: true, busy: 'true' }, 'disabled as it starts');
  held[0].resolve({ streamEpoch: 1, playback: { ...PLAYBACK, mode: 'live', speed: 10 } });
  await command;
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Claude-3' }, 'free again as it settles');
  assert.equal(page.drawn.agents, 1, 'the rows are drawn alone, not with the whole Fleet');
});

test('needs you: going from live to history and back leaves the rows as the mode allows', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  const held = heldReplays(page);
  const seek = page.app.issueReplay({ action: 'seek', ts: 5 });
  held[0].resolve({ streamEpoch: 1, playback: { ...PLAYBACK, mode: 'replay', cursorTs: 5 } });
  await seek;
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Claude-3', disabled: true }, 'in history: shown, disabled, not busy');
  const live = page.app.issueReplay({ action: 'live' });
  assert.equal(page.rows()[0].disabled, true, 'still disabled while the switch is out');
  held[1].resolve({ streamEpoch: 1, playback: { ...PLAYBACK, mode: 'live' } });
  await live;
  assert.deepEqual(page.rows()[0], { ...IDLE, id: 'Claude-3' }, 'live again: free');
  page.app.handleReplayState({ streamEpoch: 1, ...PLAYBACK, mode: 'replay' });
  assert.equal(page.rows()[0].disabled, true, 'a mode main pushes is drawn too');
});

test('needs you: the alarm in the top bar follows the first agent, as before', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  page.document.querySelector = (selector) => {
    assert.equal(selector, '#needs-you-list .needs-follow');
    const follow = page.followOf('Claude-3');
    return { click: () => follow.fire('click') };
  };
  page.document.getElementById('needs-you').fire('click');
  assert.deepEqual([page.followed, page.asked.length], [['Claude-3'], 0]);
});
