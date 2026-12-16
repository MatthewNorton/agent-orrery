'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { focusableWindow, fakeTracker, tempDir } = require('./support/main-wiring');
const {
  createThrottle, shouldHideOnClose, createTrayController,
} = require('../src/main/tray/controller');

function fakeClock() {
  const clock = { t: 0, timers: [] };
  clock.now = () => clock.t;
  clock.setTimer = (fn, ms) => {
    const timer = { at: clock.t + ms, fn, cleared: false };
    clock.timers.push(timer);
    return timer;
  };
  clock.clearTimer = (timer) => { timer.cleared = true; };
  clock.advance = (ms) => {
    clock.t += ms;
    for (const timer of clock.timers.splice(0)) {
      if (timer.cleared) continue;
      if (timer.at <= clock.t) timer.fn();
      else clock.timers.push(timer);
    }
  };
  return clock;
}

function fakeElectron({ trayThrows = false } = {}) {
  const app = new EventEmitter();
  app.quits = 0;
  app.quit = () => { app.quits++; };
  app.getPath = () => { throw new Error('tests pass settingsPath'); };
  const trays = [];
  class Tray extends EventEmitter {
    constructor(image) {
      super();
      if (trayThrows) throw new Error('no status notifier');
      this.image = image;
      this.tooltip = null;
      this.menu = null;
      this.menus = 0;
      this.destroyed = false;
      trays.push(this);
    }
    setToolTip(text) { this.tooltip = text; }
    setContextMenu(menu) { this.menu = menu; this.menus++; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const Menu = { buildFromTemplate: (template) => ({ template }) };
  const nativeImage = {
    createEmpty: () => ({ addRepresentation() {}, setTemplateImage() {} }),
  };
  return { electron: { app, Tray, Menu, nativeImage }, app, trays };
}

function windowWithState() {
  const win = focusableWindow();
  win.hide = () => win.calls.push('hide');
  return win;
}

function setup(t, { ships = [], trayThrows = false, platform = 'win32', settings } = {}) {
  const dir = tempDir(t, 'orrery-tray-');
  const settingsPath = path.join(dir, 'tray.json');
  if (settings !== undefined) fs.writeFileSync(settingsPath, settings);
  const clock = fakeClock();
  const { electron, app, trays } = fakeElectron({ trayThrows });
  const ctx = { win: windowWithState(), tracker: fakeTracker({ ships }), quitting: false };
  const controller = createTrayController(ctx, { electron, platform, settingsPath, clock });
  t.after(() => controller.dispose());
  return { ctx, controller, app, trays, clock, settingsPath };
}

const items = (tray) => tray.menu.template.filter((item) => item.type !== 'separator');
const closeEvent = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('the throttle answers a burst with one trailing run, at most once per interval', () => {
  const clock = fakeClock();
  let runs = 0;
  const throttle = createThrottle(() => runs++, 1000, clock);
  throttle.schedule();
  throttle.schedule();
  clock.advance(0);
  assert.equal(runs, 1, 'the first call runs at once');
  throttle.schedule();
  throttle.schedule();
  clock.advance(500);
  assert.equal(runs, 1);
  clock.advance(500);
  assert.equal(runs, 2);
  throttle.schedule();
  throttle.cancel();
  clock.advance(5000);
  assert.equal(runs, 2, 'a cancelled run never happens');
});

test('a close hides only when keep running is on, the tray exists and the app is not quitting', () => {
  assert.equal(shouldHideOnClose({ keepRunning: true, quitting: false, hasTray: true }), true);
  assert.equal(shouldHideOnClose({ keepRunning: false, quitting: false, hasTray: true }), false);
  assert.equal(shouldHideOnClose({ keepRunning: true, quitting: true, hasTray: true }), false);
  assert.equal(shouldHideOnClose({ keepRunning: true, quitting: false, hasTray: false }), false);
});

test('the tray shows the live counts, and follows the Tracker at most once a second', (t) => {
  const { ctx, trays, clock } = setup(t, { ships: [{ id: 'a', attention: null }] });
  const [tray] = trays;
  assert.equal(tray.tooltip, 'Agent Orrery: 1 agent running');
  assert.equal(items(tray)[0].label, '1 agent running');
  ctx.tracker.ships.set('b', { id: 'b', attention: 'permission' });
  ctx.tracker.emit('events', []);
  clock.advance(0);
  assert.equal(tray.tooltip, 'Agent Orrery: 2 agents running · 1 needs you');
  const menus = tray.menus;
  ctx.tracker.ships.set('c', { id: 'c', attention: null });
  for (let i = 0; i < 20; i++) ctx.tracker.emit('events', []);
  clock.advance(999);
  assert.equal(tray.menus, menus, 'nothing new inside the second');
  clock.advance(1);
  assert.equal(tray.menus, menus + 1, 'one rebuild for the burst');
  assert.equal(tray.tooltip, 'Agent Orrery: 3 agents running · 1 needs you');
  ctx.tracker.emit('events', []);
  clock.advance(1000);
  assert.equal(tray.menus, menus + 1, 'unchanged counts rebuild nothing');
});

test('keep running defaults off: the close goes through as before', (t) => {
  const { ctx } = setup(t);
  const event = closeEvent();
  ctx.win.emit('close', event);
  assert.equal(event.prevented, false);
  assert.deepEqual(ctx.win.calls, []);
});

test('ticking keep running saves it, and then a close hides the window until a real quit', (t) => {
  const { ctx, trays, settingsPath, app } = setup(t);
  items(trays[0])[2].click({ checked: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), { keepRunning: true, notify: true });
  assert.equal(items(trays[0])[2].checked, true, 'the menu shows the new state');
  const event = closeEvent();
  ctx.win.emit('close', event);
  assert.equal(event.prevented, true);
  assert.deepEqual(ctx.win.calls, ['hide']);

  items(trays[0])[4].click();
  assert.equal(app.quits, 1, 'Quit asks the app to quit');
  ctx.quitting = true;
  const quitting = closeEvent();
  ctx.win.emit('close', quitting);
  assert.equal(quitting.prevented, false);
});

test('a saved choice is read back at start; Windows ending the session closes for real', (t) => {
  const { ctx, controller } = setup(t, { settings: JSON.stringify({ keepRunning: true }) });
  assert.equal(controller.settings.keepRunning, true);
  ctx.win.emit('session-end');
  const event = closeEvent();
  ctx.win.emit('close', event);
  assert.equal(event.prevented, false);
});

test('a malformed settings file starts with keep running off', (t) => {
  const { controller } = setup(t, { settings: '{"keepRunning": "yes"' });
  assert.equal(controller.settings.keepRunning, false);
});

test('without tray support the app runs on, and closing the window still quits', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { ctx, controller, trays } = setup(t, { trayThrows: true, settings: JSON.stringify({ keepRunning: true }) });
  assert.equal(trays.length, 0);
  assert.equal(controller.tray, null);
  assert.equal(warn.mock.callCount(), 1);
  const event = closeEvent();
  ctx.win.emit('close', event);
  assert.equal(event.prevented, false, 'nothing could bring a hidden window back');
  assert.equal(ctx.tracker.listenerCount('events'), 0);
});

test('a click opens the window on Windows; macOS leaves the click to the menu and reopens on activate', (t) => {
  const win = setup(t, { platform: 'win32' });
  win.trays[0].emit('click');
  assert.deepEqual(win.ctx.win.calls, ['show', 'focus']);

  const mac = setup(t, { platform: 'darwin' });
  assert.equal(mac.trays[0].listenerCount('click'), 0);
  mac.app.emit('activate');
  assert.deepEqual(mac.ctx.win.calls, ['show', 'focus']);
});

test('a click after the window is destroyed does nothing', (t) => {
  const { ctx, trays } = setup(t);
  ctx.win.destroyed = true;
  trays[0].emit('click');
  items(trays[0])[1].click();
  assert.deepEqual(ctx.win.calls, []);
});

test('dispose removes the tray, its Tracker listener and any pending refresh', (t) => {
  const { ctx, controller, trays, app, clock } = setup(t);
  ctx.tracker.emit('events', []);
  controller.dispose();
  clock.advance(5000);
  assert.equal(trays[0].destroyed, true);
  assert.equal(ctx.tracker.listenerCount('events'), 0);
  assert.equal(app.listenerCount('activate'), 0);
  assert.equal(clock.timers.length, 0);
  controller.dispose();
});

test('a refresh after cleanup took the Tracker away is a no-op', (t) => {
  const { ctx, controller, trays } = setup(t);
  const menus = trays[0].menus;
  ctx.tracker = null;
  controller.refresh();
  assert.equal(trays[0].menus, menus);
});

test('a settings file that cannot be written keeps the choice for this run', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { ctx, controller, settingsPath } = setup(t);
  fs.mkdirSync(settingsPath);
  controller.setSetting('keepRunning', true);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(controller.settings.keepRunning, true);
  const event = closeEvent();
  ctx.win.emit('close', event);
  assert.equal(event.prevented, true);
});

test('unticking notify saves it beside keep running, and a restart reads it back', (t) => {
  const { controller, trays, settingsPath } = setup(t, { settings: JSON.stringify({ keepRunning: true }) });
  assert.deepEqual([controller.settings.notify, controller.notify, items(trays[0])[3].checked], [true, true, true],
    'a file from before the choice notifies');
  items(trays[0])[3].click({ checked: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), { keepRunning: true, notify: false });
  assert.deepEqual([controller.notify, items(trays[0])[3].checked], [false, false]);
  const again = setup(t, { settings: fs.readFileSync(settingsPath, 'utf8') });
  assert.equal(again.controller.notify, false);
});

test('without a tray to turn it back on, a saved notify off is not honored', (t) => {
  t.mock.method(console, 'warn', () => {});
  const { controller } = setup(t, { trayThrows: true, settings: JSON.stringify({ notify: false }) });
  assert.deepEqual([controller.settings.notify, controller.notify], [false, true]);
});
