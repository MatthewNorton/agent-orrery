'use strict';

// src/main/tray/controller.js: the tray's counts, menu and choices, seen through a fake Tray and
// its menu. The window's close and quit are window.js attachWindowLife's (window.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { focusableWindow, fakeTracker, tempDir } = require('./support/main-wiring');
const { createTrayController } = require('../src/main/tray/controller');

function fakeElectron({ trayThrows = false, menu = { fails: false } } = {}) {
  const app = new EventEmitter();
  app.quits = 0;
  app.quit = () => { app.quits++; };
  app.getPath = () => { throw new Error('tests pass settingsPath'); };
  const trays = [];
  class Tray extends EventEmitter {
    constructor(image) {
      super();
      if (trayThrows) throw new Error('no status notifier');
      Object.assign(this, { image, tooltip: null, menu: null, menus: 0, destroyed: false });
      trays.push(this);
    }
    setToolTip(text) { this.tooltip = text; }
    setContextMenu(menu) { this.menu = menu; this.menus++; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const Menu = {
    buildFromTemplate: (template) => {
      if (menu.fails) throw new Error('menu refused');
      return { template };
    },
  };
  const nativeImage = { createEmpty: () => ({ addRepresentation() {}, setTemplateImage() {} }) };
  return { electron: { app, Tray, Menu, nativeImage }, app, trays };
}

// Node's mock timers, enabled once per test however many controllers it sets up.
const timed = new WeakSet();

function setup(t, { ships = [], trayThrows = false, platform = 'win32', settings, menu = { fails: false } } = {}) {
  const dir = tempDir(t, 'orrery-tray-');
  const settingsPath = path.join(dir, 'tray.json');
  if (settings !== undefined) fs.writeFileSync(settingsPath, settings);
  if (!timed.has(t)) t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  timed.add(t);
  const { electron, app, trays } = fakeElectron({ trayThrows, menu });
  const ctx = { win: focusableWindow(), tracker: fakeTracker({ ships }) };
  const controller = createTrayController(ctx, { electron, platform, settingsPath });
  t.after(() => controller.dispose());
  return { ctx, controller, app, trays, settingsPath, menu };
}

const KEEP = 'Keep running when the window is closed';
const NOTIFY = 'Notify me when an agent needs you';
const items = (tray) => tray.menu.template.filter((item) => item.type !== 'separator');
const item = (tray, label) => items(tray).find((entry) => entry.label === label);
const saved = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('the tray shows the live counts, and follows the live batches at most once a second', (t) => {
  const { ctx, controller, trays } = setup(t, { ships: [{ id: 'a', attention: null }] });
  const [tray] = trays;
  assert.equal(tray.tooltip, 'Agent Orrery: 1 agent running');
  assert.equal(items(tray)[0].label, '1 agent running');
  ctx.tracker.ships.set('b', { id: 'b', attention: 'permission' });
  controller.observe([]);
  t.mock.timers.tick(0);
  assert.equal(tray.tooltip, 'Agent Orrery: 2 agents running · 1 needs you');
  const menus = tray.menus;
  ctx.tracker.ships.set('c', { id: 'c', attention: null });
  for (let i = 0; i < 20; i++) controller.observe([]);
  t.mock.timers.tick(999);
  assert.equal(tray.menus, menus, 'nothing new inside the second');
  t.mock.timers.tick(1);
  assert.equal(tray.menus, menus + 1, 'one rebuild for the burst');
  assert.equal(tray.tooltip, 'Agent Orrery: 3 agents running · 1 needs you');
  controller.observe([]);
  t.mock.timers.tick(1000);
  assert.equal(tray.menus, menus + 1, 'unchanged counts rebuild nothing');
});

test('the tray listens to nothing of its own: no Tracker, window or app listener', (t) => {
  const { ctx, app } = setup(t);
  assert.deepEqual([ctx.tracker.eventNames(), ctx.win.eventNames(), app.eventNames()], [[], [], []]);
});

test('keep running is off by default; ticking it saves it and the tray says so', (t) => {
  const { controller, trays, settingsPath, app } = setup(t);
  assert.equal(controller.keepRunning, false);
  item(trays[0], KEEP).click({ checked: true });
  assert.deepEqual(saved(settingsPath), { keepRunning: true, notify: true });
  assert.equal(item(trays[0], KEEP).checked, true, 'the menu shows the new state');
  assert.equal(controller.keepRunning, true);
  item(trays[0], 'Quit').click();
  assert.equal(app.quits, 1, 'Quit asks the app to quit');
});

test('a saved choice is read back at start; a malformed file starts with keep running off', (t) => {
  assert.equal(setup(t, { settings: JSON.stringify({ keepRunning: true }) }).controller.keepRunning, true);
  assert.equal(setup(t, { settings: '{"keepRunning": "yes"' }).controller.keepRunning, false);
});

test('without tray support the app runs on: no keep running, notifications on', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { controller, trays } = setup(t, { trayThrows: true, settings: JSON.stringify({ keepRunning: true, notify: false }) });
  assert.equal(trays.length, 0);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual([controller.keepRunning, controller.notify], [false, true],
    'nothing could bring a hidden window back or turn notifications on again');
  controller.observe([]);
  t.mock.timers.tick(1000);
});

test('a click opens the window on Windows; macOS leaves the click to the menu', (t) => {
  const win = setup(t, { platform: 'win32' });
  win.trays[0].emit('click');
  assert.deepEqual(win.ctx.win.calls, ['show', 'focus']);
  const mac = setup(t, { platform: 'darwin' });
  assert.equal(mac.trays[0].listenerCount('click'), 0);
});

test('a click after the window is destroyed does nothing', (t) => {
  const { ctx, trays } = setup(t);
  ctx.win.destroyed = true;
  trays[0].emit('click');
  item(trays[0], 'Open Agent Orrery').click();
  assert.deepEqual(ctx.win.calls, []);
});

test('dispose removes the tray and any pending refresh', (t) => {
  const { ctx, controller, trays } = setup(t);
  const menus = trays[0].menus;
  ctx.tracker.ships.set('late', { id: 'late', attention: null });
  controller.observe([]);
  controller.dispose();
  t.mock.timers.tick(5000);
  assert.equal(trays[0].destroyed, true);
  assert.equal(trays[0].menus, menus, 'the pending refresh never ran');
  controller.dispose();
});

test('a batch after cleanup took the Tracker away refreshes nothing', (t) => {
  const { ctx, controller, trays } = setup(t);
  const menus = trays[0].menus;
  ctx.tracker = null;
  controller.observe([]);
  t.mock.timers.tick(1000);
  assert.equal(trays[0].menus, menus);
});

test('a settings file that cannot be written keeps the choice for this run', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { controller, trays, settingsPath } = setup(t);
  fs.mkdirSync(settingsPath);
  item(trays[0], KEEP).click({ checked: true });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(controller.keepRunning, true);
});

