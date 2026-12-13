'use strict';

// src/renderer/app/chrome-hud.js: where a Needs you row's failure is told: under the row and in the
// panel's live region while the rows are on screen in live, otherwise in a toast or the cockpit;
// and what each of these, and the project card's region, says behind a modal dialog (app/toast.js).
// app-chrome-hud.test.js has the rest of the panel.

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');
const { spyText, withClass } = require('./support/fake-dom');

test('needs you: the page has one lasting polite live region for a row\'s failure, in the panel', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const panel = /<section[^>]*id="needs-you-panel"[\s\S]*?<\/section>/.exec(html)[0];
  const region = /<p[^>]*id="needs-you-status"[^>]*>/.exec(panel);
  assert.deepEqual([Boolean(region), / role="status"/.test(region?.[0]), / aria-live="polite"/.test(region?.[0]),
    html.split('id="needs-you-status"').length - 1], [true, true, true, 1]);
});

test('needs you: a row\'s failure is written once into the panel\'s live region; the row\'s own note is not a second one, but describes its terminal button', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  const region = page.document.getElementById('needs-you-status');
  page.draw();
  assert.equal(region.textContent, '');
  page.terminalOf('Codex-1').fire('click');
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  // Every write, the same text included.
  const said = spyText(region);
  page.draw(); // a ship event
  page.draw();
  const note = withClass(page.document.getElementById('needs-you-list'), 'project-control-status')[0];
  assert.deepEqual([region.textContent, said, note.textContent, note.getAttribute('role'), note.getAttribute('aria-hidden')],
    ['Codex-1 · ' + NOT_FOUND, [], NOT_FOUND, null, 'true'], 'redraws do not write the region; the note is not a second copy for screen readers');
  assert.match(note.id, /^needs-you-note-/);
  assert.deepEqual([page.terminalOf('Codex-1').getAttribute('aria-describedby'), page.terminalOf('Claude-3').getAttribute('aria-describedby')],
    [note.id, null], 'a screen reader that missed it finds it on the button');
  page.terminalOf('Codex-1').fire('click');
  page.draw();
  assert.equal(page.terminalOf('Codex-1').getAttribute('aria-describedby'), null, 'gone with the note');
  page.asked[1].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual(said, ['', 'Codex-1 · ' + NOT_FOUND], 'the next request empties it, and the same failure is written again');
});

test('needs you: a row\'s note id is valid and its own for any ship id: spaces, colons, half a surrogate pair', async () => {
  const ids = ['ship:codex:a b', 'ship:codex:a%20b', 'drone:\ud800', 'drone:d800'];
  const page = needsYouPage({ ships: ids.map((id) => agent(id, 'q')) });
  page.draw();
  const notes = [];
  for (const [n, id] of ids.entries()) {
    page.terminalOf(id).fire('click');
    page.asked[n].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
    await turns();
    page.draw();
    notes.push(page.terminalOf(id).getAttribute('aria-describedby'));
  }
  for (const id of notes) assert.match(id, /^needs-you-note-[0-9a-f]+(-[0-9a-f]+)*$/);
  assert.equal(new Set(notes).size, ids.length);
});

test('needs you: a row\'s failure that comes back behind a modal dialog is drawn under the row, and said once the dialog closes', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  const dialog = page.document.body.appendChild(page.document.createElement('dialog'));
  const region = page.document.getElementById('needs-you-status');
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  dialog.showModal(); // Settings, say
  // Every write, the same text included.
  const said = spyText(region);
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  page.draw(); // a ship event while it is open
  assert.deepEqual([page.rows()[0].note, said, page.toasts], [NOT_FOUND, [], []], 'the region is hidden behind it: not written');
  dialog.close();
  page.document.runTasks();
  assert.deepEqual(said, ['Claude-3 · ' + NOT_FOUND], 'written as the dialog closes, with no ship event');
  page.draw();
  assert.equal(said.length, 1, 'and once');
});

