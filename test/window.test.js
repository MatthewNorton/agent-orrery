'use strict';

// src/main/window.js: the app window, and the check that fails a test run on a renderer error.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWindow, showWindow, attachWindowLife } = require('../src/main/window');
const { runRenderer, settled } = require('./support/renderer-source');
const { fakeDocument, fakeElement } = require('./support/fake-dom');
const { focusableWindow } = require('./support/main-wiring');

// Electron with a window that loads nothing and keeps the listeners on its web contents.
function fakeElectron() {
  class BrowserWindow {
    constructor() {
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
    }
    loadFile() {}
  }
  return { app: { exit() {} }, BrowserWindow };
}

// What util.js's AUR.listen writes to the console when each of `listeners` fails, a line each as
// Chromium hands it to the main process: the console.log arguments joined by spaces.
async function listenerLines(listeners) {
  const window = {}, lines = [];
  const pageConsole = { log: (...args) => lines.push(args.join(' ')) };
  runRenderer('util.js', { window, document: fakeDocument(), console: pageConsole });
  for (const listener of listeners) {
    const node = fakeElement('button');
    window.AUR.listen(node, 'click', listener);
    assert.deepEqual(await settled(() => node.fire('click')), [], 'the failure is handled');
  }
  return lines;
}

test('a test run fails on the error of a page handler that AUR.listen logged', async (t) => {
  const lines = await listenerLines([
    () => { throw new Error('render failed'); },
    async () => { throw new Error('answer failed'); },
    () => { throw 'not an Error'; },
  ]);
  assert.equal(lines.length, 3);
  const ctx = { flags: { testMode: true }, harness: { rendererTestErrors: [], runTestMode() {} } };
  t.mock.method(console, 'log', () => {});
  const win = createWindow(ctx, fakeElectron());
  const diagnostic = '[AUR] [worlds] map workers unavailable; maps are made on the main thread at up to 1024 × 512';
  for (const message of [...lines, diagnostic]) win.webContents.emit('console-message', { level: 'info', message });
  assert.deepEqual(ctx.harness.rendererTestErrors, lines.map((line) => `info ${line}`));
});

test('showWindow restores, shows and focuses; a missing or destroyed window is left alone', () => {
  const win = focusableWindow();
  win.minimized = true;
  assert.equal(showWindow(win), true);
  assert.deepEqual(win.calls, ['restore', 'show', 'focus']);
  win.calls = [];
  assert.equal(showWindow(win), true);
  assert.deepEqual(win.calls, ['show', 'focus'], 'a hidden window comes back without a restore');
  win.destroyed = true;
  win.calls = [];
  assert.equal(showWindow(win), false);
  assert.deepEqual(win.calls, []);
  assert.equal(showWindow(null), false);
});

// ---------- attachWindowLife: close, quit and reopen ----------

function lifeWindow() {
  const win = focusableWindow();
  Object.assign(win, { fullScreen: false });
  win.hide = () => win.calls.push('hide');
  win.isFullScreen = () => win.fullScreen;
  win.setFullScreen = (on) => { win.calls.push(`fullscreen ${on}`); };
  return win;
}

function life({ platform = 'win32', keepRunning = true, win = lifeWindow() } = {}) {
  const app = new EventEmitter();
  const ctx = { win, tray: { keepRunning }, quitting: false };
  attachWindowLife(ctx, { app, platform });
  const close = () => {
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    win.emit('close', event);
    return event.prevented;
  };
  return { app, ctx, win, close };
}

test('a close hides the window only while the tray keeps running and no quit is under way', () => {
  const on = life();
  assert.equal(on.close(), true);
  assert.deepEqual(on.win.calls, ['hide']);
  const off = life({ keepRunning: false });
  assert.deepEqual([off.close(), off.win.calls], [false, []]);
  const noTray = life();
  noTray.ctx.tray = null;
  assert.deepEqual([noTray.close(), noTray.win.calls], [false, []], 'cleanup took the tray away');
});

test('after before-quit, or the end of the Windows session, a close closes', () => {
  for (const [from, event] of [['app', 'before-quit'], ['win', 'session-end']]) {
    const state = life();
    state[from].emit(event);
    assert.equal(state.ctx.quitting, true, event);
    assert.deepEqual([state.close(), state.win.calls], [false, []], event);
  }
});

test('a second launch, and macOS activate, bring back a hidden or minimized window', () => {
  for (const [platform, event] of [['win32', 'second-instance'], ['darwin', 'second-instance'], ['darwin', 'activate']]) {
    const hidden = life({ platform });
    hidden.app.emit(event);
    assert.deepEqual(hidden.win.calls, ['show', 'focus'], `${platform} ${event} hidden`);
    const minimized = life({ platform });
    minimized.win.minimized = true;
    minimized.app.emit(event);
    assert.deepEqual(minimized.win.calls, ['restore', 'show', 'focus'], `${platform} ${event} minimized`);
  }
  const windows = life({ platform: 'win32' });
  assert.equal(windows.app.listenerCount('activate'), 0, 'activate is macOS\'s');
});

test('with no window, or a destroyed one, nothing happens', () => {
  const app = new EventEmitter();
  const ctx = { win: null, tray: { keepRunning: true }, quitting: false };
  attachWindowLife(ctx, { app, platform: 'darwin' });
  app.emit('second-instance');
  app.emit('activate');
  const gone = life({ platform: 'darwin' });
  gone.win.destroyed = true;
  gone.app.emit('second-instance');
  gone.app.emit('activate');
  assert.deepEqual(gone.win.calls, []);
});

test('on macOS a fullscreen window leaves fullscreen first and hides once it has', () => {
  const mac = life({ platform: 'darwin' });
  mac.win.fullScreen = true;
  assert.equal(mac.close(), true);
  assert.deepEqual(mac.win.calls, ['fullscreen false'], 'not hidden yet');
  mac.win.emit('leave-full-screen');
  assert.deepEqual(mac.win.calls, ['fullscreen false', 'hide']);
  const windows = life({ platform: 'win32' });
  windows.win.fullScreen = true;
  windows.close();
  assert.deepEqual(windows.win.calls, ['hide'], 'Windows hides a fullscreen window as it is');
});
