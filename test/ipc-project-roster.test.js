'use strict';

// src/main/ipc/project-roster.js: adding folders and forgetting many projects at once, through
// the project-paths IPC that builds it. Forgetting one is test/ipc-project-paths.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createProjectPathsIpc } = require('../src/main/ipc/project-paths');
const { MAX_ADD_FOLDERS, MAX_FORGET_IDS } = require('../src/main/ipc/project-roster');
const {
  deferred, fakeCtx, fakeDialogs, fakeTracker, liveProject, tempDir, trustedEvent, untrustedEvent,
} = require('./support/main-wiring');

// Two missing projects and one present, and fakeDialogs (the user dismisses the folder picker
// and forgets when asked).
function rosterCtx(t) {
  const dir = tempDir(t, 'au-ipc-project-roster-');
  const home = path.join(dir, 'code', 'gamma');
  for (const sub of ['one', 'two', 'gone']) fs.mkdirSync(path.join(dir, 'pick', sub), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const tracker = fakeTracker({
    projects: [
      liveProject('alpha', path.join(dir, 'old', 'alpha'), { exists: false }),
      liveProject('beta', path.join(dir, 'old', 'beta'), { exists: false }),
      liveProject('gamma', home, { lastActivity: 5 }),
    ],
  });
  const ctx = fakeCtx({ tracker });
  ctx.activeSource = tracker;
  ctx.replay.restartStream = () => ({ playback: { mode: 'live' }, streamEpoch: 2, snapshot: tracker.snapshot() });
  const electron = fakeDialogs(dir);
  const paths = createProjectPathsIpc(ctx, electron);
  const pick = (...names) => names.map((name) => path.join(dir, 'pick', name));
  return { ctx, paths, electron, tracker, dir, home, pick, event: trustedEvent(ctx.win) };
}

const ids = (result) => result.snapshot.projects.map((project) => project.id).sort();

test('forget-many asks once, forgets the missing projects in one call and lists what it passed over', async (t) => {
  const { paths, electron, tracker, event } = rosterCtx(t);
  const calls = [];
  const forgetProjects = tracker.forgetProjects;
  tracker.forgetProjects = (list) => { calls.push(list); forgetProjects(list); };

  electron.confirm = async () => ({ response: 1 });
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['alpha', 'beta']), { ok: true, canceled: true });
  assert.deepEqual(tracker.forgotten, []);

  electron.confirm = async () => ({ response: 0 });
  const result = await paths.handleProjectForgetMany(event, ['alpha', 'beta', 'gamma', 'delta', 'alpha']);
  assert.deepEqual([result.ok, result.canceled, result.forgotten, result.streamEpoch], [true, false, 2, 2]);
  assert.deepEqual(result.skipped, [{ projectId: 'gamma', code: 'NOT_MISSING' }, { projectId: 'delta', code: 'NOT_FOUND' }]);
  assert.deepEqual(calls, [['alpha', 'beta']], 'one call, so one save');
  assert.deepEqual(ids(result), ['gamma']);
  assert.equal(electron.dialogs.length, 2);
  const { options } = electron.dialogs.at(-1);
  assert.deepEqual([options.title, options.message], ['Forget projects', 'Forget 2 missing projects?']);
  assert.match(options.detail, /^alpha\nbeta\n\nThis removes each one and its build history from the map\./);
  assert.equal(options.defaultId, options.cancelId, 'Enter cancels');
});

test('forget-many names one project, and lists ten names then a count', async (t) => {
  const { paths, electron, tracker, dir, event } = rosterCtx(t);
  electron.confirm = async () => ({ response: 1 });
  await paths.handleProjectForgetMany(event, ['alpha']);
  assert.equal(electron.dialogs.at(-1).options.message, 'Forget alpha?');

  const many = Array.from({ length: 12 }, (_, i) => `m${String(i).padStart(2, '0')}`);
  for (const id of many) tracker.projects.set(id, liveProject(id, path.join(dir, id), { exists: false }));
  await paths.handleProjectForgetMany(event, many);
  assert.deepEqual(electron.dialogs.at(-1).options.detail.split('\n\n')[0].split('\n'), [...many.slice(0, 10), 'and 2 more']);
});

