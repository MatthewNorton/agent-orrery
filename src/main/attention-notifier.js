// @ts-check
'use strict';

// Desktop notifications for agents that come to need you, raised by main from the live stream. A
// click brings the app's window forward and, in live, tells the page which agent it was for (an
// `attention-answer` event), and the page follows that agent and asks for its terminal
// (renderer app/chrome-hud.js). Electron's Notification class and the window come in from
// app-context.js, so this module loads without Electron.

const { NEEDS_YOU_LABELS, needsYou } = require('./shared/needs-you');
const { errorText, plainLine } = require('./shared/values');
const { showWindow } = require('./window');

/**
 * @import { AUEvent, Ship } from '../types/contract'
 * @import { ShownWindow as NotifiedWindow } from './window'
 * @typedef {{ id: string, name: string }} Shown
 */

const SHIP_THROTTLE_MS = 30_000;
const GLOBAL_THROTTLE_MS = 10_000;
// The owner's call: a banner that times out (on Windows after about 6 s) can no longer be clicked,
// so a notification stays until the viewer clicks or dismisses it. macOS ignores it.
const NOTIFICATION_TIMEOUT = 'never';
// Electron may collect a shown notification nothing references, its click listener with it. The
// oldest past this many is closed, so no banner stays up that nothing listens to.
const NOTIFICATIONS_KEPT = 20;
// The most characters of a name a notification shows.
const NAME_LIMIT = 80;

/**
 * @param {{
 *   Notification: typeof import('electron').Notification | undefined,
 *   isLive: () => boolean,
 *   getWindow: () => NotifiedWindow | null,
 *   projectName: (projectId: string) => string,
 *   answer: (shown: Shown) => void,
 *   enabled?: () => boolean,
 *   now?: () => number,
 * }} options `Notification` is undefined in every test mode, so no gate run puts one on the desktop.
 *   `enabled` is the viewer's choice (the tray's); while it says no, nothing is raised.
 */
function createAttentionNotifier({ Notification, isLive, getWindow, projectName, answer, enabled = () => true, now = Date.now }) {
  /** @type {Map<string, { attention: Ship['attention'], raisedAt: number }>} ship id -> what is known of it */
  const ships = new Map();
  let lastAt = -Infinity;
  /** @type {Map<string, import('electron').Notification>} ship id -> its shown one, oldest first */
  const kept = new Map();
  const failed = (what, error) => console.warn(`[notify] ${what} failed: ${errorText(error)}`);

  let supportFailed = false;

  function supported() {
    try {
      return Boolean(Notification && Notification.isSupported());
    } catch (error) {
      // Said once: the check runs for every agent that comes to need you.
      if (!supportFailed) failed('notification support check', error);
      supportFailed = true;
      return false;
    }
  }

  /** Closes the agent's notification: one left up would answer for an agent that no longer waits. */
  function close(shipId) {
    const notification = kept.get(shipId);
    if (!notification) return;
    kept.delete(shipId);
    try { notification.close(); } catch { /* already gone */ }
  }

  /** @param {import('electron').Notification} notification @param {Shown} shown */
  function wire(notification, shown) {
    let answered = false;
    const release = () => { if (kept.get(shown.id) === notification) kept.delete(shown.id); };
    notification.on('close', release);
    notification.on('click', () => {
      release();
      try {
        if (!showWindow(getWindow())) return;
        // History gets no answer: live batches do not reach the page there.
        if (answered || !isLive()) return;
        answered = true;
        answer(shown);
      } catch (error) {
        failed('notification click', error);
      }
    });
    kept.delete(shown.id);
    kept.set(shown.id, notification);
    return release;
  }

  /** @param {Ship} ship @param {{ raisedAt: number }} known */
  function raise(ship, known) {
    if (!needsYou(ship.attention) || !isLive() || !enabled() || !supported()) return;
    const label = NEEDS_YOU_LABELS[ship.attention];
    const at = now();
    // An agent's own throttle outlasts its notification: one that flickers in and out of needing you
    // (a slow tool call taken for a permission wait) raises one, not one each time.
    if (at - known.raisedAt < SHIP_THROTTLE_MS || at - lastAt < GLOBAL_THROTTLE_MS) return;
    let release = () => {};
    try {
      const notification = new Notification({
        title: `${plainLine(ship.name, NAME_LIMIT)} needs you`,
        // Security: a project's name is a folder's, from a transcript: no line breaks or bidi overrides.
        body: `${label} · ${plainLine(projectName(ship.project), NAME_LIMIT)}`,
        timeoutType: NOTIFICATION_TIMEOUT,
      });
      release = wire(notification, { id: ship.id, name: ship.name });
      notification.show();
    } catch (error) {
      release();
      failed('notification', error);
      return;
    }
    // Only one that showed takes an older one's place. The agent's own earlier one is closed by now:
    // to come to need you again, it stopped needing you or departed first (observe).
    for (const shipId of kept.keys()) {
      if (kept.size <= NOTIFICATIONS_KEPT) break;
      close(shipId);
    }
    known.raisedAt = at;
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
          ships.delete(event.shipId);
          close(event.shipId);
        } else if ((event.type === 'ship-spawned' || event.type === 'ship-updated') && event.ship) {
          const known = ships.get(event.ship.id) ?? { attention: null, raisedAt: -Infinity };
          const previous = known.attention;
          known.attention = event.ship.attention ?? null;
          ships.set(event.ship.id, known);
          if (needsYou(previous)) {
            if (!needsYou(known.attention)) close(event.ship.id);
          } else if (previous == null && event.type === 'ship-updated') {
            raise(event.ship, known);
          }
        }
      }
    },
    /** Closes the notifications still shown: once the app has quit, nothing would answer a click. */
    clear() {
      for (const shipId of kept.keys()) close(shipId);
    },
    /** How many shown notifications are referenced: the count NOTIFICATIONS_KEPT bounds. */
    get keptCount() { return kept.size; },
  };
}

module.exports = { createAttentionNotifier, SHIP_THROTTLE_MS, GLOBAL_THROTTLE_MS, NOTIFICATIONS_KEPT };
