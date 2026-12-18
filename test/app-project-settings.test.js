'use strict';

// src/renderer/app/project/settings.js: the Settings dialog's requests, one at a time.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp, settled } = require('./support/renderer-source');
const { fakeDocument, fakeElement } = require('./support/fake-dom');
const { deferred } = require('./support/main-wiring');
const { projectsTab } = require('./support/projects-tab');

function setup() {
  const state = {
    projectSettings: { open: true, owner: 0, request: 0, busy: false, status: '', error: false, els: { close: fakeElement('button') } },
    playback: { mode: 'live' }, replayTransitionPending: false,
  };
  state.projectSettings.els.close.focus = () => {};
  const scheduled = [];
  const app = { state, const: { CHROME: { SETTINGS: 32 } }, scheduleChrome: (mask) => scheduled.push(mask) };
  runApp(['app/project/settings.js', 'app/project/backup.js'], app, { window: { AU: {} }, document: fakeDocument() });
  app.renderProjectSettings = () => {};
  return { app, state, scheduled };
}

test('settings requests: one at a time; a request the dialog has left behind answers nothing and frees nothing', async () => {
  const { app, state } = setup();
  const held = deferred();
  const first = app.runSettingsRequest('Working', () => held.promise);
  assert.deepEqual([state.projectSettings.busy, state.projectSettings.status], [true, 'Working']);
  assert.equal(await app.runSettingsRequest('Again', async () => 'second'), null, 'refused while one is out');
  held.resolve('first');
  assert.deepEqual([await first, state.projectSettings.busy], ['first', false]);

  // The dialog was closed and opened again while a request was out: the flag is the new session's.
  const late = deferred();
  const old = app.runSettingsRequest('Working', () => late.promise);
  Object.assign(state.projectSettings, { owner: state.projectSettings.owner + 1, busy: false });
  const next = deferred();
  const current = app.runSettingsRequest('Working', () => next.promise);
  late.resolve('late');
  assert.deepEqual([await old, state.projectSettings.busy], [null, true], 'the new session\'s request still holds the flag');
  next.resolve('next');
  assert.deepEqual([await current, state.projectSettings.busy], ['next', false]);
});

test('settings requests: one whose render throws leaves the dialog open to the next, and drawn so', async () => {
  const { app, state, scheduled } = setup();
  let renders = 0;
  app.renderProjectSettings = () => { if (renders++ === 0) throw new Error('render failed'); };
  await assert.rejects(app.runSettingsRequest('Working', async () => 'never asked'), /render failed/);
  assert.equal(state.projectSettings.busy, false, 'not left busy for the session');
  assert.deepEqual(scheduled, [32], 'the dialog is drawn again, as the busy flag went up');
  assert.equal(await app.runSettingsRequest('Working', async () => 'answered'), 'answered');
  assert.deepEqual(scheduled, [32], 'a request drawn as it went up is drawn by its caller alone');
});

// The Projects tab's status line (the default setter) and the backup section's (backup.js's).
for (const setter of ['the default setter', 'setBackupStatus']) {
  test(`settings requests: one whose render throws puts back the status it set, through ${setter}`, async () => {
    const { app, state, scheduled } = setup();
    const before = { status: 'Scan failed.', error: true, backupStatus: 'Import failed.', backupError: true };
    Object.assign(state.projectSettings, before);
    app.renderProjectSettings = () => { throw new Error('render failed'); };
    const setStatus = setter === 'setBackupStatus' ? app.setBackupStatus : undefined;
    await assert.rejects(app.runSettingsRequest('Working', async () => 'never asked', setStatus), /render failed/);
    const { status, error, backupStatus, backupError } = state.projectSettings;
    assert.deepEqual([{ status, error, backupStatus, backupError }, scheduled], [before, [32]], 'what the frame draws');
  });
}

// Add folders: main opens the picker and answers with what it added and what it passed over.
test('add folders: the status names what was added and why a folder was passed over', async () => {
  let answer;
  const asked = [];
  const { state, els, document, frames } = projectsTab({ AU: { projectAdd: async (...args) => { asked.push(args); return answer; } } });
  const status = async (next) => {
    answer = next;
    await settled(() => els.add.fire('click'));
    return [state.projectSettings.addStatus, state.projectSettings.addError];
  };
  const project = (name) => ({ id: `project:${name}`, name, path: `/code/${name}`, exists: true });

  assert.deepEqual(await status({ ok: true, canceled: false, added: [project('one'), project('two')], skipped: [] }),
    ['Added one, two.', false]);
  assert.deepEqual([els.addStatus.textContent, state.projectSettings.status], ['Added one, two.', ''],
    "on the Projects column's own line, not the recovery column's");
  assert.deepEqual(asked, [[]], "the renderer names no folder: main's picker does");
  frames.splice(0).forEach((frame) => frame());
  assert.equal(document.activeElement, els.add, 'focus back on Add folders');
  assert.deepEqual(await status({
    ok: true, canceled: false, added: ['a', 'b', 'c', 'd'].map(project),
    skipped: [{ path: 'C:\\code\\home', name: 'home', code: 'IN_USE' }, { path: '/mnt/share/x', name: 'x', code: 'INVALID' }],
  }), ['Added 4 projects. Skipped home (already on the map), x (not a local folder).', false]);
  assert.deepEqual(await status({ ok: true, canceled: false, added: [], skipped: [{ path: '/gone', name: 'gone', code: 'NOT_FOUND' }] }),
    ['Nothing was added. Skipped gone (no longer there).', true]);
  // A project with no folder took one: Claude Code's folder name for the path named it.
  assert.deepEqual(await status({
    ok: true, canceled: false, added: [project('one'), { ...project('app_'), id: 'C--code-app-' }],
    skipped: [], joined: [{ projectId: 'C--code-app-', name: 'C--code-app-' }],
  }), ['Added one, app_. app_ went to C--code-app-, a project on the map with no folder.', false]);
  assert.deepEqual(await status({ ok: true, canceled: true }), ['No folder selected. Nothing was added.', false]);
  assert.deepEqual(await status({ ok: false, code: 'TOO_MANY' }), ['Too many folders at once. Choose fewer and try again.', true]);
  assert.deepEqual(await status({ ok: false, code: 'FAILED' }), ['The projects could not be saved. Nothing was added.', true]);
  assert.deepEqual(await status({ ok: false, code: 'BUSY' }), ['Another folder picker or scan is already open.', true]);
});

test('add folders: open with nothing missing, off in replay and while a request is out', () => {
  const { app, state, els } = projectsTab();
  assert.deepEqual([els.add.disabled, els.scan.disabled], [false, true], 'adding needs no missing project');
  state.playback.mode = 'replay';
  app.renderProjectSettings();
  assert.deepEqual([els.add.disabled, els.addStatus.textContent], [true, 'Return to LIVE before adding projects.']);
  state.playback.mode = 'live';
  state.projectSettings.busy = true;
  app.renderProjectSettings();
  assert.equal(els.add.disabled, true);
});
