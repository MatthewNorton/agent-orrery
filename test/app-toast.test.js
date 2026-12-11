'use strict';

// src/renderer/app/toast.js: the toast in each of its states (nothing; shown with its time running;
// one waiting behind a modal dialog; shown and one waiting) as it is shown, runs out, is dismissed,
// and as dialogs open and close. Its time runs only when a test runs it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./support/renderer-source');
const { fakeDocument, textOf, withClass } = require('./support/fake-dom');

function page() {
  const document = fakeDocument();
  const toast = document.body.appendChild(document.getElementById('toast'));
  const timers = new Map();
  let next = 0;
  const app = { state: { unheard: new Map() }, const: { TOAST_MS: 4000 } };
  runApp(['app/toast.js'], app, {
    document, window: {},
    globals: {
      setTimeout: (fn) => { timers.set(++next, fn); return next; },
      clearTimeout: (id) => { timers.delete(id); },
    },
  });
  const dialog = () => document.body.appendChild(document.createElement('dialog'));
  return {
    app, dialog, toast,
    /** The toast's text on screen, '' when none. */
    shown: () => textOf(toast),
    /** How many toast times are running. */
    running: () => timers.size,
    /** Runs out every toast time now running. */
    expire: () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } },
  };
}

test('toast: shown with its time running, and gone when it runs out', () => {
  const t = page();
  t.app.showToast('A');
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
  t.expire();
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
});

test('toast: a newer toast replaces the one shown, with a time of its own', () => {
  const t = page();
  t.app.showToast('A');
  t.app.showToast('B');
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});

test('toast: one told behind a modal dialog waits, and shows as it closes with its time starting then', () => {
  const t = page();
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
  dialog.close();
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});

test('toast: the toast on screen running out leaves the one waiting behind a dialog, which shows once as it closes', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  assert.deepEqual([t.shown(), t.running()], ['A', 1], 'A stays, its time running');
  t.expire();
  assert.deepEqual([t.shown(), t.running()], ['', 0], 'A ran out');
  dialog.close();
  assert.deepEqual([t.shown(), t.running()], ['B', 1], 'B, with its own time');
  dialog.showModal();
  dialog.close();
  assert.equal(t.shown(), 'B', 'shown once: a later close brings nothing back');
});

test('toast: a dialog closing replaces the toast on screen with the one waiting, and only its time runs', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  t.app.showToast('C');
  dialog.close();
  assert.deepEqual([t.shown(), t.running()], ['C', 1]);
});

test('toast: the viewer\'s dismissal takes the toast on screen and the one waiting', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  assert.equal(t.app.dismissToast(), true);
  dialog.close();
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
  assert.equal(t.app.dismissToast(), false, 'nothing left to dismiss');
});

test('toast: one waiting while a second dialog opens as the first closes waits for the second', () => {
  const t = page();
  const first = t.dialog(), second = t.dialog();
  first.showModal();
  t.app.showToast('B');
  second.showModal();
  first.close();
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
  second.close();
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});

test('toast: a dialog opened over the toast on screen leaves it and its time running', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
  dialog.close();
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
});

test('toast: its action button dismisses it and runs the action', () => {
  const t = page();
  const ran = [];
  t.app.showToast('Fleet hidden', { action: { label: 'Undo', run: () => ran.push('undo') } });
  withClass(t.toast, 'btn')[0].fire('click');
  assert.deepEqual([t.shown(), t.running(), ran], ['', 0, ['undo']]);
});

test('toast: shown with one waiting while a second dialog opens as the first closes: both stay until the second closes', () => {
  const t = page();
  t.app.showToast('A');
  const first = t.dialog(), second = t.dialog();
  first.showModal();
  t.app.showToast('B');
  second.showModal();
  first.close();
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
  second.close();
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});
