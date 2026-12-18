'use strict';

// src/renderer/app/toast.js: the toast in each of its states (nothing; shown with its time running;
// one waiting behind a modal dialog; shown and one waiting) as it is shown, runs out, is dismissed,
// and as dialogs open and close. Its time runs only when a test runs it, and a dialog's close event
// comes when the test runs the page's tasks, as in Chromium.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readRenderer, rendererSource, runApp } = require('./support/renderer-source');
const { fakeDocument, fakeTimers, spyText, textOf, withClass } = require('./support/fake-dom');

function page() {
  const document = fakeDocument();
  const toast = document.body.appendChild(document.getElementById('toast'));
  const timers = fakeTimers(document);
  const app = { state: { unheard: new Map() }, const: { TOAST_MS: 4000 } };
  runApp(['app/toast.js'], app, { document, window: {}, globals: timers });
  const dialog = () => document.body.appendChild(document.createElement('dialog'));
  return {
    app, dialog, document, toast,
    /** The toast's text on screen, '' when none. */
    shown: () => textOf(toast),
    /** How many toast times are running. */
    running: timers.running,
    /** Runs out every toast time now running. */
    expire: timers.expire,
    /** Closes `dialog` and runs what that queued: its close event, as Chromium sends it. */
    close: (dialog) => { dialog.close(); document.runTasks(); },
  };
}

test('live regions: a page without the region says nothing, now or behind a dialog, and the close after runs clean', () => {
  const t = page();
  const region = t.document.body.appendChild(t.document.createElement('p'));
  t.app.sayInRegion(null, 'x');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.sayInRegion(null, 'x');
  t.app.sayInRegion(region, 'y');
  assert.deepEqual([t.app.state.unheard.has(null), t.app.state.unheard.size], [false, 1]);
  t.close(dialog);
  assert.deepEqual([region.textContent, t.app.state.unheard.size], ['y', 0]);
});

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
  t.close(dialog);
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
  t.close(dialog);
  assert.deepEqual([t.shown(), t.running()], ['B', 1], 'B, with its own time');
  dialog.showModal();
  t.close(dialog);
  assert.equal(t.shown(), 'B', 'shown once: a later close brings nothing back');
});

test('toast: a dialog closing replaces the toast on screen with the one waiting, and only its time runs', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  t.app.showToast('C');
  t.close(dialog);
  assert.deepEqual([t.shown(), t.running()], ['C', 1]);
});

test('toast: the viewer\'s dismissal takes the toast on screen and the one waiting', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  assert.equal(t.app.dismissToast(), true);
  t.close(dialog);
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
  assert.equal(t.app.dismissToast(), false, 'nothing left to dismiss');
});

// The app's order when one dialog hands over to another (Go to to Settings, app/project/settings.js):
// the first closes, then the second opens, and only then does the first's close event come.
test('toast: one waiting while a second dialog opens as the first closes waits for the second', () => {
  const t = page();
  const first = t.dialog(), second = t.dialog();
  first.showModal();
  t.app.showToast('B');
  first.close();
  second.showModal();
  t.document.runTasks();
  assert.deepEqual([t.shown(), t.running()], ['', 0]);
  t.close(second);
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});

test('toast: dismissed after its dialog\'s close event, before what waited is written, it does not come', () => {
  const t = page();
  const dialog = t.dialog();
  dialog.showModal();
  t.app.showToast('B');
  const written = [];
  const append = t.toast.appendChild;
  t.toast.appendChild = (node) => { written.push(textOf(node)); return append(node); };
  dialog.close();
  t.document.queueTask(() => t.app.dismissToast()); // the viewer's Escape, say, right after the close event
  t.document.runTasks();
  assert.deepEqual([written, t.shown(), t.running()], [[], '', 0], 'never shown');
});

test('toast: a dialog opened over the toast on screen leaves it and its time running', () => {
  const t = page();
  t.app.showToast('A');
  const dialog = t.dialog();
  dialog.showModal();
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
  t.close(dialog);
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
  first.close();
  second.showModal();
  t.document.runTasks();
  assert.deepEqual([t.shown(), t.running()], ['A', 1]);
  t.close(second);
  assert.deepEqual([t.shown(), t.running()], ['B', 1]);
});

/**
 * A page with Go to and the real Settings dialog (app/project/settings.js, wired); `shown` and
 * `said` are every toast shown and every write into a status region, in order.
 */
function settingsPage() {
  const document = fakeDocument([]);
  const timers = fakeTimers(document);
  const place = (tag, id) => Object.assign(document.body.appendChild(document.createElement(tag)), { id });
  const goTo = place('dialog', 'search-dialog');
  const settings = place('dialog', 'settings-dialog');
  for (const id of ['settings-button', 'settings-close', 'settings-add', 'settings-scan', 'settings-projects']) place('button', id);
  place('p', 'settings-add-status');
  const toast = place('div', 'toast'), region = place('p', 'status');
  const shown = [], said = spyText(region);
  const append = toast.appendChild;
  toast.appendChild = (node) => { if (node.className === 'toast-text') shown.push(node.textContent); return append(node); };
  const none = () => {};
  const synced = [];
  const app = {
    state: { unheard: new Map(), store: { projects: new Map() }, projectSettings: { open: false, owner: 0, request: 0, matches: new Map(), selected: new Set() } },
    const: { TOAST_MS: 4000 },
  };
  runApp(['app/toast.js', 'app/project/settings.js', 'app/project/backup.js'], app, {
    document, window: { AU: {} }, globals: { ...timers, requestAnimationFrame: none },
    aur: { listen: (el, type, fn) => el.addEventListener(type, fn), closeOnBackdrop: none },
  });
  Object.assign(app, {
    // What app/project/search.js's does to the dialog: Go to closes at once.
    clearProjectSearch: () => { if (goTo.open) goTo.close(); },
    closeProjectDirectory: none, showSettingsTab: none, renderProjectSettings: none, focusSettingsTab: none, syncLogLevel: () => synced.push('log level'),
    wireSettingsTabs: none, wireUniverseBackup: none, wireMissingProjects: none,
  });
  app.wireProjectSettings();
  return { app, document, goTo, settings, toast, region, shown, said, timers, synced };
}

