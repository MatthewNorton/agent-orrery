// @ts-check
'use strict';

// The tray icon: live counts from the Tracker, and the choice to keep running with the window
// closed. Built by main.js after ctx.start(), never in a test mode.

const path = require('node:path');
const { SETTINGS_FILE, readTraySettings, writeTraySettings } = require('./settings');
const { countAgents, tooltipText, trayMenuTemplate } = require('./status');
const { createTrayImage } = require('./icon');
const { errorText } = require('../shared/values');

/** @import { TraySettings } from './settings' */

const REFRESH_INTERVAL_MS = 1000;

/**
 * Runs `run` at most once per interval, trailing: a burst of calls is answered by one run.
 * @param {() => void} run
 * @param {number} intervalMs
 * @param {{ now?: () => number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [clock]
 */
function createThrottle(run, intervalMs, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null;
  let last = -Infinity;
  return {
    schedule() {
      if (pending) return;
      pending = setTimer(() => {
        pending = null;
        last = now();
        run();
      }, Math.max(0, last + intervalMs - now()));
      if (pending && typeof pending.unref === 'function') pending.unref();
    },
    cancel() {
      if (pending) clearTimer(pending);
      pending = null;
    },
  };
}

/**
 * Brings the window back: restored, shown and focused. False when there is no window to show.
 * @param {Electron.BrowserWindow | null | undefined} win
 */
function showWindow(win) {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}

/**
 * Closing the window hides it only when the owner asked for that and the tray is there to bring it
 * back; a real quit always closes.
 * @param {{ keepRunning: boolean, quitting: boolean, hasTray: boolean }} state
 */
function shouldHideOnClose({ keepRunning, quitting, hasTray }) {
  return keepRunning && !quitting && hasTray;
}

/**
 * @param {any} ctx the app context: win, tracker, quitting
 * @param {{ electron?: Pick<typeof import('electron'), 'app' | 'Menu' | 'Tray' | 'nativeImage'>,
 *   platform?: NodeJS.Platform, settingsPath?: string,
 *   clock?: Parameters<typeof createThrottle>[2] }} [options]
 */
function createTrayController(ctx, options = {}) {
  const { electron = require('electron'), platform = process.platform, clock } = options;
  const { app, Menu, Tray, nativeImage } = electron;
  const settingsPath = options.settingsPath || path.join(app.getPath('userData'), SETTINGS_FILE);
  /** @type {TraySettings} */
  let settings = readTraySettings(settingsPath);
  const tracker = ctx.tracker;
  let tray = null;
  let shown = '';

  const open = () => showWindow(ctx.win);
  const quit = () => app.quit();

  /** @param {boolean} on */
  function setKeepRunning(on) {
    settings = { ...settings, keepRunning: on };
    try { writeTraySettings(settingsPath, settings); } catch (error) {
      console.warn(`[tray] could not save the tray settings: ${errorText(error)}`);
    }
    refresh();
  }

  function refresh() {
    if (!tray || tray.isDestroyed() || !ctx.tracker) return;
    const counts = countAgents(ctx.tracker.ships.values());
    const key = JSON.stringify([counts, settings]);
    if (key === shown) return;
    shown = key;
    tray.setToolTip(tooltipText(counts));
    // Linux indicators often show neither the tooltip nor a click: the menu's status line is
    // the count there, so the menu is rebuilt with it.
    tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate({ counts, settings, open, setKeepRunning, quit })));
  }

  const throttle = createThrottle(refresh, REFRESH_INTERVAL_MS, clock);
  const onEvents = () => throttle.schedule();
  /** @param {Electron.Event} event */
  const onClose = (event) => {
    if (!shouldHideOnClose({ keepRunning: settings.keepRunning, quitting: ctx.quitting === true, hasTray: Boolean(tray) })) return;
    event.preventDefault();
    ctx.win.hide();
  };
  // Windows ends the session without before-quit; a held close would stall the logoff.
  const onSessionEnd = () => { ctx.quitting = true; };

  try {
    tray = new Tray(createTrayImage(nativeImage, platform));
  } catch (error) {
    console.warn(`[tray] no tray on this desktop: ${errorText(error)}`);
    tray = null;
  }
  if (tray) {
    // macOS opens the menu on a click; Windows and Linux open the window.
    if (platform !== 'darwin') tray.on('click', open);
    refresh();
    if (tracker) tracker.on('events', onEvents);
  }
  if (ctx.win && !ctx.win.isDestroyed()) {
    ctx.win.on('close', onClose);
    ctx.win.on('session-end', onSessionEnd);
  }
  app.on('activate', open);

  return {
    get tray() { return tray; },
    get settings() { return settings; },
    refresh,
    setKeepRunning,
    dispose() {
      throttle.cancel();
      if (tracker) tracker.off('events', onEvents);
      app.off('activate', open);
      if (tray && !tray.isDestroyed()) tray.destroy();
      tray = null;
    },
  };
}

module.exports = { createThrottle, showWindow, shouldHideOnClose, createTrayController };
