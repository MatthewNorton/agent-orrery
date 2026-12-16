// @ts-check
'use strict';

const path = require('path');
const { rendererUrl, hardenWebContents } = require('./window-security');
const { APP_NAME } = require('./shared/app-name');

const RENDERER_ENTRY_PATH = path.join(__dirname, '..', 'renderer', 'index.html');
const RENDERER_ENTRY_URL = rendererUrl(RENDERER_ENTRY_PATH);

// A renderer console line that fails a test run: an uncaught error, a resource that did not load,
// a boot failure, or the error of a page handler that AUR.listen caught and logged.
const RENDERER_ERRORS = new RegExp([
  'Uncaught', 'ReferenceError', 'TypeError', 'SyntaxError', 'is not defined',
  'Failed to load resource', 'boot-failure', 'handler failed',
].join('|'), 'i');

// Electron is resolved at call time: ipc/guards.js imports RENDERER_ENTRY_URL, and
// unit tests load the ipc modules under plain Node, where the electron package throws.
/** @param {Pick<typeof import('electron'), 'app' | 'BrowserWindow'>} [electron] */
function createWindow(ctx, electron = require('electron')) {
  const { app, BrowserWindow } = electron;
  const win = new BrowserWindow({
    width: ctx.flags.providerTest || ctx.flags.historyTest || ctx.flags.controlTest ? 1200 : 1680,
    height: ctx.flags.providerTest || ctx.flags.historyTest || ctx.flags.controlTest ? 720 : 980,
    minWidth: 1200,
    minHeight: 720,
    backgroundColor: '#04050a',
    autoHideMenuBar: true,
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Visual runners can execute from an occluded desktop session. Keep
      // their render loop alive so debug-ready can observe a completed frame.
      backgroundThrottling: !ctx.flags.testMode,
      // Test runs keep their storage in memory, so the viewer's saved preferences (graphics,
      // folded panels, focus) never shape what a gate sees.
      partition: ctx.flags.testMode ? 'orrery-test' : undefined,
    },
  });
  hardenWebContents(win.webContents, RENDERER_ENTRY_URL);

  if (ctx.flags.testMode) {
    // Register load diagnostics before navigation starts. A warm renderer can
    // finish loading while the synchronous tracker setup (ctx.start) is still
    // running; attaching these after loadFile() can miss did-finish-load and
    // leave the visual harness waiting forever.
    // Newer Electron puts level and message on the first argument; older builds pass
    // them only positionally (event, level, message).
    win.webContents.on('console-message', (...args) => {
      const d = /** @type {{ level?: string | number, message: string } | undefined} */ (
        args.find((a) => a && typeof a === 'object' && 'message' in a)
      );
      const msg = d ? `${d.level ?? ''} ${d.message}` : `${args[1] ?? ''} ${args[2] ?? ''}`;
      console.log(`[renderer] ${msg}`);
      if (RENDERER_ERRORS.test(msg)) ctx.harness.rendererTestErrors.push(msg);
    });
    win.webContents.once('did-finish-load', () => ctx.harness.runTestMode());
    win.webContents.on('did-fail-load', (e, code, desc) => {
      console.error(`did-fail-load: ${code} ${desc}`);
      app.exit(1);
    });
  }
  win.loadFile(RENDERER_ENTRY_PATH);
  return win;
}

/**
 * @typedef {Pick<import('electron').BrowserWindow, 'isDestroyed' | 'isMinimized' | 'restore' | 'show' | 'focus'>} ShownWindow
 */

/**
 * Brings the window back: restored, shown and focused. False when there is no window to show.
 * The tray, a second launch and a notification's click all bring it back through here.
 * @param {ShownWindow | null | undefined} win
 */
function showWindow(win) {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}

/**
 * @typedef {ShownWindow & Pick<import('electron').BrowserWindow,
 *   'on' | 'once' | 'hide' | 'isFullScreen' | 'setFullScreen'>} LifeWindow
 */

/**
 * The window's life, decided here alone: a quit or the end of the session marks the app quitting; a
 * close hides the window instead while the tray keeps the app running and no quit is under way; a
 * second launch and macOS's activate bring it back. Call once the window exists.
 * @param {{ win: LifeWindow | null, tray: { keepRunning: boolean } | null, quitting: boolean }} ctx
 * @param {{ app: Pick<import('electron').App, 'on'>, platform?: NodeJS.Platform }} options
 */
function attachWindowLife(ctx, { app, platform = process.platform }) {
  const show = () => showWindow(ctx.win);
  app.on('before-quit', () => { ctx.quitting = true; });
  app.on('second-instance', show);
  if (platform === 'darwin') app.on('activate', show);
  const win = ctx.win;
  if (!win || win.isDestroyed()) return;
  // Windows ends the session without before-quit; a held close would stall the logoff.
  win.on('session-end', () => { ctx.quitting = true; });
  win.on('close', (event) => {
    if (ctx.quitting || !ctx.tray || !ctx.tray.keepRunning) return;
    event.preventDefault();
    // macOS would leave a hidden fullscreen window's own space behind, black: leave it first.
    if (platform === 'darwin' && win.isFullScreen()) {
      win.once('leave-full-screen', () => win.hide());
      win.setFullScreen(false);
    } else {
      win.hide();
    }
  });
}

module.exports = { createWindow, showWindow, attachWindowLife, RENDERER_ENTRY_URL };
