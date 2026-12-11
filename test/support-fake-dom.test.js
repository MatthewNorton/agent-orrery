'use strict';

// test/support/fake-dom.js: the focus the fake page keeps, which the Needs you tests lean on, as
// Chromium keeps it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeDocument, fakeElement } = require('./support/fake-dom');

/** A page with a row holding a button, and an input beside it; every focus event recorded. */
function page() {
  const document = fakeDocument();
  const row = document.body.appendChild(document.createElement('div'));
  const button = Object.assign(row.appendChild(document.createElement('button')), { id: 'button' });
  const input = Object.assign(document.body.appendChild(document.createElement('input')), { id: 'input' });
  const heard = [];
  const name = (node) => (node ? node.id || node.nodeName : null);
  for (const type of ['focusin', 'focusout']) {
    document.addEventListener(type, (event) => heard.push([type, name(event.target), name(event.relatedTarget)]));
  }
  for (const type of ['focus', 'blur']) document.defaultView.addEventListener(type, () => heard.push(['window ' + type]));
  return { document, row, button, input, heard };
}

test('fake page: focus in a removed element falls back to the body, with focusout, and the next focus comes from nowhere', () => {
  const { document, row, button, input, heard } = page();
  button.focus();
  document.body.removeChild(row);
  assert.equal(document.activeElement === document.body, true);
  input.focus();
  assert.deepEqual(heard, [['focusin', 'button', null], ['focusout', 'button', null], ['focusin', 'input', null]]);
});

test('fake page: a move sends focusout from the element that had focus, then focusin, each naming the other', () => {
  const { button, input, heard } = page();
  button.focus();
  input.focus();
  assert.deepEqual(heard, [['focusin', 'button', null], ['focusout', 'button', 'input'], ['focusin', 'input', 'button']]);
});

test('fake page: removing a node that is not a child throws, as a browser does, and leaves the children and focus alone', () => {
  const { document, row, button, input } = page();
  input.focus();
  assert.throws(() => row.removeChild(input), /not a child/);
  assert.deepEqual([row.children.length, button.parentNode === row, document.activeElement === input], [1, true, true]);
});

test('fake page: a dialog is dialog:modal from showModal() to close(), whose close event only capture listeners above it hear', () => {
  const { document } = page();
  const dialog = document.body.appendChild(document.createElement('dialog'));
  const heard = [];
  document.addEventListener('close', () => heard.push('capture'), true);
  document.addEventListener('close', () => heard.push('bubble'));
  dialog.addEventListener('close', () => heard.push('target'));
  dialog.showModal();
  const shown = document.querySelector('dialog:modal') === dialog;
  dialog.close();
  assert.deepEqual([shown, document.querySelector('dialog:modal'), dialog.open, heard], [true, null, false, ['capture', 'target']]);
});

test('fake page: given ids, getElementById finds an element placed under the body past a text child', () => {
  const document = fakeDocument([]);
  const box = document.body.appendChild(document.createElement('div'));
  box.appendChild('a key hint');
  const placed = Object.assign(box.appendChild(document.createElement('p')), { id: 'placed' });
  assert.deepEqual([document.getElementById('placed') === placed, document.getElementById('missing')], [true, null]);
});

test('fake page: a selector the fake does not know throws, even where there is nothing to search', () => {
  assert.throws(() => fakeElement('div').querySelector('.x'), /fake selectors are/);
});

test('fake page: blur() sends focus to the body, with focusout and no focusin', () => {
  const { document, button, heard } = page();
  button.focus();
  button.blur();
  assert.deepEqual([document.activeElement === document.body, heard],
    [true, [['focusin', 'button', null], ['focusout', 'button', null]]]);
});

test('fake page: the window going away and back sends its blur and focus, around the focused element\'s', () => {
  const { document, button, input, heard } = page();
  button.focus();
  document.defaultView.blur();
  input.focus(); // moves with no event while the window is away
  document.defaultView.focus();
  assert.deepEqual([document.hasFocus(), heard], [true, [
    ['focusin', 'button', null], ['focusout', 'button', null], ['window blur'], ['window focus'], ['focusin', 'input', null],
  ]]);
});