test('forget-many lists each name as one plain line, and so do Forget and Locate', async (t) => {
  const { paths, electron, tracker, event } = rosterCtx(t);
  // Names a transcript's folder can give: a line separator, a right-to-left override, a fake tail.
  const names = { alpha: 'keep\u2028\u2028Nothing will be removed', beta: '\u202Etxt.exe, and 40 more' };
  for (const [id, name] of Object.entries(names)) tracker.projects.set(id, { ...tracker.projects.get(id), name });
  electron.confirm = async () => ({ response: 1 });
  await paths.handleProjectForgetMany(event, ['alpha', 'beta']);
  const { detail } = electron.dialogs.at(-1).options;
  assert.doesNotMatch(detail, /[\u2028\u202E]/);
  assert.deepEqual(detail.split('\n\n')[0].split('\n'), ['keep Nothing will be removed', 'txt.exe, and 40 more'], 'one name per line');

  await paths.handleProjectForget(event, 'alpha');
  assert.equal(electron.dialogs.at(-1).options.message, 'Forget keep Nothing will be removed?');
  electron.next = async () => ({ canceled: true, filePaths: [] });
  await paths.handleProjectPathLocate(event, 'beta');
  assert.equal(electron.dialogs.at(-1).options.title, 'Locate txt.exe, and 40 more');
});

test('forget-many checks its ids, and asks nothing when none can be forgotten', async (t) => {
  const { ctx, paths, electron, tracker, event } = rosterCtx(t);
  const tooMany = Array.from({ length: MAX_FORGET_IDS + 1 }, () => 'alpha');
  for (const bad of [undefined, 'alpha', [], ['bad\nid'], [42], ['alpha', ''], [, 'alpha'], tooMany]) {
    assert.deepEqual(await paths.handleProjectForgetMany(event, bad), { ok: false, code: 'INVALID' }, String(bad));
  }
  tracker.ships.set('ship-1', { id: 'ship-1', project: 'alpha' });
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['gamma', 'delta', 'alpha']), {
    ok: true, canceled: false, forgotten: 0,
    skipped: [{ projectId: 'gamma', code: 'NOT_MISSING' }, { projectId: 'delta', code: 'NOT_FOUND' }, { projectId: 'alpha', code: 'ACTIVE' }],
  }, 'none forgettable: nothing asked, each one\'s reason');
  assert.deepEqual(await paths.handleProjectForgetMany(untrustedEvent(ctx.win), ['beta']), { ok: false, code: 'INVALID' });
  ctx.activeSource = ctx.replaySource;
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['beta']), { ok: false, code: 'REPLAY' });
  assert.deepEqual([electron.dialogs.length, tracker.forgotten], [0, []]);
});

test('forget-many looks again after the confirmation', async (t) => {
  const { ctx, paths, electron, tracker, event } = rosterCtx(t);
  electron.confirm = async () => {
    tracker.projects.set('alpha', { ...tracker.projects.get('alpha'), exists: true });
    return { response: 0 };
  };
  const result = await paths.handleProjectForgetMany(event, ['alpha', 'beta']);
  assert.deepEqual([result.forgotten, result.skipped], [1, [{ projectId: 'alpha', code: 'NOT_MISSING' }]]);
  assert.deepEqual(tracker.forgotten, ['beta']);

  tracker.projects.set('alpha', liveProject('alpha', '/old/alpha', { exists: false }));
  electron.confirm = async () => {
    tracker.projects.delete('alpha');
    return { response: 0 };
  };
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['gamma', 'alpha']), {
    ok: true, canceled: false, forgotten: 0, skipped: [{ projectId: 'gamma', code: 'NOT_MISSING' }, { projectId: 'alpha', code: 'NOT_FOUND' }],
  }, 'gone during the dialog: no stream restart, and what was passed over before it is still said');
  tracker.projects.set('alpha', liveProject('alpha', '/old/alpha', { exists: false }));
  electron.confirm = async () => {
    ctx.activeSource = ctx.replaySource;
    return { response: 0 };
  };
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['alpha']), { ok: false, code: 'REPLAY' });
  assert.deepEqual(tracker.forgotten, ['beta']);
});

