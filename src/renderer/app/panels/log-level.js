// @ts-check
// Settings > Ship's log: how much the SHIP'S LOG records, as main keeps it (AU.trailSettings,
// src/main/trail/settings.js). Level 1 records signals only; level 2 also a session's title, which
// main then sends with the session (TrailSessionView `title`). A choice main could not save says so,
// and the choice before it stays chosen. Back at level 1 the titles the panel holds go at once.
'use strict';

/** @import { TrailLevel, TrailSettingsResult } from '../../../types/contract' */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log-level.js');
  const S = A.state;
  const NOT_SAVED = "The ship's log setting could not be saved. Nothing changed.";

  /** @param {unknown} error */
  const logError = (error) => AUR.log('trailSettings err', AUR.errorText(error));
  /** @param {TrailSettingsResult} result @returns {TrailLevel | null} */
  const levelOf = (result) => (result.ok === true && (result.level === 1 || result.level === 2) ? result.level : null);

  /** Main sends no title once back at level 1: the ones the panel holds are let go and the list drawn again. */
  function dropTitles() {
    const log = S.shipLog;
    for (const session of log.trail ? log.trail.sessions : []) session.title = null;
    for (const ev of log.recent) if (ev.session) ev.session.title = null;
    log.drawn = null;
    A.renderShipLog();
  }

  A.wireLogLevel = function wireLogLevel() {
    const status = document.getElementById('log-level-status');
    /** @type {[HTMLInputElement | null, TrailLevel][]} */
    const found = [[/** @type {HTMLInputElement | null} */ (document.getElementById('log-level-1')), 1],
      [/** @type {HTMLInputElement | null} */ (document.getElementById('log-level-2')), 2]];
    if (!status || found.some(([input]) => !input)) return;
    const choices = /** @type {[HTMLInputElement, TrailLevel][]} */ (found);
    /** @type {TrailLevel} the level main holds, as far as the page knows */
    let level = 1;
    let saving = false;
    const show = () => { for (const [input, value] of choices) input.checked = value === level; };

    /** @param {TrailLevel} next */
    async function choose(next) {
      if (saving || next === level) return show();
      saving = true;
      for (const [input] of choices) input.disabled = true;
      status.textContent = '';
      status.classList.remove('error');
      const saved = levelOf(await AUR.settle(() => window.AU.trailSettings({ level: next }), logError));
      saving = false;
      for (const [input] of choices) input.disabled = false;
      if (saved === null) {
        status.textContent = NOT_SAVED;
        status.classList.add('error');
      } else {
        if (saved === 1 && level === 2) dropTitles();
        level = saved;
      }
      show();
    }

    for (const [input, value] of choices) AUR.listen(input, 'change', () => choose(value));
    show();
    // What main holds; with no answer the page keeps level 1, the default, chosen.
    AUR.settle(() => window.AU.trailSettings(), logError).then((result) => {
      const held = levelOf(result);
      if (held !== null && !saving) level = held;
      show();
    });
  };
})();