test('unticking notify saves it beside keep running, and a restart reads it back', (t) => {
  const { controller, trays, settingsPath } = setup(t, { settings: JSON.stringify({ keepRunning: true }) });
  assert.deepEqual([controller.notify, item(trays[0], NOTIFY).checked], [true, true], 'a file from before the choice notifies');
  item(trays[0], NOTIFY).click({ checked: false });
  assert.deepEqual(saved(settingsPath), { keepRunning: true, notify: false });
  assert.deepEqual([controller.notify, item(trays[0], NOTIFY).checked], [false, false]);
  assert.equal(setup(t, { settings: fs.readFileSync(settingsPath, 'utf8') }).controller.notify, false);
});

test('on Linux the tray keeps its counts, Open and Quit, but offers and honors neither choice', (t) => {
  const { controller, trays } = setup(t, { platform: 'linux', ships: [{ id: 'a', attention: null }],
    settings: JSON.stringify({ keepRunning: true, notify: false }) });
  assert.deepEqual(items(trays[0]).map((entry) => entry.label), ['1 agent running', 'Open Agent Orrery', 'Quit']);
  assert.deepEqual([controller.keepRunning, controller.notify], [false, true],
    'a close closes and notifications stay on, whatever was saved');
});

test('a refresh that fails is logged, never thrown, and not remembered: the next one updates', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { ctx, controller, trays, menu } = setup(t, { ships: [{ id: 'a', attention: null }] });
  const menus = trays[0].menus;
  menu.fails = true;
  ctx.tracker.ships.set('b', { id: 'b', attention: null });
  controller.observe([]);
  assert.doesNotThrow(() => t.mock.timers.tick(0));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /^\[tray\] count refresh failed: menu refused$/);
  assert.equal(trays[0].menus, menus);
  menu.fails = false;
  controller.observe([]);
  t.mock.timers.tick(1000);
  assert.equal(trays[0].menus, menus + 1, 'the same counts are shown once the menu works');
  assert.equal(items(trays[0])[0].label, '2 agents running');
});

test('a tray whose first menu fails is still built, and still disposed', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { controller, trays } = setup(t, { menu: { fails: true } });
  assert.equal(warn.mock.callCount(), 1);
  controller.dispose();
  assert.equal(trays[0].destroyed, true);
});

test('a test mode has no tray: no Tray is built and no settings are read', (t) => {
  const { electron, trays } = fakeElectron();
  const ctx = { win: focusableWindow(), tracker: fakeTracker({ ships: [] }) };
  const paths = t.mock.method(electron.app, 'getPath');
  const stats = t.mock.method(fs, 'lstatSync');
  const reads = t.mock.method(fs, 'readFileSync');
  assert.equal(createTrayController(ctx, { electron, testMode: true, settingsPath: 'tray.json' }), null);
  assert.deepEqual([trays.length, paths.mock.callCount(), stats.mock.callCount(), reads.mock.callCount()], [0, 0, 0, 0]);
});

test('a refresh that failed is tried again within a second with no batch, and says its cause once', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { trays, menu } = setup(t, { ships: [{ id: 'a', attention: null }], menu: { fails: true } });
  assert.equal(trays[0].menu, null);
  t.mock.timers.tick(3000);
  assert.deepEqual([trays[0].menu, warn.mock.callCount()], [null, 1], 'still failing: retried, said once');
  menu.fails = false;
  t.mock.timers.tick(1000);
  assert.equal(items(trays[0])[0].label, '1 agent running');
});
