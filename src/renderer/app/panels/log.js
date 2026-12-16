// @ts-check
// The SHIP'S LOG in the system view's right rail: what each Claude Code and Codex session did in
// the project, newest session first, in main's words (src/main/trail/words.js). It takes the log a
// getSystem answer carries (SystemData.trail) as the system view opens, and in LIVE the `trail`
// events after it, each a session worded again at a newer revision of the log. A row is a button:
// picking it marks it, lists its files and lights its planet in the scene (the view's markPlanet).
// Export .md asks main to save the project's whole log as a file (AU.trailExport). Every word from
// main goes in as text, never as markup.
'use strict';

/**
 * @import { TrailEvent, TrailExportResult } from '../../../types/contract'
 * @import { TrailRowView, TrailSessionView, TrailView } from '../../../types/trail'
 */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log.js');
  const S = A.state;
  /** @type {[string, string][]} a filter's row kind ('all' for every row) and its chip */
  const FILTERS = [['all', 'All'], ['edit', 'Edits'], ['wait', 'Waits'], ['end', 'Endings']];
  // The trail events kept for a log fetched before they came: a few seconds of a busy project.
  const RECENT = 40;
  const NOTES = {
    none: "The ship's log could not be read.",
    empty: 'No log yet. Sessions in this project are logged as their agents work.',
    filtered: 'No entries of that kind in these sessions.',
  };

  /**
   * A row's key, the same in each wording of its session: a work row's words grow and a wait's
   * change as it ends, so only an edit's planet, a drone's or an end's words tell rows of one time apart.
   * @param {TrailSessionView} session @param {TrailRowView} row
   */
  const rowKey = (session, row) => [session.id, row.ts, row.kind,
    row.kind === 'edit' ? row.planet || '' : row.kind === 'end' || row.kind === 'drone' ? row.words : ''].join('|');
  const plural = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;

  /** @param {unknown} trail @returns {trail is TrailView} */
  const isLog = (trail) => Boolean(trail) && typeof trail === 'object' &&
    Array.isArray(/** @type {TrailView} */ (trail).sessions) && Number.isFinite(/** @type {TrailView} */ (trail).rev);

  /**
   * One trail event into the log shown: the session it words, when that wording is newer than the
   * one held (a session the answer did not hold counts as worded at the answer's revision).
   * @param {TrailEvent} ev @returns {boolean} whether the log changed
   */
  function merge(ev) {
    const log = S.shipLog;
    if (!log.trail || ev.project !== log.projectId || !ev.session || !Number.isFinite(ev.rev)) return false;
    const id = ev.session.id;
    if (ev.rev <= (log.revs.get(id) ?? log.trail.rev)) return false;
    log.revs.set(id, ev.rev);
    const sessions = log.trail.sessions.filter((session) => session.id !== id);
    sessions.push(ev.session);
    sessions.sort((a, b) => b.to - a.to);
    log.trail.sessions = sessions;
    if (ev.rev > log.totalRev) {
      log.totalRev = ev.rev;
      log.trail.total = ev.total;
    }
    return true;
  }

  /** A LIVE trail event (app/store.js): kept a while, and merged when its project is shown. @param {TrailEvent} ev */
  A.takeShipLogEvent = function takeShipLogEvent(ev) {
    const log = S.shipLog;
    log.recent.push(ev);
    if (log.recent.length > RECENT) log.recent.splice(0, log.recent.length - RECENT);
    merge(ev);
  };

  /**
   * As a view opens (app/boot.js): the system view's data, `{ projectId, system }`, whose answer
   * carries the project's log, or null for any other view, which hides the panel.
   * @param {object | null} data
   */
  A.showShipLog = function showShipLog(data) {
    const log = S.shipLog;
    const shown = /** @type {{ projectId?: unknown, system?: { trail?: unknown } | null } | null} */ (data);
    const projectId = shown && typeof shown.projectId === 'string' ? shown.projectId : null;
    const trail = projectId && shown && shown.system ? shown.system.trail : null;
    log.projectId = projectId;
    log.trail = isLog(trail) ? { ...trail, sessions: trail.sessions.slice() } : null;
    log.revs = new Map();
    log.totalRev = log.trail ? log.trail.rev : 0;
    log.picked = null;
    for (const ev of log.recent) merge(ev);
    if (!log.els) return;
    log.els.panel.classList.toggle('hidden', !projectId);
    if (log.els.compact) log.els.compact.classList.toggle('hidden', !projectId);
    A.renderShipLog();
  };

  /**
   * Picks a row, or lets it go when it is the one picked: the row is marked, its files listed and
   * its planet lit in the system view.
   * @param {string} key @param {TrailRowView} row
   */
  function pick(key, row) {
    const log = S.shipLog;
    log.picked = log.picked === key ? null : key;
    const view = S.current.view === 'system' ? S.activeView : null;
    if (view) view.markPlanet(log.picked && row.planet !== null ? row.key : null, row.planet);
    A.renderShipLog();
  }

  /**
   * One row: its time, its sentence and what it is about, and its planet; a picked row's files below.
   * @param {HTMLElement} list @param {TrailSessionView} session @param {TrailRowView} row
   * @param {Map<string, HTMLElement>} buttons the rows drawn, by key
   */
  function addRow(list, session, row, buttons) {
    const key = rowKey(session, row);
    const picked = S.shipLog.picked === key;
    const button = AUR.button('log-row' + (picked ? ' is-picked' : ''), null, () => pick(key, row));
    button.dataset.key = key;
    button.setAttribute('aria-pressed', String(picked));
    button.setAttribute('aria-label', [row.time, row.words, row.object].filter(Boolean).join(' ') +
      (row.planet ? `, planet ${row.planet}` : ''));
    button.appendChild(AUR.el('span', 'log-time', row.time));
    const text = button.appendChild(AUR.el('span', 'log-text'));
    text.appendChild(AUR.el('span', 'log-words', row.words));
    if (row.object) text.append(' ', AUR.el('span', 'log-object', row.object));
    if (row.planet) button.appendChild(AUR.el('span', 'log-planet', row.planet));
    list.appendChild(button);
    buttons.set(key, button);
    if (!picked || (!row.files.length && !row.more)) return;
    const files = list.appendChild(AUR.el('ul', 'log-files'));
    files.setAttribute('aria-label', 'Files');
    for (const file of row.files) files.appendChild(AUR.el('li', '', file));
    if (row.more) files.appendChild(AUR.el('li', 'log-files-more', `+ ${row.more} more`));
  }

  /**
   * One session: its provider's mark, its ship and how it ended; its span, model and stats; where it
   * left off; then its rows the filter lets through. Null when the filter lets none through.
   * @param {TrailSessionView} session @param {Map<string, HTMLElement>} buttons
   */
  function sessionEl(session, buttons) {
    const filter = S.shipLog.filter;
    const rows = session.rows.filter((row) => filter === 'all' || row.kind === filter);
    if (!rows.length && filter !== 'all') return null;
    const el = AUR.el('section', 'log-session');
    el.setAttribute('aria-label', session.ship);
    const head = el.appendChild(AUR.el('div', 'log-head'));
    head.appendChild(AUR.el('span', 'log-dot')).style.background = AUR.providerMeta(session.provider).color;
    head.appendChild(AUR.el('span', 'log-ship', session.ship));
    if (session.kind === 'drone') head.appendChild(AUR.el('span', 'log-drone', session.parent ? `drone of ${session.parent}` : 'drone'));
    head.appendChild(AUR.el('span', `log-ending is-${session.ending}`, session.endingText));
    el.appendChild(AUR.el('div', 'log-meta', [session.span, session.model].filter(Boolean).join(' · ')));
    el.appendChild(AUR.el('div', 'log-meta', session.stats));
    if (session.leftOff) {
      const box = el.appendChild(AUR.el('div', 'log-left-off'));
      box.appendChild(AUR.el('div', 'log-left-off-label', 'Where it left off'));
      const line = box.appendChild(AUR.el('div', 'log-left-off-line'));
      line.append(AUR.el('span', 'log-time', session.leftOff.time), ' ', AUR.el('span', 'log-words', session.leftOff.words));
      if (session.leftOff.object) line.append(' ', AUR.el('span', 'log-object', session.leftOff.object));
    }
    const list = el.appendChild(AUR.el('div', 'log-rows'));
    for (const row of rows) addRow(list, session, row, buttons);
    if (session.rowTotal > session.rows.length) {
      el.appendChild(AUR.el('div', 'log-more', `The newest ${session.rows.length} of ${session.rowTotal} entries`));
    }
    return el;
  }

  /** Draws the log of the project shown, keeping the list's place and the row that had focus. */
  A.renderShipLog = function renderShipLog() {
    const log = S.shipLog, els = log.els;
    if (!els || !log.projectId) return;
    const trail = log.trail;
    const sessions = trail ? trail.sessions : [];
    els.project.textContent = A.projectName(log.projectId);
    els.count.textContent = !trail ? '' : sessions.length < trail.total
      ? `${sessions.length} of ${trail.total} sessions` : plural(trail.total, 'session');
    A.setRailCount('log', trail ? trail.total : 0, sessions.length === 0);
    els.exportButton.disabled = !trail || trail.total === 0;

    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    const focused = active && active !== els.list && els.list.contains(active) ? active.dataset.key || '' : null;
    const scroll = els.list.scrollTop;
    AUR.clear(els.list);
    /** @type {Map<string, HTMLElement>} */
    const buttons = new Map();
    for (const session of sessions) {
      const el = sessionEl(session, buttons);
      if (el) els.list.appendChild(el);
    }
    const note = !trail ? NOTES.none : !sessions.length ? NOTES.empty : !buttons.size && log.filter !== 'all' ? NOTES.filtered : '';
    if (note) els.list.appendChild(AUR.el('div', 'empty-note', note));
    els.list.scrollTop = scroll;
    if (focused !== null) (buttons.get(focused) || els.list).focus();
  };

  A.wireShipLog = function wireShipLog() {
    const [panel, list, project, count, tools] = ['log-panel', 'log-list', 'log-project', 'log-count', 'log-tools']
      .map((id) => document.getElementById(id));
    if (!panel || !list || !project || !count || !tools) return;
    list.tabIndex = -1; // focus falls back here when the row that had it is gone
    const chips = tools.appendChild(AUR.el('div', 'chips'));
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Kinds of entry');
    /** @type {[HTMLElement, string][]} */
    const pairs = FILTERS.map(([key, label]) => [chips.appendChild(AUR.button('btn btn--line chip', label)), key]);
    const press = AUR.choiceButtons(pairs, (/** @type {string} */ key) => {
      S.shipLog.filter = key;
      press(key);
      A.renderShipLog();
    });
    press(S.shipLog.filter);
    const exportButton = /** @type {HTMLButtonElement} */ (tools.appendChild(AUR.button('btn btn--line chip log-export', 'Export .md', exportLog)));
    exportButton.title = "Save this project's whole log as a Markdown file";
    S.shipLog.els = { panel, list, project, count, tools, exportButton, compact: document.getElementById('compact-log-button') };
  };

  /** @type {Record<string, string>} what the toast says for each failure; anything else failed */
  const EXPORT_NOTES = {
    BUSY: "An export of the ship's log is already open.",
    UNKNOWN_PROJECT: "The ship's log does not know this project.",
    EMPTY: "The ship's log has nothing for this project yet.",
  };

  /**
   * Export .md: main words the project's whole log, asks where to save it and writes it; the toast
   * says how it went, and nothing when the viewer canceled.
   */
  async function exportLog() {
    const log = S.shipLog;
    const projectId = log.projectId;
    if (!projectId || log.exporting) return;
    log.exporting = true;
    /** @type {TrailExportResult} */
    let result;
    try {
      result = await AUR.settle(() => window.AU.trailExport(projectId), (/** @type {any} */ error) => AUR.log('trailExport err', error && error.message));
    } finally {
      log.exporting = false;
    }
    if (result.ok === true) {
      A.showToast(typeof result.name === 'string' && result.name ? `Saved the ship's log as ${result.name}.` : "Saved the ship's log.");
    } else if (result.code !== 'CANCELED') {
      A.showToast(EXPORT_NOTES[String(result.code)] || "The ship's log could not be exported.");
    }
  }
})();