/** A page with Claude-3 waiting, Shift N pressed, and a modal dialog opened before main answers. */
async function shiftNUnderModal() {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  const dialog = page.document.body.appendChild(page.document.createElement('dialog'));
  page.draw();
  const pressed = page.app.openFirstNeedsYouTerminal();
  dialog.showModal(); // Ctrl+, opens Settings
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await pressed;
  return { page, dialog };
}

test('needs you: Shift N\'s failure that comes back behind a modal dialog is shown once the dialog closes', async () => {
  const { page, dialog } = await shiftNUnderModal();
  assert.deepEqual(page.toasts, [], 'not shown behind it, where it would be neither heard nor kept');
  dialog.close();
  page.document.runTasks();
  page.draw();
  assert.deepEqual(page.toasts, ['Claude-3 · ' + NOT_FOUND], 'shown as it closes, once');
});

test('needs you: a toast that a newer one replaces behind a modal dialog does not come back when it closes', async () => {
  const { page, dialog } = await shiftNUnderModal();
  page.app.showToast('Every run now starts with this layout');
  dialog.close();
  page.document.runTasks();
  assert.deepEqual(page.toasts, ['Every run now starts with this layout']);
});

test('needs you: a toast dismissed behind a modal dialog does not come back when it closes', async () => {
  const { page, dialog } = await shiftNUnderModal();
  page.app.dismissToast();
  dialog.close();
  page.document.runTasks();
  assert.deepEqual(page.toasts, []);
});

test('project card: its status is said once in the card\'s lasting region, and behind a modal dialog as the dialog closes', async () => {
  const page = needsYouPage({ view: 'system', projectId: 'p' });
  const dialog = page.document.body.appendChild(page.document.createElement('dialog'));
  const region = page.document.getElementById('project-card-status');
  // Every write, the same text included.
  const said = spyText(region);
  page.draw();
  withClass(page.document.getElementById('project-card'), 'project-terminal')[0].fire('click');
  page.draw(); // the card is drawn afresh: the region is not
  dialog.showModal();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  page.draw();
  assert.deepEqual(said, ['Opening terminal…'], 'not written behind the dialog');
  dialog.close();
  page.document.runTasks();
  page.draw();
  assert.deepEqual(said, ['Opening terminal…', NOT_FOUND], 'written as it closes, once');
});

test('project card: a request out from a Needs you row shows on the card and is not said in its region, where it would sound like a refusal', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')], view: 'system', projectId: 'p' });
  const region = page.document.getElementById('project-card-status');
  page.draw();
  // Every write, the same text included.
  const said = spyText(region);
  page.terminalOf('Claude-3').fire('click');
  page.draw();
  const [status] = withClass(page.document.getElementById('project-card'), 'project-control-status');
  assert.deepEqual([status.textContent, said], ['A terminal request is already in progress.', []]);
  page.asked[0].held.resolve({ ok: true });
  await turns();
  page.draw();
  assert.deepEqual(said, [], 'the viewer hears nothing of it from the card');
});

test('project card: a refused forget\'s note stays said while a row\'s request for another project is out, and is not said again after', async () => {
  const page = needsYouPage({ ships: [agent('Codex-1', 'q')], view: 'system', projectId: 'p' });
  const region = page.document.getElementById('project-card-status');
  page.state.projectForget = { projectId: 'p', pending: false, note: 'This project is already gone.' };
  page.draw();
  assert.equal(region.textContent, 'This project is already gone.');
  // Every write, the same text included.
  const said = spyText(region);
  page.terminalOf('Codex-1').fire('click');
  page.draw();
  page.asked[0].held.resolve({ ok: true });
  await turns();
  page.draw();
  assert.deepEqual([region.textContent, said], ['This project is already gone.', []]);
});

test('project card: its live region is the card\'s last child, the same element each draw, never taken out or put back', () => {
  const page = needsYouPage({ view: 'system', projectId: 'p' });
  page.draw();
  const card = page.document.getElementById('project-card');
  const region = page.document.getElementById('project-card-status');
  // Every call that would take the region out or put it in, by name.
  const moved = [];
  for (const name of ['append', 'appendChild', 'insertBefore', 'removeChild', 'replaceChild']) {
    const real = card[name];
    card[name] = (...nodes) => { if (nodes.slice(0, name === 'insertBefore' ? 1 : 2).includes(region)) moved.push(name); return real(...nodes); };
  }
  page.draw();
  page.draw(); // a ship event
  const children = card.childNodes;
  assert.deepEqual([moved, children.length > 1, children[children.length - 1] === region, page.document.getElementById('project-card-status') === region],
    [[], true, true, true]);
});