test('toast and live regions: what waits behind Go to keeps waiting when Settings opens from it, and comes once as Settings closes', () => {
  const p = settingsPage();
  p.goTo.showModal();
  p.app.showToast('Fleet hidden');
  p.app.sayInRegion(p.region, 'Task added');
  p.app.openProjectSettings(); // Go to closes, then Settings opens: Go to's close event comes after
  p.document.runTasks();
  assert.deepEqual([p.settings.open, p.shown, p.said], [true, [], []], 'still behind Settings');
  assert.deepEqual(p.synced, ['log level'], 'Settings asks the ship\'s log its level as it opens');
  p.settings.close();
  p.document.runTasks();
  assert.deepEqual([p.shown, p.said, p.timers.running()], [['Fleet hidden'], ['Task added'], 1]);
  p.goTo.showModal();
  p.goTo.close();
  p.document.runTasks();
  assert.deepEqual([p.shown, p.said], [['Fleet hidden'], ['Task added']], 'written once');
});

// A status line the viewer sees beside its live region, hidden, which says it: the line, the
// region, and the element both sit in, which hides them together.
const STATUS_LINES = [
  ['tasks-status', 'tasks-status-region', /<section[^>]*id="tasks-panel"[\s\S]*?<\/section>/],
  ['ideas-status', 'ideas-status-region', /<section[^>]*id="ideas-panel"[\s\S]*?<\/section>/],
  ['agent-focus-action-status', 'agent-focus-action-region', /<div class="agent-focus-actions">[\s\S]*?<\/div>/],
  ['history-project-event', 'history-project-event-region', /<div class="history-readout">[\s\S]*?<\/div>/],
];

test('live regions: each status line is plain text hidden from screen readers, beside one hidden polite live region that says it', () => {
  const html = readRenderer('index.html');
  for (const [line, region, holder] of STATUS_LINES) {
    const inside = holder.exec(html)[0];
    const lineTag = new RegExp(`<(\\w+)[^>]*id="${line}"[^>]*>`).exec(inside);
    const regionTag = new RegExp(`<\\w+[^>]*id="${region}"[^>]*>`).exec(inside)[0];
    // An <output> is a live region of itself, role or not.
    assert.deepEqual([line, lineTag[1] === 'output' || /role=|aria-live/.test(lineTag[0]), lineTag[0].includes('aria-hidden="true"'), html.split(`id="${region}"`).length - 1,
      ['class="sr-status"', 'role="status"', 'aria-live="polite"', 'aria-atomic="true"'].every((part) => regionTag.includes(part))],
    [line, false, true, 1, true]);
  }
  // A description still comes from an element hidden from screen readers.
  assert.match(html, /<button[^>]*id="agent-focus-terminal"[^>]*aria-describedby="agent-focus-action-status"/);
});

test('live regions: no rule for the element around a hidden live region can show it', () => {
  const css = rendererSource('.', (name) => name.endsWith('.css'));
  const rule = /^\.sr-status \{[^}]*\}/m;
  const declarations = rule.exec(css)[0].slice('.sr-status {'.length, -1).split(';').map((part) => part.trim()).filter(Boolean);
  assert.deepEqual(declarations.map((part) => part.split(':')[0]), ['position', 'width', 'height', 'overflow', 'clip', 'white-space']);
  assert.ok(declarations.every((part) => part.endsWith(' !important')), 'each outranks an ordinary declaration, whatever its selector');
  // Only another !important could outrank one: the stylesheets mark none but these, which show nothing.
  const marked = [...css.replace(rule, '').matchAll(/([\w-]+)\s*:[^;{}]*!\s*important/gi)].map(([, property]) => property.toLowerCase());
  assert.deepEqual([...new Set(marked)].sort(), ['background', 'border', 'box-shadow', 'display']);
});

test('toast and live regions: what waited is written after the dialog\'s own close handling has moved focus', () => {
  const p = settingsPage();
  p.app.openProjectSettings();
  p.app.showToast('Fleet hidden');
  p.app.sayInRegion(p.region, 'Task added');
  const atFocus = [];
  // Settings' close handler puts focus back on the gear.
  p.document.getElementById('settings-button').addEventListener('focusin', () => atFocus.push([...p.shown, ...p.said]));
  p.settings.close();
  p.document.runTasks();
  assert.deepEqual([atFocus, p.shown, p.said], [[[]], ['Fleet hidden'], ['Task added']]);
});
