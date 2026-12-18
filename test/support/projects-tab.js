'use strict';

// The Settings dialog's Projects tab over the fake DOM, wired and opened as the page does it:
// app/project/settings.js with its missing-project list (missing.js) and forget.js, on the app
// state app/state.js makes. The other app modules it calls are stubs. `projects` fill the store;
// `AU` is the bridge. `frames` holds the animation frames asked for (focus after a request), for
// a test to run.

const { appLayer, runApp } = require('./renderer-source');
const { fakeDocument } = require('./fake-dom');

function projectsTab({ projects = [], AU = {} } = {}) {
  const app = appLayer();
  const { state } = app;
  for (const project of projects) state.store.projects.set(project.id, project);
  const document = fakeDocument();
  const frames = [];
  const reseeds = [];
  Object.assign(app, {
    scheduleChrome() {},
    clearProjectSearch() {},
    closeProjectDirectory() {},
    showSettingsTab() {},
    focusSettingsTab() {},
    syncLogLevel() {},
    wireSettingsTabs() {},
    wireUniverseBackup() {},
    renderUniverseBackup() {},
    adoptLiveRestart: (result) => reseeds.push(result),
    refreshProjectSearchFromStore() {},
    renderChrome() {},
    projectLabel: (project) => project.name || project.id,
    projectName: (id) => (state.store.projects.get(id) || { name: id }).name,
    byProjectName: (a, b) => (a.name || a.id).localeCompare(b.name || b.id),
  });
  runApp(['app/project/settings.js', 'app/project/missing.js', 'app/project/forget.js'], app, {
    window: { AU }, document, globals: { requestAnimationFrame: (fn) => frames.push(fn) },
  });
  app.wireProjectSettings();
  const els = state.projectSettings.els;
  els.dialog.showModal = () => { els.dialog.open = true; };
  app.openProjectSettings();
  return { app, state, els, document, frames, reseeds };
}

module.exports = { projectsTab };
