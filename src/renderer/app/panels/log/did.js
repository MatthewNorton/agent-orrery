// @ts-check
// What a session did, at the top of its section in the SHIP'S LOG (app/panels/log/panel.js), in
// main's words (TrailSessionView `did`, src/main/trail/did.js): a line per planet it edited, a button
// that lights the planet when picked as a row does, with its files under it; then its tool, wait and
// drone lines, each only when main says one. Under them its Timeline, a disclosure that holds the
// session's rows: closed by default, open for every session while a filter other than All is
// chosen, and as the viewer left it through a redraw of the section. Every word goes in as text.
'use strict';

/**
 * @import { TrailDidPlanet, TrailSessionView } from '../../../../types/trail'
 * @typedef {{ planet: string | null, key: string | null, files: string[], more: number }} Pickable
 *   what picking a row or a planet line lights in the scene and lists under it
 * @typedef {{ button: HTMLElement, row: Pickable, list: HTMLElement, after: HTMLElement | null }} DrawnRow
 *   a pickable button, and where a picked row's files go (none for a planet line, whose files show)
 */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log/did.js');
  const S = A.state;

  /** A planet line's key, the same in each wording of its session. @param {TrailSessionView} session @param {TrailDidPlanet} planet */
  A.shipLogDidKey = (session, planet) => [session.id, 'did', planet.key ?? '', planet.planet ?? ''].join('|');

  /**
   * The DID of a session: its planet lines, picked through `pick` (app/panels/log/panel.js), with
   * their files, then its other lines.
   * @param {TrailSessionView} session @param {(key: string, row: Pickable) => void} pick
   * @returns {{ el: HTMLElement, lines: Map<string, DrawnRow> }}
   */
  A.shipLogDid = function shipLogDid(session, pick) {
    const { did } = session;
    const el = AUR.el('div', 'log-did');
    /** @type {Map<string, DrawnRow>} */
    const lines = new Map();
    for (const planet of did.planets) {
      const key = A.shipLogDidKey(session, planet);
      const row = { planet: planet.planet, key: planet.key, files: [], more: 0 };
      const button = el.appendChild(AUR.button('log-did-planet', null, () => pick(key, row)));
      button.dataset.key = key;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', [planet.planet === null ? '' : `Planet ${planet.planet}`, planet.words].filter(Boolean).join(': '));
      if (planet.planet !== null) button.appendChild(AUR.el('span', 'log-planet', planet.planet));
      button.appendChild(AUR.el('span', 'log-words', planet.words));
      lines.set(key, { button, row, list: el, after: null });
      if (!planet.files.length && !planet.more) continue;
      const files = el.appendChild(AUR.el('div', 'log-did-files'));
      for (const file of planet.files) files.appendChild(AUR.el('div', 'log-did-file', file)).title = file;
      if (planet.more) files.appendChild(AUR.el('div', 'log-files-more', `+ ${planet.more} more`));
    }
    if (did.morePlanets) el.appendChild(AUR.el('div', 'log-did-line', `+ ${AUR.counted(did.morePlanets, 'more planet')}`));
    for (const line of [did.noEdits, did.tools, did.waits, did.drones]) if (line) el.appendChild(AUR.el('div', 'log-did-line', line));
    return { el, lines };
  };

  /**
   * A session's Timeline: its button and the box its rows go in, open as the viewer last left it, or
   * else while a filter other than All is chosen.
   * @param {TrailSessionView} session @param {number} count the rows it holds
   * @returns {{ button: HTMLElement, body: HTMLElement }}
   */
  A.shipLogTimeline = function shipLogTimeline(session, count) {
    const log = S.shipLog;
    const body = AUR.el('div', 'log-rows');
    const button = AUR.button('log-timeline', null, () => {
      log.timelines.set(session.id, body.hidden);
      paint(body.hidden);
    });
    button.dataset.key = `${session.id}|timeline`; // a redraw gives it focus back (app/panels/log/panel.js drawSession)
    button.append(AUR.el('span', 'log-words', 'Timeline'), ' ', AUR.el('span', 'log-object', String(count)));
    /** @param {boolean} open */
    const paint = (open) => {
      button.setAttribute('aria-expanded', String(open));
      body.hidden = !open;
    };
    paint(log.timelines.get(session.id) ?? log.filter !== 'all');
    return { button, body };
  };
})();