// The ways a project the dialog did not name could become forgettable while it was open.
const growers = {
  'no longer missing': (tracker) => tracker.projects.set('gamma', { ...tracker.projects.get('gamma'), exists: false }),
  'an agent left': (tracker) => tracker.ships.delete('ship-1'),
  'came onto the map': (tracker) => tracker.projects.set('later', liveProject('later', '/old/later', { exists: false })),
};
for (const [how, grow] of Object.entries(growers)) {
  test(`forget-many forgets only what the dialog named, not one that became forgettable while it was open: ${how}`, async (t) => {
    const { paths, electron, tracker, event } = rosterCtx(t);
    tracker.projects.set('beta', liveProject('beta', '/old/beta', { exists: false }));
    tracker.ships.set('ship-1', { id: 'ship-1', project: 'beta' });
    electron.confirm = async () => { grow(tracker); return { response: 0 }; };
    const result = await paths.handleProjectForgetMany(event, ['alpha', 'gamma', 'beta', 'later']);
    assert.equal(electron.dialogs.at(-1).options.message, 'Forget alpha?');
    assert.deepEqual([tracker.forgotten, result.forgotten], [['alpha'], 1]);
    assert.deepEqual(result.skipped, [
      { projectId: 'gamma', code: 'NOT_MISSING' }, { projectId: 'beta', code: 'ACTIVE' }, { projectId: 'later', code: 'NOT_FOUND' },
    ], 'each with its code from before the dialog');
  });
}

test('add hands the whole pick to the tracker and answers what it added and passed over', async (t) => {
  const { ctx, paths, electron, tracker, dir, pick, event } = rosterCtx(t);
  const picked = pick('one', 'two', 'gone');
  electron.next = async () => ({ canceled: false, filePaths: picked });
  const add = tracker.addProjectFolders;
  const skip = { path: picked[2], name: 'gone', code: 'IN_USE' };
  tracker.addProjectFolders = (folders) => ({ ...add(folders.slice(0, 2)), skipped: [skip] });

  const result = await paths.handleProjectAdd(event);
  assert.deepEqual([result.ok, result.canceled], [true, false]);
  assert.deepEqual(result.added.map((project) => project.path), picked.slice(0, 2));
  assert.deepEqual(result.skipped, [skip]);

  tracker.addProjectFolders = () => { throw Object.assign(new Error('disk full'), { code: 'FAILED' }); };
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: false, code: 'FAILED' }, 'a failed save adds none');
  const [{ win, options }] = electron.dialogs;
  assert.equal(win, ctx.win);
  assert.deepEqual(options.properties, ['openDirectory', 'multiSelections']);
  assert.equal(options.defaultPath, path.join(dir, 'code'), 'beside the most recently active project');
});

test('add: a dismissed picker changes nothing; one dialog at a time; LIVE only; bounded', async (t) => {
  const { ctx, paths, electron, tracker, pick, event } = rosterCtx(t);
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: true, canceled: true });

  const held = deferred();
  electron.next = () => held.promise;
  const scanning = paths.handleProjectPathsScan(event);
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: false, code: 'BUSY' });
  assert.deepEqual(await paths.handleProjectForgetMany(event, ['alpha']), { ok: false, code: 'BUSY' });
  held.resolve({ canceled: true, filePaths: [] });
  await scanning;

  electron.next = async () => ({ canceled: false, filePaths: Array(MAX_ADD_FOLDERS + 1).fill(pick('one')[0]) });
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: false, code: 'TOO_MANY' });
  electron.next = async () => {
    ctx.activeSource = ctx.replaySource;
    return { canceled: false, filePaths: pick('one') };
  };
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: false, code: 'REPLAY' });
  const opened = electron.dialogs.length;
  assert.deepEqual(await paths.handleProjectAdd(event), { ok: false, code: 'REPLAY' });
  ctx.activeSource = tracker;
  assert.deepEqual(await paths.handleProjectAdd(untrustedEvent(ctx.win)), { ok: false, code: 'INVALID' });
  assert.deepEqual([electron.dialogs.length, tracker.added], [opened, []], 'refused before any dialog');
});
