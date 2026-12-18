'use strict';

// src/renderer/app/project/missing.js: the Settings dialog's missing projects, ticked one by one
// or all at once, and forgotten together.

const test = require('node:test');
const assert = require('node:assert/strict');
const { settled } = require('./support/renderer-source');
const { textOf, withClass } = require('./support/fake-dom');
const { projectsTab } = require('./support/projects-tab');

const missing = (id) => ({ id, name: id, path: `/old/${id}`, exists: false });
// Fresh for each test, which may change them.
const projects = () => [missing('alpha'), missing('beta'), missing('gamma'), { id: 'home', name: 'home', path: '/code/home', exists: true }];

// The rows' checkboxes, by the name each row shows.
function boxes(els) {
  return Object.fromEntries(withClass(els.projects, 'settings-project-row').map((row) => [
    textOf(withClass(row, 'settings-project-name')[0]), withClass(row, 'settings-select')[0],
  ]));
}

function tick(box, on) {
  box.checked = on;
  box.fire('change');
}

test('missing projects: a checkbox per missing project; Select all and the button follow the ticks', () => {
  const { els } = projectsTab({ projects: projects() });
  const rows = boxes(els);
  assert.deepEqual(Object.keys(rows), ['alpha', 'beta', 'gamma'], 'present projects have no row');
  assert.equal(els.bulk.hidden, false);
  assert.deepEqual([els.selectAll.checked, els.selectAll.indeterminate, els.forgetSelected.disabled], [false, false, true]);

  tick(rows.beta, true);
  assert.deepEqual([els.selectAll.checked, els.selectAll.indeterminate], [false, true]);
  assert.deepEqual([els.forgetSelected.disabled, els.forgetSelected.textContent], [false, 'Forget 1 selected…']);

  tick(els.selectAll, true);
  assert.deepEqual(Object.values(rows).map((box) => box.checked), [true, true, true]);
  assert.deepEqual([els.selectAll.checked, els.selectAll.indeterminate, els.forgetSelected.textContent], [true, false, 'Forget 3 selected…']);
  assert.deepEqual(Object.keys(boxes(els)), ['alpha', 'beta', 'gamma'], 'ticking does not rebuild the rows');
  assert.equal(boxes(els).alpha, rows.alpha);

  tick(els.selectAll, false);
  assert.deepEqual([Object.values(rows).map((box) => box.checked), els.forgetSelected.textContent], [[false, false, false], 'Forget selected…']);
});

test('missing projects: a redraw keeps the ticks of projects still missing, and focus on a ticked box', () => {
  const { app, state, els, document } = projectsTab({ projects: projects() });
  tick(boxes(els).alpha, true);
  tick(boxes(els).beta, true);
  boxes(els).beta.focus();
  state.store.projects.set('alpha', { ...state.store.projects.get('alpha'), exists: true });
  app.renderProjectSettings();
  const rows = boxes(els);
  assert.deepEqual([Object.keys(rows), [...state.projectSettings.selected]], [['beta', 'gamma'], ['beta']]);
  assert.deepEqual([rows.beta.checked, rows.gamma.checked, document.activeElement], [true, false, rows.beta]);
});

test('missing projects: with none missing the bar hides; replay or a request in flight disables every tick', () => {
  const { app, state, els } = projectsTab({ projects: projects() });
  const disabled = () => [els.selectAll.disabled, els.forgetSelected.disabled, ...Object.values(boxes(els)).map((box) => box.disabled)];
  tick(boxes(els).alpha, true);
  assert.deepEqual(disabled(), [false, false, false, false, false]);
  state.playback.mode = 'replay';
  app.renderProjectSettings();
  assert.deepEqual(disabled(), [true, true, true, true, true], 'replay');
  state.playback.mode = 'live';
  state.projectSettings.busy = true;
  app.renderProjectSettings();
  assert.deepEqual(disabled(), [true, true, true, true, true], 'a request in flight');
  state.projectSettings.busy = false;
  for (const project of state.store.projects.values()) project.exists = true;
  app.renderProjectSettings();
  assert.deepEqual([els.bulk.hidden, Object.keys(boxes(els))], [true, []]);
});

