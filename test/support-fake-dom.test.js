'use strict';

// test/support/fake-dom.js: the focus the fake page keeps, which the Needs you tests lean on, as
// Chromium keeps it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeDocument, fakeElement, fakeTimers } = require('./support/fake-dom');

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

test('fake page: a dialog is dialog:modal from showModal() to close(), whose close event is a task only capture listeners above it hear', () => {
  const { document } = page();
  const dialog = document.body.appendChild(document.createElement('dialog'));
  const second = document.body.appendChild(document.createElement('dialog'));
  const heard = [];
  document.addEventListener('close', () => heard.push(['capture', document.querySelector('dialog:modal') === second]), true);
  document.addEventListener('close', () => heard.push(['bubble']));
  dialog.addEventListener('close', () => heard.push(['target']));
  dialog.showModal();
  const shown = document.querySelector('dialog:modal') === dialog;
  dialog.close();
  second.showModal(); // as Go to hands over to Settings
  assert.deepEqual([shown, dialog.open, heard], [true, false, []], 'closed at once; the event waits for its task');
  document.runTasks();
  assert.deepEqual(heard, [['capture', true], ['target']], 'sent after the second dialog is modal');
});

test('fake page: a 0 ms timer is a task after those queued before it; a longer one waits for expire()', () => {
  const { document } = page();
  const timers = fakeTimers(document);
  const ran = [];
  document.queueTask(() => { ran.push('task'); timers.setTimeout(() => ran.push('queued by the task'), 0); });
  timers.setTimeout(() => ran.push('0 ms'), 0);
  timers.setTimeout(() => ran.push('later'), 4000);
  timers.clearTimeout(timers.setTimeout(() => ran.push('cleared'), 0));
  document.runTasks();
  assert.deepEqual([ran, timers.running()], [['task', '0 ms', 'queued by the task'], 1]);
  timers.expire();
  assert.deepEqual([ran.at(-1), timers.running()], ['later', 0]);
});

test('fake page: given ids, getElementById finds an element placed under the body past a text child', () => {
  const document = fakeDocument([]);
  const box = document.body.appendChild(document.createElement('div'));
  box.appendChild('a key hint');
  const placed = Object.assign(box.appendChild(document.createElement('p')), { id: 'placed' });
  assert.deepEqual([document.getElementById('placed') === placed, document.getElementById('missing')], [true, null]);
});

test('fake page: a selector the fake does not know throws, even where there is nothing to search', () => {
  assert.throws(() => fakeElement('div').querySelector('div.x'), /fake selectors are/);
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

/** A row as the Needs you panel draws one: a button with a listener and a title, text in a span, a tint. */
function row(document, onClick = () => {}) {
  const el = document.createElement('div');
  el.className = 'needs-row';
  el.dataset.shipId = 's';
  el.style.setProperty('--tint', '#fff');
  const button = el.appendChild(document.createElement('button'));
  Object.assign(button, { textContent: 'Open Terminal', title: 'Open terminal for s', disabled: false });
  button.setAttribute('aria-label', 'Open terminal for s');
  button.addEventListener('click', onClick);
  const wait = el.appendChild(document.createElement('span'));
  wait.className = 'needs-wait';
  wait.textContent = '2m';
  return el;
}

test('fake page: isEqualNode compares what a browser compares, and not listeners', () => {
  const document = fakeDocument();
  const base = row(document);
  const changes = {
    'a listener only': () => {},
    'disabled': (el) => { el.children[0].disabled = true; },
    'title': (el) => { el.children[0].title = 'Open terminal for s (Shift N)'; },
    'an attribute': (el) => { el.children[0].setAttribute('aria-describedby', 'note'); },
    'id': (el) => { el.children[0].id = 'x'; },
    'class': (el) => { el.className = 'needs-row new'; },
    'dataset': (el) => { el.dataset.shipId = 't'; },
    'a style custom property': (el) => { el.style.setProperty('--tint', '#000'); },
    'hidden': (el) => { el.hidden = true; },
    'text': (el) => { el.children[1].textContent = '3m'; },
    'children in order': (el) => { el.appendChild(el.children[0]); },
    'a child more': (el) => { el.appendChild(document.createElement('div')); },
    // As a browser reflects them, false is the attribute never set.
    'hidden set to false': (el) => { el.hidden = false; },
    'disabled never set': (el) => { delete el.children[0].disabled; },
    'inert set to false': (el) => { el.inert = false; },
  };
  const same = new Set(['a listener only', 'hidden set to false', 'disabled never set', 'inert set to false']);
  const equal = Object.entries(changes).map(([name, change]) => {
    const other = row(document, () => {});
    change(other);
    return [name, base.isEqualNode(other)];
  });
  assert.deepEqual(equal, Object.keys(changes).map((name) => [name, same.has(name)]));
});

test('fake page: querySelector finds an element by its class', () => {
  const document = fakeDocument();
  const el = row(document);
  assert.deepEqual([el.querySelector('.needs-wait').textContent, el.querySelector('.missing')], ['2m', null]);
});
