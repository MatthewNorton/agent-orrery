// @ts-check
// A session's Timeline in the SHIP'S LOG (app/panels/log/panel.js): a disclosure under what the
// session did that holds its rows, newest first, each a button picked as a planet line is. The
// panel says whether it opens and hears when the viewer opens or closes it. Every word goes in as text.
'use strict';

/**
 * @import { TrailRowView, TrailSessionView } from '../../../../types/trail'
 * @import { DrawnRow, Pickable } from './panel.js'
 */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log/timeline.js');

  /**
   * A row's key, the same in each wording of its session: a work row's words grow and a wait's
   * change as it ends, so only an edit's planet, a drone's words and name or an end's words tell
   * rows of one time apart. Its parts are JSON, so no two run together.
   * @param {TrailSessionView} session @param {TrailRowView} row
   */
  A.shipLogRowKey = (session, row) => JSON.stringify([session.id, row.ts, row.kind,
    row.kind === 'edit' ? row.planet : row.kind === 'end' ? row.words : row.kind === 'drone' ? [row.words, row.object] : null]);

  /** A sentence and what it is about, as spans in `parent`. @param {HTMLElement} parent @param {string} words @param {string} object */
  A.shipLogSaid = function shipLogSaid(parent, words, object) {
    parent.appendChild(AUR.el('span', 'log-words', words));
    if (object) parent.append(' ', AUR.el('span', 'log-object', object));
  };

  /**
   * The Timeline of a session: its button, and the box that holds `rows` (those the filter lets
   * through), each picked through `pick`.
   * @param {TrailSessionView} session @param {TrailRowView[]} rows
   * @param {{ open: boolean, count: number, pick: (key: string, row: Pickable) => void, toggle: (open: boolean) => void }} options
   *   `count`: the rows the button says it holds; `toggle`: the viewer opened or closed it
   * @returns {{ button: HTMLElement, body: HTMLElement, rows: Map<string, DrawnRow> }}
   */
  A.shipLogTimeline = function shipLogTimeline(session, rows, { open, count, pick, toggle }) {
    const body = AUR.el('div', 'log-rows');
    const button = AUR.button('log-timeline', null, () => {
      paint(body.hidden);
      toggle(!body.hidden);
    });
    button.dataset.key = JSON.stringify([session.id, 'timeline']); // a redraw gives it focus back (panel.js drawSession)
    button.append(AUR.el('span', 'log-words', 'Timeline'), ' ', AUR.el('span', 'log-object', String(count)));
    /** @param {boolean} on */
    const paint = (on) => {
      button.setAttribute('aria-expanded', String(on));
      body.hidden = !on;
    };
    paint(open);
    const buttons = rows.map((row) => {
      const key = A.shipLogRowKey(session, row);
      const each = AUR.button('log-row', null, () => pick(key, row));
      each.dataset.key = key;
      each.setAttribute('aria-pressed', 'false');
      each.setAttribute('aria-label', [row.time, row.words, row.object].filter(Boolean).join(' ') + (row.planet ? `, planet ${row.planet}` : ''));
      each.appendChild(AUR.el('span', 'log-time', row.time));
      A.shipLogSaid(each.appendChild(AUR.el('span', 'log-text')), row.words, row.object);
      if (row.planet) each.appendChild(AUR.el('span', 'log-planet', row.planet));
      return body.appendChild(each);
    });
    const more = session.rowTotal > session.rows.length
      ? body.appendChild(AUR.el('div', 'log-more', `The newest ${session.rows.length} of ${session.rowTotal} entries`)) : null;
    /** @type {Map<string, DrawnRow>} */
    const drawn = new Map(rows.map((row, i) => [buttons[i].dataset.key || '', { button: buttons[i], row, list: body, after: buttons[i + 1] || more }]));
    return { button, body, rows: drawn };
  };
})();