test('forget selected: one request for the ticked projects; skipped ones stay ticked and are named', async () => {
  const asked = [];
  const AU = {
    projectForgetMany: async (ids) => {
      asked.push(ids);
      return { ok: true, canceled: false, forgotten: 2, skipped: [{ projectId: 'gamma', code: 'ACTIVE' }], streamEpoch: 2 };
    },
  };
  const { state, els, reseeds, document, frames } = projectsTab({ projects: projects(), AU });
  tick(els.selectAll, true);
  state.projectSettings.matches.set('alpha', [{ token: 't', path: '/new/alpha' }]);

  assert.deepEqual(await settled(() => els.forgetSelected.fire('click')), []);
  assert.deepEqual(asked, [['alpha', 'beta', 'gamma']]);
  assert.equal(reseeds.length, 1, 'the fresh LIVE snapshot is adopted');
  assert.deepEqual([...state.projectSettings.selected], ['gamma']);
  assert.equal(state.projectSettings.matches.has('alpha'), false);
  assert.deepEqual([state.projectSettings.status, state.projectSettings.error],
    ['Forgot 2 projects. Kept gamma (an agent is working there).', false]);
  frames.splice(0).forEach((frame) => frame());
  assert.equal(document.activeElement, els.selectAll, 'focus on Select all while rows are left');
});

test('forget selected: a dismissed confirmation keeps the ticks; none forgettable names each reason', async () => {
  let answer = { ok: true, canceled: true };
  const { state, els, reseeds, document, frames } = projectsTab({ projects: projects(), AU: { projectForgetMany: async () => answer } });
  tick(boxes(els).alpha, true);
  tick(boxes(els).beta, true);
  await settled(() => els.forgetSelected.fire('click'));
  assert.deepEqual([state.projectSettings.status, state.projectSettings.error], ['Nothing was forgotten.', false]);

  answer = {
    ok: true, canceled: false, forgotten: 0,
    skipped: [{ projectId: 'alpha', code: 'NOT_MISSING' }, { projectId: 'beta', code: 'ACTIVE' }],
  };
  await settled(() => els.forgetSelected.fire('click'));
  assert.deepEqual([state.projectSettings.status, state.projectSettings.error],
    ['Nothing was forgotten. Kept alpha (its folder is back), beta (an agent is working there).', true]);
  answer = { ok: false, code: 'BUSY' };
  await settled(() => els.forgetSelected.fire('click'));
  assert.deepEqual([state.projectSettings.status, state.projectSettings.error], ['Another dialog is already open.', true]);
  assert.deepEqual([[...state.projectSettings.selected], reseeds.length], [['alpha', 'beta'], 0], 'no snapshot to adopt');
  frames.splice(0).forEach((frame) => frame());
  assert.equal(document.activeElement, els.forgetSelected, 'focus stays on the button');
});

test('missing projects: focus after a request goes to the row it names, else Scan', async () => {
  const AU = {
    projectPathLocate: async () => ({ ok: true, canceled: true }),
    projectForget: async () => ({ ok: false, code: 'ACTIVE' }),
  };
  const { els, document, frames } = projectsTab({ projects: projects(), AU });
  const row = (name) => withClass(els.projects, 'settings-project-row').find(
    (r) => textOf(withClass(r, 'settings-project-name')[0]) === name
  );
  const focusAfter = async (button) => {
    await settled(() => button.fire('click'));
    frames.splice(0).forEach((frame) => frame());
    return document.activeElement;
  };
  assert.equal(await focusAfter(withClass(row('beta'), 'settings-locate')[0]), withClass(row('beta'), 'settings-locate')[0]);
  assert.equal(await focusAfter(withClass(row('gamma'), 'settings-forget')[0]), withClass(row('gamma'), 'settings-forget')[0]);
  AU.projectPathLocate = async () => ({ ok: true, canceled: false, project: { name: 'beta' } });
  assert.equal(await focusAfter(withClass(row('beta'), 'settings-locate')[0]), els.scan, 'recovered: on to Scan');
});
