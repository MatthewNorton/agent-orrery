// @ts-check
// Settings > Ship's log: how much the SHIP'S LOG records, as main keeps it (AU.trailSettings,
// src/main/trail/settings.js). Level 1 records signals only; level 2 also a session's title. Main
// sends each session a change of level retitles or untitles (TrailSessionView `title`), so the pane
// keeps only the choice; while the window is not on LIVE main sends none, so the pane has the log
// read again (A.reloadShipLog). The choice shown is the level main holds, asked each time Settings
// opens, and none while main has not said. A choice main could not save says so: a move to level 1
// holds there even when its save fails.
'use strict';

/** @import { TrailLevel, TrailSettingsResult } from '../../../types/contract' */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log-level.js');
  const S = A.state;
  const NOT_SAVED = "The ship's log setting could not be saved. Nothing changed.";
  const NOT_KNOWN = "The ship's log setting could not be saved, and the app could not say what it records now. Open Settings again to see.";
  const NOT_KEPT = "The ship's log records signals only now, but the choice could not be saved: it may record words again the next time the app starts.";

  /** @param {unknown} error */
  const logError = (error) => AUR.log('trailSettings err', AUR.errorText(error));
  /** @param {TrailSettingsResult} result @returns {TrailLevel | null} */
  const levelOf = (result) => (result.ok === true && (result.level === 1 || result.level === 2) ? result.level : null);
  /** The level main holds, or null with no answer. @param {{ level: TrailLevel }} [change] saved first */
  const ask = async (change) => levelOf(await AUR.settle(() => (change ? window.AU.trailSettings(change) : window.AU.trailSettings()), logError));

  A.wireLogLevel = function wireLogLevel() {
    const status = document.getElementById('log-level-status');
    /** @type {[HTMLInputElement | null, TrailLevel][]} */
    const found = [[/** @type {HTMLInputElement | null} */ (document.getElementById('log-level-1')), 1],
      [/** @type {HTMLInputElement | null} */ (document.getElementById('log-level-2')), 2]];
    if (!status || found.some(([input]) => !input)) return;
    const choices = /** @type {[HTMLInputElement, TrailLevel][]} */ (found);
    /** @type {TrailLevel | null} the level main holds; none until it says, or when it could not */
    let level = null;
    let saving = false;
    const show = () => { for (const [input, value] of choices) input.checked = value === level; };
    /** @param {string} message */
    const say = (message) => {
      status.textContent = message;
      status.classList.toggle('error', message !== '');
    };
    // Held still, never disabled: a disabled choice would drop the keyboard's place in the dialog.
    /** @param {boolean} held */
    const hold = (held) => {
      saving = held;
      for (const [input] of choices) {
        if (held) input.setAttribute('aria-disabled', 'true');
        else input.removeAttribute('aria-disabled');
      }
    };
    const busy = { raise: () => hold(true), lower: () => hold(false) };

    /** @param {TrailLevel} next */
    async function choose(next) {
      if (saving || next === level) return show();
      const before = level;
      say('');
      await AUR.settleBusy(busy, async () => {
        const saved = await ask({ level: next });
        if (saved !== null) {
          level = saved;
          return;
        }
        level = await ask();
        say(level === null ? NOT_KNOWN : level === 1 && next === 1 ? NOT_KEPT : NOT_SAVED);
      }, logError);
      show();
      if (level !== before && S.playback.mode !== 'live') await A.reloadShipLog();
    }

    for (const [input, value] of choices) AUR.listen(input, 'change', () => choose(value));
    // A message is about the choice just made: Settings opened again starts without it.
    const dialog = document.getElementById('settings-dialog');
    if (dialog) AUR.listen(dialog, 'close', () => say(''));
    show();
    /** What main holds now, as Settings opens (app/project/settings.js): with no answer, no choice is shown. */
    A.syncLogLevel = async function syncLogLevel() {
      const held = await ask();
      if (saving) return;
      level = held;
      show();
    };
    A.syncLogLevel();
  };
})();
