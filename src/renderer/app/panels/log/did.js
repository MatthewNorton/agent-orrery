// @ts-check
// What a session did, at the top of its section in the SHIP'S LOG (app/panels/log/panel.js), in
// main's words (TrailSessionView `did`, src/main/trail/did.js): a line per planet it edited, a button
// that lights the planet when picked as a row does, with its files under it, the planets past those
// listed before the edits no planet holds; then main's lines in main's order. Every word goes in as text.
'use strict';

/**
 * @import { TrailDidPlanet, TrailSessionView } from '../../../../types/trail'
 * @import { DrawnRow, Pickable } from './panel.js'
 */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log/did.js');

  /**
   * A planet line's key, the same in each wording of its session. Of the two lines no planet holds,
   * the one that names files is told from the one that only counts.
   * @param {TrailSessionView} session @param {TrailDidPlanet} planet
   */
  A.shipLogDidKey = (session, planet) => JSON.stringify([session.id, 'did', planet.key, planet.planet,
    planet.key === null && (planet.files.length > 0 || planet.more > 0)]);

  /**
   * Files as a list, each path whole in its title, and "+ N more" past them: a planet line's, and a
   * picked row's (app/panels/log/panel.js markRow).
   * @param {string[]} files @param {number} more @returns {HTMLElement}
   */
  A.shipLogFiles = function shipLogFiles(files, more) {
    const el = AUR.el('ul', 'log-files');
    el.setAttribute('aria-label', 'Files');
    for (const file of files) el.appendChild(AUR.el('li', '', file)).title = file;
    if (more) el.appendChild(AUR.el('li', 'log-files-more', `+ ${more} more`));
    return el;
  };

  /**
   * The summary of a session: its planet lines, picked through `pick` (app/panels/log/panel.js), with
   * their files, then its other lines.
   * @param {TrailSessionView} session @param {(key: string, row: Pickable) => void} pick
   * @returns {{ el: HTMLElement, lines: Map<string, DrawnRow> }}
   */
  A.shipLogDid = function shipLogDid(session, pick) {
    const { did } = session;
    const el = AUR.el('div', 'log-did');
    /** @type {Map<string, DrawnRow>} */
    const lines = new Map();
    let counted = !did.morePlanets;
    const more = () => {
      if (!counted) el.appendChild(AUR.el('div', 'log-did-line log-did-more', `+ ${AUR.counted(did.morePlanets, 'more planet')}`));
      counted = true;
    };
    for (const planet of did.planets) {
      if (planet.key === null) more();
      const key = A.shipLogDidKey(session, planet);
      const row = { planet: planet.planet, key: planet.key, files: [], more: 0 };
      const button = el.appendChild(AUR.button('log-did-planet', null, () => pick(key, row)));
      button.dataset.key = key;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', [planet.planet === null ? '' : `Planet ${planet.planet}`, planet.words].filter(Boolean).join(': '));
      if (planet.planet !== null) button.appendChild(AUR.el('span', 'log-planet', planet.planet));
      button.appendChild(AUR.el('span', 'log-words', planet.words));
      lines.set(key, { button, row, list: el, after: null });
      if (planet.files.length || planet.more) el.appendChild(A.shipLogFiles(planet.files, planet.more));
    }
    more();
    for (const line of did.lines) el.appendChild(AUR.el('div', `log-did-line is-${line.kind}`, line.words));
    return { el, lines };
  };
})();
