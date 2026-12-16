// @ts-check
'use strict';

// What the tray says: the live counts as text, and its menu as an Electron template. An agent
// needs you by the rule the desktop notification follows (shared/needs-you.js).

const { needsYou } = require('../shared/needs-you');
const { APP_NAME } = require('../shared/app-name');

/** @import { TraySettings } from './settings' */

/** @typedef {{ running: number, needsYou: number }} AgentCounts */

/**
 * Every live ship counts as running, drones and local models included, as in the agents rail.
 * @param {Iterable<{ attention?: import('../../types/contract').Attention | null }>} ships
 * @returns {AgentCounts}
 */
function countAgents(ships) {
  const counts = { running: 0, needsYou: 0 };
  for (const ship of ships) {
    counts.running++;
    if (needsYou(ship.attention)) counts.needsYou++;
  }
  return counts;
}

/** @param {AgentCounts} counts */
function statusLine({ running, needsYou: waiting }) {
  if (running === 0) return 'No agents running';
  const line = `${running} ${running === 1 ? 'agent' : 'agents'} running`;
  return waiting > 0 ? `${line} · ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : line;
}

/** @param {AgentCounts} counts */
function tooltipText(counts) {
  return `${APP_NAME}: ${statusLine(counts)}`;
}

/**
 * @param {{ counts: AgentCounts, settings: TraySettings | null, open: () => void,
 *   setSetting: (name: keyof TraySettings, on: boolean) => void, quit: () => void }} options
 *   `settings` is null where the tray offers no choices: the menu then has none.
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
function trayMenuTemplate({ counts, settings, open, setSetting, quit }) {
  /** @type {import('electron').MenuItemConstructorOptions} */
  const separator = { type: 'separator' };
  /** @type {(label: string, name: keyof TraySettings) => import('electron').MenuItemConstructorOptions} */
  const choice = (label, name) => ({
    label, type: 'checkbox', checked: Boolean(settings && settings[name]), click: (item) => setSetting(name, Boolean(item && item.checked)),
  });
  const choices = settings ? [
    choice('Keep running when the window is closed', 'keepRunning'),
    choice('Notify me when an agent needs you', 'notify'),
    separator,
  ] : [];
  return [
    { label: statusLine(counts), enabled: false },
    separator,
    { label: `Open ${APP_NAME}`, click: () => open() },
    separator,
    ...choices,
    { label: 'Quit', click: () => quit() },
  ];
}

module.exports = { countAgents, statusLine, tooltipText, trayMenuTemplate };
