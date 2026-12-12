'use strict';

// src/renderer/app/keys.js: Shift N, the terminal of the first agent that needs you, from the
// document's key handler, in the Settings list and in the first Needs you row's title.

const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');
const { fakeElement, withClass, textOf } = require('./support/fake-dom');

class Element {}
class HTMLElement extends Element {}
const GLOBALS = {
  navigator: { platform: 'Win32' }, Element, HTMLElement,
  HTMLTextAreaElement: class extends HTMLElement {}, HTMLSelectElement: class extends HTMLElement {}, HTMLInputElement: class extends HTMLElement {},
};

function keysPage(ships) {
  const page = needsYouPage({
    ships, files: ['panel-layout.js', 'shortcuts.js', 'app/keys.js'], globals: GLOBALS,
    more: { state: { projectSettings: { open: false }, projectSearch: {} } },
  });
  Object.assign(page.app.const, { SINGLE_KEYS_STORAGE_KEY: 'single-keys' });
  page.document.documentElement = fakeElement('html');
  page.app.wireKeys();
  /** A keydown on the page, Shift held unless `shiftKey` says otherwise. */
  page.press = (key, mods = {}) => page.document.fire('keydown', {
    key, shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, target: null, defaultPrevented: false, ...mods,
  });
  return page;
}

test('keys: Shift N asks for the terminal of the first agent that needs you, in the panel\'s order', async () => {
  // The store holds the permission first; the panel puts the question first.
  const page = keysPage([agent('Calm', 'p', null), agent('Claude-3', 'p'), agent('Codex-1', 'q', 'question')]);
  const pressed = page.press('N');
  await turns();
  assert.deepEqual([pressed.prevented, page.asked.map((a) => a.id), page.followed], [1, ['Codex-1'], []]);
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_BLOCKED' });
  await turns();
  assert.deepEqual(page.toasts, ['Codex-1 · The agent’s terminal was found but stayed in the background. Switch to it from the taskbar.']);
});

test('keys: Shift N with no agent waiting, or in history, says so and asks nothing', async () => {
  const page = keysPage([agent('Calm', 'p', null)]);
  page.press('N');
  await turns();
  page.state.store.ships.set('Claude-3', agent('Claude-3', 'p'));
  page.state.playback.mode = 'replay';
  page.press('N');
  await turns();
  assert.deepEqual([page.asked.length, page.toasts],
    [0, ['No agent needs you right now', 'Claude-3 · Return to LIVE to open a terminal.']]);
});

test('keys: Shift N pressed while a request is out asks nothing more', async () => {
  const page = keysPage([agent('Claude-3', 'p'), agent('Codex-1', 'q')]);
  page.press('N');
  await turns();
  page.press('N');
  await turns();
  assert.deepEqual([page.asked.map((a) => a.id), page.toasts], [['Claude-3'], ['Claude-3 · Opening terminal…']]);
  page.asked[0].held.resolve({ ok: true });
  await turns();
  assert.deepEqual(page.toasts, ['Claude-3 · Opening terminal…'], 'success is the terminal in front, not a toast');
});

test('keys: Shift N waits while single keys are off or Settings is open', async () => {
  const page = keysPage([agent('Claude-3', 'p')]);
  page.state.projectSettings.open = true;
  page.press('N');
  page.state.projectSettings.open = false;
  page.document.getElementById('single-keys').fire('click');
  page.press('N');
  await turns();
  assert.deepEqual(page.asked, []);
  page.document.getElementById('single-keys').fire('click');
  page.press('N');
  await turns();
  assert.deepEqual(page.asked.map((a) => a.id), ['Claude-3']);
});

test('keys: Settings lists Shift N, and the first row\'s title names it while single keys are on, drawn anew each switch', () => {
  const page = keysPage([agent('Claude-3', 'p'), agent('Codex-1', 'q')]);
  const rows = withClass(page.document.getElementById('key-list'), 'key-row').map(textOf);
  assert.ok(rows.includes('Open the terminal of the first agent that needs youShiftN'), rows.join(' | '));
  page.draw();
  const first = page.terminalOf('Claude-3');
  assert.deepEqual([first.title, first.getAttribute('aria-keyshortcuts')], ['Open terminal for Claude-3 (Shift N)', 'Shift+N']);
  page.document.getElementById('single-keys').fire('click'); // off: the rows are drawn again
  const off = page.terminalOf('Claude-3');
  assert.deepEqual([off === first, off.title, off.getAttribute('aria-keyshortcuts')], [false, 'Open terminal for Claude-3', null]);
  page.document.getElementById('single-keys').fire('click'); // on again
  const on = page.terminalOf('Claude-3');
  assert.deepEqual([on === off, on.title, on.getAttribute('aria-keyshortcuts')], [false, 'Open terminal for Claude-3 (Shift N)', 'Shift+N']);
});

test('keys: Escape behind Settings is the dialog\'s, so a toast waiting there is not dismissed and shows as it closes', async () => {
  const page = keysPage([agent('Claude-3', 'p')]);
  Object.assign(page.app, { closePanelsMenu: () => false, setFeedExpanded: () => false });
  const dialog = page.document.body.appendChild(page.document.createElement('dialog'));
  page.press('N');
  await turns();
  dialog.showModal(); // Settings
  page.state.projectSettings.open = true;
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await turns();
  const pressed = page.press('Escape', { shiftKey: false });
  assert.deepEqual([pressed.prevented, page.toasts], [0, []], 'left to the dialog, whose cancel closes it');
  page.state.projectSettings.open = false;
  dialog.close();
  page.document.runTasks();
  assert.deepEqual(page.toasts, ['Claude-3 · ' + NOT_FOUND]);
  const after = page.press('Escape', { shiftKey: false });
  assert.deepEqual([after.prevented, textOf(page.document.getElementById('toast'))], [1, ''], 'the next Escape dismisses it');
});
