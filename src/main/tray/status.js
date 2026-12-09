// @ts-check
'use strict';

// What the tray says: the live counts as text, and its menu as an Electron template. An agent
// needs you by the rule the desktop notification follows (shared/needs-you.js).

const { needsYou } = require('../shared/needs-you');

const APP_NAME = 'Agent Orrery';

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
 * @param {{ counts: AgentCounts, settings: import('./settings').TraySettings,
 *   open: () => void, setKeepRunning: (on: boolean) => void, quit: () => void }} options
 * @returns {import('electron').MenuItemConstructorOptions[]}
 */
function trayMenuTemplate({ counts, settings, open, setKeepRunning, quit }) {
  return [
    { label: statusLine(counts), enabled: false },
    { type: 'separator' },
    { label: `Open ${APP_NAME}`, click: () => open() },
    { type: 'separator' },
    {
      label: 'Keep running when the window is closed',
      type: 'checkbox',
      checked: settings.keepRunning,
      click: (item) => setKeepRunning(Boolean(item && item.checked)),
    },
    { type: 'separator' },
    { label: 'Quit', click: () => quit() },
  ];
}

module.exports = { APP_NAME, countAgents, statusLine, tooltipText, trayMenuTemplate };
