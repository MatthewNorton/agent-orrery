// @ts-check
'use strict';

// Desktop notifications for agents that come to need you, raised by main from the live stream. A
// click brings the app's window forward and, in live, tells the page which agent it was for (an
// `attention-answer` event), and the page follows that agent and asks for its terminal
// (renderer app/chrome-hud.js). Electron's Notification class and the window come in from
// app-context.js, so this module loads without Electron.

const { NEEDS_YOU_LABELS, needsYou } = require('./shared/needs-you');
const { plainLine } = require('./shared/values');

/**
 * @import { AUEvent, Ship } from '../types/contract'
 * @typedef {Pick<import('electron').BrowserWindow, 'isDestroyed' | 'isMinimized' | 'restore' | 'show' | 'focus'>} NotifiedWindow
 * @typedef {{ id: string, name: string }} Shown
 */

const SHIP_THROTTLE_MS = 30_000;
const GLOBAL_THROTTLE_MS = 10_000;
// The owner's call: a banner that times out (on Windows after about 6 s) can no longer be clicked,
// so a notification stays until the viewer clicks or dismisses it. macOS ignores it.
const NOTIFICATION_TIMEOUT = /** @type {'never'} */ ('never');
// Electron may collect a shown notification nothing references, its click listener with it. The
// oldest past this many is closed, so no banner stays up that nothing listens to.
const NOTIFICATIONS_KEPT = 20;
// The most characters of a name a notification shows.
const NAME_LIMIT = 80;

/**
 * @param {{
 *   Notification: typeof import('electron').Notification | undefined,
 *   enabled: boolean,
 *   isLive: () => boolean,
 *   getWindow: () => NotifiedWindow | null,
 *   projectName: (projectId: string) => string,
 *   answer: (shown: Shown) => void,
 *   now?: () => number,
 *   warn?: (message: string) => void,
 * }} options `enabled` is false in every test mode, so no gate run puts a notification on the desktop.
 */
function createAttentionNotifier({ Notification, enabled, isLive, getWindow, projectName, answer, now = Date.now, warn = console.warn }) {
  /** @type {Map<string, Ship['attention']>} ship id -> the attention last seen for it */
  const attentionOf = new Map();
  /** @type {Map<string, number>} */
  const lastForShip = new Map();
  let lastAt = -Infinity;
  /** @type {Map<import('electron').Notification, string>} the shown ones, oldest first -> ship id */
  const kept = new Map();
  const failed = (what, error) => warn(`[notify] ${what} failed: ${error && error.message ? error.message : error}`);

  function supported() {
    try { return Boolean(enabled && Notification && Notification.isSupported()); } catch { return false; }
  }

  /** @param {import('electron').Notification} notification */
  function close(notification) {
    kept.delete(notification);
    try { notification.close(); } catch { /* already gone */ }
  }

  /** Closes the agent's notification: one left up would answer for an agent that no longer waits. */
  function closeFor(shipId) {
    for (const [notification, id] of [...kept]) if (id === shipId) close(notification);
  }

  /** @param {import('electron').Notification} notification @param {Shown} shown */
  function wire(notification, shown) {
    let answered = false;
    notification.on('close', () => kept.delete(notification));
    notification.on('click', () => {
      kept.delete(notification);
      try {
        const win = getWindow();
        if (!win || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        // History gets no answer: live batches do not reach the page there.
        if (answered || !isLive()) return;
        answered = true;
        answer(shown);
      } catch (error) {
        failed('notification click', error);
      }
    });
    kept.set(notification, shown.id);
  }

  /** @param {Ship} ship */
  function raise(ship) {
    if (!needsYou(ship.attention) || !isLive() || !supported()) return;
    const label = NEEDS_YOU_LABELS[ship.attention];
    const at = now();
    if (at - (lastForShip.get(ship.id) ?? -Infinity) < SHIP_THROTTLE_MS || at - lastAt < GLOBAL_THROTTLE_MS) return;
    /** @type {import('electron').Notification | null} */
    let notification = null;
    try {
      notification = new Notification({
        title: `${plainLine(ship.name, NAME_LIMIT)} needs you`,
        // Security: a project's name is a folder's, from a transcript: no line breaks or bidi overrides.
        body: `${label} · ${plainLine(projectName(ship.project), NAME_LIMIT)}`,
        timeoutType: NOTIFICATION_TIMEOUT,
      });
      wire(notification, { id: ship.id, name: ship.name });
      notification.show();
    } catch (error) {
      if (notification) kept.delete(notification);
      failed('notification', error);
      return;
    }
    // Only one that showed takes an older one's place. The agent's own earlier one is closed by now:
    // to come to need you again, it stopped needing you or departed first (observe).
    for (const oldest of kept.keys()) {
      if (kept.size <= NOTIFICATIONS_KEPT) break;
      close(oldest);
    }
    lastForShip.set(ship.id, at);
    lastAt = at;
  }

  return {
    /**
     * Sees every live batch, also while history shows, and raises a notification for an agent
     * whose attention goes from none to one that needs you (as the page did before), and closes
     * it once that agent no longer needs you or departs.
     * @param {AUEvent[]} batch
     */
    observe(batch) {
      for (const event of Array.isArray(batch) ? batch : []) {
        if (!event) continue;
        if (event.type === 'ship-departed') {
          attentionOf.delete(event.shipId);
          lastForShip.delete(event.shipId);
          closeFor(event.shipId);
        } else if ((event.type === 'ship-spawned' || event.type === 'ship-updated') && event.ship) {
          const previous = attentionOf.get(event.ship.id) ?? null;
          attentionOf.set(event.ship.id, event.ship.attention ?? null);
          if (!needsYou(event.ship.attention)) closeFor(event.ship.id);
          else if (event.type === 'ship-updated' && previous == null) raise(event.ship);
        }
      }
    },
    /** Closes the notifications still shown: once the app has quit, nothing would answer a click. */
    clear() {
      for (const notification of [...kept.keys()]) close(notification);
    },
    /** How many shown notifications are referenced, for the tests. */
    get keptCount() { return kept.size; },
  };
}

module.exports = { createAttentionNotifier, SHIP_THROTTLE_MS, GLOBAL_THROTTLE_MS, NOTIFICATIONS_KEPT, NOTIFICATION_TIMEOUT };
