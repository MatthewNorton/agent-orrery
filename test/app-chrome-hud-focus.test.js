'use strict';

// src/renderer/app/chrome-hud.js: keyboard focus in the Needs you rows, and which rows a redraw keeps
// or draws anew; app-chrome-hud.test.js has the rest of the panel.

const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');
const { withClass } = require('./support/fake-dom');

test('test page: an element knows its document, its parent and the window without listing them, so a failing assertion does not print the page through it', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  const terminal = page.terminalOf('Claude-3');
  const listed = (object, key) => Object.keys(object).includes(key);
  assert.deepEqual([terminal.ownerDocument === page.document, Boolean(terminal.parentNode), page.document.defaultView === page.window],
    [true, true, true]);
  assert.deepEqual([listed(terminal, 'ownerDocument'), listed(terminal, 'parentNode'), listed(page.document, 'defaultView')],
    [false, false, false]);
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

/** An element outside the list, on the page, to move focus to. */
const outside = (page) => page.document.body.appendChild(page.document.createElement('input'));

test('needs you: the window going away and back during the request is not a move: focus still returns to Open Terminal', async () => {
  const page = pressed();
  page.window.blur();
  page.draw(); // a ship event while away
  page.window.focus();
  assert.deepEqual([focused(page), page.state.windowFocusReturn], ['follow Codex-1', null]);
  page.draw(); // and another as it comes back
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.equal(focused(page), 'terminal Codex-1');
});

test('needs you: focus sent to the page and tabbed back to the same follow button is a move: it stays there', async () => {
  const page = pressed();
  page.followOf('Codex-1').blur(); // a click on blank space
  page.followOf('Codex-1').focus(); // Tab: focusin with no relatedTarget, as from the window
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: the window coming back to focus outside the list leaves no mark to excuse the next move', async () => {
  const page = pressed();
  page.followOf('Codex-1').blur();
  page.window.blur();
  page.window.focus(); // to the page: no focusin follows
  assert.equal(page.state.windowFocusReturn, null);
  page.followOf('Codex-1').focus();
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: focus moved during the request, to another row or out of the list, stays where it was put', async () => {
  const page = pressed();
  page.followOf('Claude-3').focus();
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'follow Claude-3');

  page.terminalOf('Codex-1').focus();
  page.terminalOf('Codex-1').fire('click');
  outside(page).focus();
  page.asked[1].held.resolve({ ok: true });
  await turns();
  assert.equal(focused(page), 'elsewhere', 'not pulled back into the list');
  page.followOf('Codex-1').focus(); // the viewer's own choice, after the fallback was dropped
  page.draw();
  assert.equal(focused(page), 'follow Codex-1');
});

test('needs you: a follow button the viewer tabs back to with no redraw between keeps focus when the request settles', async () => {
  const page = pressed();
  outside(page).focus();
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
  outside(page).focus(); // to the timeline, say, and back
  page.followOf('Codex-1').focus();
  page.state.playback.mode = 'live';
  page.draw();
  assert.equal(focused(page), 'follow Codex-1');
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
  const input = outside(page);
  input.focus();
  page.draw();
  assert.equal(page.document.activeElement === input, true);

  page.terminalOf('Claude-3').focus();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p', null));
  page.draw();
  assert.deepEqual([focused(page), page.document.activeElement === page.document.body], ['elsewhere', true],
    'no control of the list took it: focus went to the page with its row');
  assert.deepEqual(page.rows().map((r) => r.id), ['Codex-1']);
});

/** The class of every element `focus()` is called on from now on, of those the page makes after this. */
function focusCalls(page) {
  const calls = [];
  const make = page.document.createElement;
  page.document.createElement = (tag) => {
    const el = make(tag);
    const focus = el.focus;
    el.focus = (...args) => { calls.push(el.className); return focus(...args); };
    return el;
  };
  return calls;
}

test('needs you: a ship event for an agent that is not waiting keeps the rows, and the focused button, as they are', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q'), agent('Calm', 'p', null)] });
  const calls = focusCalls(page);
  page.draw();
  const terminal = page.terminalOf('Codex-1');
  terminal.focus();
  calls.length = 0;
  page.state.store.ships.set('Calm', { ...agent('Calm', 'p', null), status: 'Gathering Resources' });
  page.draw();
  assert.deepEqual([page.terminalOf('Codex-1') === terminal, page.document.activeElement === terminal, calls], [true, true, []]);
});

test('needs you: a new wait time is written into the row in place, which keeps its focus', () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  const terminal = page.terminalOf('Claude-3');
  terminal.focus();
  const wait = () => withClass(page.terminalOf('Claude-3').parentNode.parentNode, 'needs-wait')[0].textContent;
  const before = wait();
  page.state.store.ships.get('Claude-3').attentionSince = Date.now() - 120000;
  page.draw();
  assert.deepEqual([page.terminalOf('Claude-3') === terminal, page.document.activeElement === terminal, wait() === before],
    [true, true, false]);
});

test('needs you: a row whose Open Terminal changes is drawn anew each time, and focus goes back to it as before', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  const idle = page.terminalOf('Codex-1');
  idle.focus();
  idle.fire('click');
  const pending = page.terminalOf('Codex-1');
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.deepEqual([pending === idle, page.terminalOf('Codex-1') === pending, focused(page)], [false, false, 'terminal Codex-1']);
});

test('needs you: when the first row leaves, the next is drawn anew as first, its title naming the key, and keeps focus', () => {
  const titleWithKeyOnce = (el, label) => { el.title = label + ' (Shift N)'; };
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')], more: { app: { titleWithKeyOnce } } });
  page.draw();
  const second = page.terminalOf('Codex-1');
  second.focus();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p', null));
  page.draw();
  const first = page.terminalOf('Codex-1');
  assert.deepEqual([first === second, first.title, focused(page), page.rows().map((r) => r.id)],
    [false, 'Open terminal for Codex-1 (Shift N)', 'terminal Codex-1', ['Codex-1']]);
});

test('needs you: a row is drawn anew as its failure note comes and goes, its button described by the note only while it shows', async () => {
  const page = needsYouPage({ ships: [agent('Codex-1', 'q')] });
  page.draw();
  page.terminalOf('Codex-1').fire('click');
  const pending = page.terminalOf('Codex-1');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  const noted = page.terminalOf('Codex-1');
  noted.fire('click'); // the next request drops the note
  const cleared = page.terminalOf('Codex-1');
  const note = withClass(noted.parentNode, 'project-control-status')[0];
  assert.deepEqual([noted === pending, noted.getAttribute('aria-describedby') === note.id, cleared === noted, cleared.getAttribute('aria-describedby')],
    [false, true, false, null]);
});
