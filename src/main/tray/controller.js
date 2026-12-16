// @ts-check
'use strict';

// The tray icon: live counts from the Tracker, and the two choices the app asks the tray about:
// keep running with the window closed (window.js attachWindowLife) and whether a needs-you
// notification shows (app-context.js). Built by main.js after ctx.start(), never in a test mode; it
// takes the live batches from app-context.js and adds no listener to the window or the app.

const path = require('node:path');
const { SETTINGS_FILE, readTraySettings, writeTraySettings } = require('./settings');
const { countAgents, tooltipText, trayMenuTemplate } = require('./status');
const { createTrayImage } = require('./icon');
const { errorText } = require('../shared/values');
const { showWindow } = require('../window');
const { createThrottle } = require('../shared/throttle');

/**
 * @import { TraySettings } from './settings'
 * @import { ShownWindow } from '../window'
 * @import { Attention } from '../../types/contract'
 * @typedef {{ win: ShownWindow | null,
 *   tracker: { ships: { values(): Iterable<{ attention?: Attention | null }> } } | null }} TrayContext
 */

const REFRESH_INTERVAL_MS = 1000;

/**
 * @param {TrayContext} ctx what the tray reads of the app context, at the time it needs it
 * @param {{ electron?: Pick<typeof import('electron'), 'app' | 'Menu' | 'Tray' | 'nativeImage'>,
 *   platform?: NodeJS.Platform, settingsPath?: string, testMode?: boolean }} [options]
 */
function createTrayController(ctx, options = {}) {
  // Test modes stay without a tray, and never read its settings, so the gates see the same app
  // every run.
  if (options.testMode) return null;
  const { electron = require('electron'), platform = process.platform } = options;
  const { app, Menu, Tray, nativeImage } = electron;
  const settingsPath = options.settingsPath || path.join(app.getPath('userData'), SETTINGS_FILE);
  /** @type {TraySettings} */
  let settings = readTraySettings(settingsPath);
  /** @type {Electron.Tray | null} */
  let tray = null;
  let shown = '';
  let failure = '';

  // Linux indicators may never show the tray, and nothing could then bring a hidden window back or
  // turn notifications on again: the choices are offered, and honored, everywhere else.
  const offered = () => (tray && platform !== 'linux' ? settings : null);
  const open = () => showWindow(ctx.win);
  const quit = () => app.quit();

  /**
   * @param {keyof TraySettings} name
   * @param {boolean} on
   */
  function setSetting(name, on) {
    settings = { ...settings, [name]: on };
    try { writeTraySettings(settingsPath, settings); } catch (error) {
      console.warn(`[tray] could not save the tray settings: ${errorText(error)}`);
    }
    refresh();
  }

  // Runs from the throttle's timer, a menu click and construction: a failure is logged (once per
  // cause), never thrown into Electron, and not remembered as shown; it is tried again within the
  // interval, batch or no batch, so an idle app is not left without its menu.
  function refresh() {
    try {
      if (!tray || tray.isDestroyed() || !ctx.tracker) return;
      const counts = countAgents(ctx.tracker.ships.values());
      const key = JSON.stringify([counts, settings]);
      if (key === shown) return;
      tray.setToolTip(tooltipText(counts));
      // Linux indicators often show neither the tooltip nor a click: the menu's status line is
      // the count there, so the menu is rebuilt with it.
      tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate({ counts, settings: offered(), open, setSetting, quit })));
      shown = key;
      failure = '';
    } catch (error) {
      const cause = errorText(error);
      if (cause !== failure) console.warn(`[tray] count refresh failed: ${cause}`);
      failure = cause;
      throttle.schedule();
    }
  }

  const throttle = createThrottle(refresh, REFRESH_INTERVAL_MS);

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
  }

  return {
    /** Whether a close hides the window: the tray's choice, where the tray offers it. */
    get keepRunning() { return offered()?.keepRunning ?? false; },
    /** Whether a needs-you notification may show: the tray's choice, where the tray offers it. */
    get notify() { return offered()?.notify ?? true; },
    /** A live batch came: the counts are read again, at most once a second. */
    observe() { throttle.schedule(); },
    dispose() {
      throttle.cancel();
      if (tray && !tray.isDestroyed()) tray.destroy();
      tray = null;
    },
  };
}

module.exports = { createTrayController };
