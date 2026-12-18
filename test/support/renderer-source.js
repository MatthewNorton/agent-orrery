'use strict';

// Renderer source for the source-text tests, listed by folder under src/renderer, and
// runRenderer() and loadUtilLayer() for the tests that run renderer scripts; settled() for what
// their events start.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { scriptTags: tagsOf } = require('../../scripts/lib/script-tags.js');

const RENDERER = path.join(__dirname, '..', '..', 'src', 'renderer');

const readRenderer = (file) => fs.readFileSync(path.join(RENDERER, file), 'utf8');

/** The `src` of every script tag in index.html, in load order. Throws on a tag that is not a plain one. */
const scriptTags = () => tagsOf(readRenderer('index.html'));

/**
 * Runs src/renderer/<file>, after `edit`, with each key of `globals` bound to its value. It runs
 * in this realm, so the typed arrays it makes compare with assert.
 */
function runRenderer(file, globals, edit = (code) => code) {
  const source = `(function (${Object.keys(globals).join(', ')}) {\n${edit(readRenderer(file))}\n})`;
  vm.runInThisContext(source, { filename: `src/renderer/${file}` })(...Object.values(globals));
}

/**
 * app/boot.js without its last statement, which boots the page: an `edit` for runRenderer. Line
 * endings are made LF first, since a Windows checkout can have CRLF.
 */
function withoutBoot(code) {
  const lf = code.replace(/\r\n/g, '\n');
  const kept = lf.replace(/\n {2}boot\(\)\.catch\([^]*?\n {2}\}\);\n/, '\n');
  if (kept === lf) throw new Error('the boot call was not found in app/boot.js');
  return kept;
}

/**
 * Runs util.js, which makes window.AUR, and util-scene.js, which adds its Babylon helpers, as the
 * page loads them before any other renderer file. Returns AUR.
 */
function loadUtilLayer(window = {}, BABYLON = undefined) {
  runRenderer('util.js', { window });
  runRenderer('util-scene.js', { window, BABYLON });
  return window.AUR;
}

/** AUR.app as app/state.js makes it, its state and constants, on stubs of the two modules it calls at load. */
function appLayer() {
  const window = { AUR: { ProjectVcsStatus: { FILTERS: { ALL: 'all' } }, worlds: { textures: { create: () => ({}) } } } };
  runRenderer('app/state.js', { window });
  return window.AUR.app;
}

/**
 * Runs util.js and then `files` in a page whose AUR.app is `app`, and returns the page's AUR. `aur`
 * is what else AUR holds before the files run; `window` and `document` are the page's own, and
 * `globals` the other names the files see (requestAnimationFrame, say).
 */
function runApp(files, app, { document = {}, window = {}, aur = {}, globals = {} } = {}) {
  runRenderer('util.js', { window, document });
  Object.assign(window.AUR, aur, { app });
  for (const file of files) runRenderer(file, { window, document, ...globals });
  return window.AUR;
}

/** app/chrome.js's A.fleetRowButton over `document`, for an app layer that does not load the rest of the chrome. */
function fleetRowButton(document) {
  const app = { state: {} };
  runApp(['app/chrome.js'], app, { document, window: { AUR_PANEL_LAYOUT: { panelsOn: () => [] } }, globals: { CSS: { escape: String } } });
  return app.fleetRowButton;
}

/** Sorted `<dir>/...` paths of every file under src/renderer/<dir> that passes `keep`. */
function rendererFiles(dir, keep = (file) => file.endsWith('.js')) {
  return fs.readdirSync(path.join(RENDERER, dir), { recursive: true })
    .map((file) => `${dir}/${file.split(path.sep).join('/')}`).filter(keep).sort();
}

const rendererSource = (dir, keep) => rendererFiles(dir, keep).map(readRenderer).join('\n');

/** Everything `AUR.log` is given from here on, in order. */
function logsOf({ AUR }) {
  const logs = [];
  AUR.log = (message) => logs.push(message);
  return logs;
}

/** Lets the promises a click or a key started run until they wait on something outside. */
async function turns() {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
}

/** Runs `act` (a click, say), lets what it started settle, and returns what rejected unhandled. */
async function settled(act) {
  const unhandled = [];
  const record = (reason) => unhandled.push(reason && reason.message);
  process.on('unhandledRejection', record);
  try {
    act();
    await turns();
  } finally {
    process.off('unhandledRejection', record);
  }
  return unhandled;
}

module.exports = {
  appLayer, fleetRowButton, loadUtilLayer, logsOf, readRenderer, rendererFiles, rendererSource,
  runApp, runRenderer, scriptTags, settled, turns, withoutBoot,
};