test('project card: its visible status is hidden from screen readers, the region its one copy, and still the terminal button\'s description', () => {
  const page = needsYouPage({ view: 'system', projectId: 'p' });
  page.draw();
  const card = page.document.getElementById('project-card');
  const [status] = withClass(card, 'project-control-status'), [terminal] = withClass(card, 'project-terminal');
  assert.deepEqual([status.id, status.getAttribute('aria-hidden'), page.document.getElementById('project-card-status').getAttribute('aria-hidden'),
    terminal.getAttribute('aria-describedby')], ['project-control-status', 'true', null, 'project-control-status']);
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

// The Needs you rows off screen: the module folded, or the left rail folded. The panels menu cannot hide them.
const HIDERS = [['needs-you-panel', 'is-collapsed'], ['rail-left', 'is-collapsed']];

for (const [id, cls] of HIDERS) {
  test(`needs you: a row's failure that comes back while ${id} is ${cls} is a toast, and no note waits for its return`, async () => {
    const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
    page.draw();
    page.terminalOf('Claude-3').fire('click');
    page.document.getElementById(id).classList.add(cls);
    page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
    await turns();
    const region = page.document.getElementById('needs-you-status');
    assert.deepEqual([page.toasts, page.state.needsYouNote.text, region.textContent], [['Claude-3 · ' + NOT_FOUND], '', '']);
    page.document.getElementById(id).classList.remove(cls);
    page.draw();
    assert.deepEqual([page.rows()[0].note, region.textContent], ['', ''], 'told once, in the toast');
  });
}

/** Two rows waiting, Codex-1's Open Terminal pressed, then the cockpit opened on `followed` while the request is out. */
async function failedUnderCockpit(followed) {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  page.draw();
  page.terminalOf('Codex-1').fire('click');
  page.followOf(followed).fire('click');
  await turns();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  const cockpit = page.document.getElementById('agent-focus-action-status').textContent;
  return { page, cockpit, note: page.state.needsYouNote.text, region: page.document.getElementById('needs-you-status').textContent };
}

test('needs you: a row\'s failure that comes back while the cockpit follows another agent is a toast: the rail is faded out', async () => {
  const { page, note, region } = await failedUnderCockpit('Claude-3');
  assert.deepEqual([page.toasts, note, region], [['Codex-1 · ' + NOT_FOUND], '', '']);
});

test('needs you: a row\'s failure that comes back while the inert rail is still fading out is a toast', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p')] });
  page.draw();
  page.terminalOf('Claude-3').fire('click');
  page.document.getElementById('rail-left').inert = true; // the fade's first frame: not at opacity 0 yet
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  assert.deepEqual([page.toasts, page.state.needsYouNote.text], [['Claude-3 · ' + NOT_FOUND], '']);
});

test('needs you: a row\'s failure that comes back while the cockpit follows the same agent is told once, in the cockpit', async () => {
  const { page, cockpit, note, region } = await failedUnderCockpit('Codex-1');
  assert.deepEqual([cockpit, page.toasts, note, region], [NOT_FOUND, [], '', '']);
});

test('needs you: Shift N\'s failure for the agent the cockpit follows is told once, in the cockpit', async () => {
  const page = needsYouPage({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q', 'question')] });
  page.draw();
  page.followOf('Codex-1').fire('click'); // the first agent that needs you
  await turns();
  const pressed = page.app.openFirstNeedsYouTerminal();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await pressed;
  assert.deepEqual([page.asked.map((a) => a.id), page.document.getElementById('agent-focus-action-status').textContent, page.toasts],
    [['Codex-1'], NOT_FOUND, []]);
});
