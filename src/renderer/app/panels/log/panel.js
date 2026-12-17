// @ts-check
// The SHIP'S LOG in the system view's right rail: what each Claude Code and Codex session did in
// the project, newest session first, in main's words (src/main/trail/words.js). It takes the log a
// getSystem answer carries (SystemData.trail) as the system view opens, and in LIVE the `trail`
// events after it, each a session worded again at a newer revision of the log, or one it let go.
// An event redraws only its session's section; the list is built only while the panel is open
// (folded or hidden, only its header line keeps up). A session leads with what it did, its rows in
// a Timeline under it (app/panels/log/did.js). A row or planet line is a button: picking it marks
// it, lists a row's files and lights its planet in the scene (the view's markPlanet); a session's
// route button draws where its edits went on the map (app/panels/log/route.js). Export .md asks main
// to save the project's whole log as a file (AU.trailExport). Every word from main goes in as text,
// never as markup.
'use strict';

/**
 * @import { TrailEvent, TrailExportResult } from '../../../../types/contract'
 * @import { TrailRowView, TrailSessionView, TrailView } from '../../../../types/trail'
 * @import { DrawnRow, Pickable } from './did.js'
 */

/** @typedef {{ el: HTMLElement, rows: Map<string, DrawnRow>, lines: Map<string, DrawnRow>, route: import('./route.js').RouteControl | null, timeline: HTMLElement }} DrawnSession */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log/panel.js');
  const S = A.state;
  /** @type {[string, string][]} a filter's row kind ('all' for every row) and its chip */
  const FILTERS = [['all', 'All'], ['edit', 'Edits'], ['wait', 'Waits'], ['end', 'Endings']];
  // The trail events kept for the log of a system being opened: a few seconds of a busy project.
  const RECENT = 40;
  // As many sessions as an answer holds (PANEL.sessions in src/main/trail/words.js).
  const SESSIONS = 20;
  const NOTES = {
    none: "The ship's log could not be read.",
    empty: 'No log yet. Sessions in this project are logged as their agents work.',
    filtered: 'No entries of that kind in these sessions.',
  };

  /**
   * A row's key, the same in each wording of its session: a work row's words grow and a wait's
   * change as it ends, so only an edit's planet, a drone's words and name or an end's words tell
   * rows of one time apart.
   * @param {TrailSessionView} session @param {TrailRowView} row
   */
  const rowKey = (session, row) => [session.id, row.ts, row.kind,
    row.kind === 'edit' ? row.planet || '' : row.kind === 'end' ? row.words : row.kind === 'drone' ? `${row.words}|${row.object}` : ''].join('|');
  /** The rows of a session the filter lets through. @param {TrailSessionView} session */
  const shownRows = (session) => session.rows.filter((row) => S.shipLog.filter === 'all' || row.kind === S.shipLog.filter);

  /** @param {unknown} trail @returns {trail is TrailView} */
  const isLog = (trail) => Boolean(trail) && typeof trail === 'object' &&
    Array.isArray(/** @type {TrailView} */ (trail).sessions) && Number.isFinite(/** @type {TrailView} */ (trail).rev);

  /**
   * One trail event into the log shown: the session it words, or takes away, when the event is
   * newer than what the panel holds of it (a session the answer did not hold counts as worded at the
   * answer's revision). With no log read, the event starts one. Its session is marked to redraw,
   * and so is one the newest SESSIONS no longer hold.
   * @param {TrailEvent} ev @returns {boolean} whether the log changed
   */
  function merge(ev) {
    const log = S.shipLog;
    if (ev.project !== log.projectId || typeof ev.id !== 'string' || !Number.isFinite(ev.rev)) return false;
    if (!log.trail) {
      if (!ev.session) return false;
      log.trail = { rev: 0, total: 0, sessions: [] };
    }
    const trail = log.trail;
    if (ev.rev <= (log.revs.get(ev.id) ?? trail.rev)) return false;
    const newest = Math.max(trail.rev, ...log.revs.values());
    log.revs.set(ev.id, ev.rev);
    const sessions = trail.sessions.filter((session) => session.id !== ev.id);
    if (ev.session) {
      sessions.push(ev.session);
      sessions.sort((a, b) => b.to - a.to);
    }
    for (const cut of sessions.splice(SESSIONS)) {
      log.revs.delete(cut.id);
      log.stale.add(cut.id);
    }
    trail.sessions = sessions;
    if (ev.rev > newest) trail.total = ev.total;
    log.stale.add(ev.id);
    return true;
  }

  /**
   * A LIVE trail event (app/store.js): merged when its project is shown, and kept a while when its
   * system is being opened, for a log main read before it.
   * @param {TrailEvent} ev
   */
  A.takeShipLogEvent = function takeShipLogEvent(ev) {
    const log = S.shipLog;
    if (ev.project === log.opening) {
      log.recent.push(ev);
      if (log.recent.length > RECENT) log.recent.shift();
    }
    merge(ev);
  };

  /** As a system starts to open (app/route.js): the trail events for its project are kept until it shows. @param {string} projectId */
  A.expectShipLog = function expectShipLog(projectId) {
    S.shipLog.opening = projectId;
    S.shipLog.recent = [];
  };

  /** Whether the last trail event for a session changed the log shown (app/chrome-queue.js). @param {TrailEvent} ev */
  A.shipLogChanged = (ev) => S.shipLog.stale.has(ev.id);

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
    Object.assign(log, {
      projectId, trail: isLog(trail) ? { ...trail, sessions: trail.sessions.slice() } : null,
      revs: new Map(), stale: new Set(), drawn: null, picked: null, route: null, timelines: new Map(), // a new view draws no route
    });
    for (const ev of log.recent) merge(ev);
    log.recent = [];
    log.opening = null;
    if (!log.els) return;
    log.els.panel.classList.toggle('hidden', !projectId);
    if (log.els.compact) log.els.compact.classList.toggle('hidden', !projectId);
    A.renderShipLog();
  };

  /**
   * Reads the shown project's log again from main and draws it: for a change main sends no `trail`
   * event for, which is every change while the window is not on LIVE (app/panels/log/level.js).
   */
  A.reloadShipLog = async function reloadShipLog() {
    const log = S.shipLog;
    const projectId = log.projectId;
    if (!projectId) return;
    const system = await AUR.fetchSystem(projectId);
    if (!system || log.projectId !== projectId) return;
    const trail = /** @type {{ trail?: unknown }} */ (system).trail;
    Object.assign(log, { trail: isLog(trail) ? { ...trail, sessions: trail.sessions.slice() } : null, revs: new Map(), stale: new Set(), drawn: null });
    A.renderShipLog();
  };

  /** The drawn row or planet line of a key, in any section drawn. @param {string} key */
  function drawnRow(key) {
    for (const section of S.shipLog.drawn?.values() || []) {
      const hit = section.rows.get(key) || section.lines.get(key);
      if (hit) return hit;
    }
    return null;
  }

  /** Marks a drawn row picked or not, with its files listed under it while picked. @param {DrawnRow | null} drawn @param {boolean} on */
  function markRow(drawn, on) {
    if (!drawn) return;
    const { button, row, list, after } = drawn;
    button.classList.toggle('is-picked', on);
    button.setAttribute('aria-pressed', String(on));
    S.shipLog.filesEl?.remove();
    S.shipLog.filesEl = null;
    if (!on || (!row.files.length && !row.more)) return;
    const el = AUR.el('ul', 'log-files');
    el.setAttribute('aria-label', 'Files');
    for (const file of row.files) el.appendChild(AUR.el('li', '', file));
    if (row.more) el.appendChild(AUR.el('li', 'log-files-more', `+ ${row.more} more`));
    S.shipLog.filesEl = list.insertBefore(el, after);
  }

  /**
   * Picks a row or planet line, or lets it go when it is the one picked: it is marked, a row's files
   * listed and its planet lit in the system view. Nothing else is drawn again.
   * @param {string} key @param {Pickable} row
   */
  function pick(key, row) {
    const log = S.shipLog;
    const before = log.picked;
    log.picked = before === key ? null : key;
    S.activeView.markPlanet(log.picked && row.planet !== null ? row.key : null, row.planet);
    if (before !== null) markRow(drawnRow(before), false);
    if (log.picked !== null) markRow(drawnRow(log.picked), true);
  }

  /** A sentence and what it is about, as spans in `parent`. @param {HTMLElement} parent @param {string} words @param {string} object */
  function said(parent, words, object) {
    parent.appendChild(AUR.el('span', 'log-words', words));
    if (object) parent.append(' ', AUR.el('span', 'log-object', object));
  }

  /**
   * One session: its provider's mark, its ship and how it ended; what it was asked (its title, which
   * main sends only while the log records words); its span, model and stats; where it left off; what
   * it did; then its Timeline of the rows the filter lets through. Null when the filter lets none through.
   * @param {TrailSessionView} session @returns {DrawnSession | null}
   */
  function sessionEl(session) {
    const rows = shownRows(session);
    if (!rows.length && S.shipLog.filter !== 'all') return null;
    const el = AUR.el('section', 'log-session');
    el.setAttribute('aria-label', session.ship);
    const head = el.appendChild(AUR.el('div', 'log-head'));
    head.appendChild(AUR.el('span', 'log-dot')).style.background = AUR.providerMeta(session.provider).color;
    head.appendChild(AUR.el('span', 'log-ship', session.ship));
    if (session.kind === 'drone') head.appendChild(AUR.el('span', 'log-drone', session.parent ? `drone of ${session.parent}` : 'drone'));
    head.appendChild(AUR.el('span', `log-ending is-${session.ending}`, session.endingText));
    const route = A.shipLogRouteControl(session); // its route on the map (app/panels/log/route.js)
    if (route) {
      head.appendChild(route.button);
      el.appendChild(route.note);
    }
    if (session.title) {
      const asked = el.appendChild(AUR.el('div', 'log-asked'));
      asked.title = session.title;
      asked.append(AUR.el('span', 'log-asked-label', 'Asked:'), ' ', AUR.el('span', 'log-asked-title', `"${session.title}"`));
    }
    el.appendChild(AUR.el('div', 'log-meta', [session.span, session.model].filter(Boolean).join(' · ')));
    el.appendChild(AUR.el('div', 'log-meta', session.stats));
    if (session.leftOff) {
      const box = el.appendChild(AUR.el('div', 'log-left-off'));
      box.appendChild(AUR.el('div', 'log-left-off-label', 'Where it left off'));
      const line = box.appendChild(AUR.el('div', 'log-left-off-line'));
      line.append(AUR.el('span', 'log-time', session.leftOff.time), ' ');
      said(line, session.leftOff.words, session.leftOff.object);
    }
    const did = A.shipLogDid(session, pick);
    const timeline = A.shipLogTimeline(session, S.shipLog.filter === 'all' ? session.rowTotal : rows.length);
    el.append(did.el, timeline.button, timeline.body);
    const list = timeline.body;
    const buttons = rows.map((row) => {
      const key = rowKey(session, row);
      const button = AUR.button('log-row', null, () => pick(key, row));
      button.dataset.key = key;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', [row.time, row.words, row.object].filter(Boolean).join(' ') +
        (row.planet ? `, planet ${row.planet}` : ''));
      button.appendChild(AUR.el('span', 'log-time', row.time));
      said(button.appendChild(AUR.el('span', 'log-text')), row.words, row.object);
      if (row.planet) button.appendChild(AUR.el('span', 'log-planet', row.planet));
      return list.appendChild(button);
    });
    const more = session.rowTotal > session.rows.length
      ? list.appendChild(AUR.el('div', 'log-more', `The newest ${session.rows.length} of ${session.rowTotal} entries`)) : null;
    /** @type {Map<string, DrawnRow>} */
    const drawn = new Map(rows.map((row, i) => [buttons[i].dataset.key || '', { button: buttons[i], row, list, after: buttons[i + 1] || more }]));
    if (S.shipLog.picked !== null) markRow(drawn.get(S.shipLog.picked) || did.lines.get(S.shipLog.picked) || null, true);
    return { el, rows: drawn, lines: did.lines, route, timeline: timeline.button };
  }

  /**
   * Draws one session's section again, where the log's order puts it, or takes it away; the other
   * sections stay as they are. A control that had focus (a row, a planet line, the route or the
   * Timeline button) keeps it, or focus stays in the list.
   * @param {string} id @param {HTMLElement} list @param {Map<string, DrawnSession>} drawn the sections drawn
   */
  function drawSession(id, list, drawn) {
    const sessions = S.shipLog.trail ? S.shipLog.trail.sessions : [];
    const at = sessions.findIndex((session) => session.id === id);
    const old = drawn.get(id);
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    const focused = old && active && old.el.contains(active) ? active.dataset.key || '' : null;
    if (old) old.el.remove();
    drawn.delete(id);
    const next = at < 0 ? null : sessionEl(sessions[at]);
    if (next) {
      let before = null;
      for (let i = at + 1; i < sessions.length && !before; i++) before = drawn.get(sessions[i].id)?.el || null;
      list.insertBefore(next.el, before);
      drawn.set(id, next);
    }
    const keyed = next && [...next.rows.values(), ...next.lines.values()].map((each) => each.button).concat(next.route?.button || [], next.timeline);
    if (focused !== null) (keyed?.find((button) => button.dataset.key === focused) || list).focus();
  }

  /**
   * Builds the whole list: as the panel opens, or a filter changes.
   * @param {HTMLElement} list @returns {Map<string, DrawnSession>} the sections drawn
   */
  function drawAll(list) {
    AUR.clear(list);
    /** @type {Map<string, DrawnSession>} */
    const drawn = new Map();
    for (const session of S.shipLog.trail ? S.shipLog.trail.sessions : []) {
      const next = sessionEl(session);
      if (!next) continue;
      list.appendChild(next.el);
      drawn.set(session.id, next);
    }
    return drawn;
  }

  /** The picked row or planet line, when it is no longer among those shown, is let go and its planet's light taken back. */
  function releaseGone() {
    const log = S.shipLog;
    if (log.picked === null) return;
    const shown = (log.trail ? log.trail.sessions : []).some((session) => {
      const rows = shownRows(session); // a session the filter leaves out shows no planet line either
      return rows.some((row) => rowKey(session, row) === log.picked) ||
        ((log.filter === 'all' || rows.length > 0) && session.did.planets.some((planet) => A.shipLogDidKey(session, planet) === log.picked));
    });
    if (shown) return;
    log.picked = null;
    S.activeView.markPlanet(null);
  }

  /** Draws the log of the project shown: its header line always, its list only while the panel is open. */
  A.renderShipLog = function renderShipLog() {
    const log = S.shipLog, els = log.els;
    if (!els || !log.projectId) return;
    const trail = log.trail;
    const sessions = trail ? trail.sessions : [];
    els.project.textContent = A.projectName(log.projectId);
    els.count.textContent = !trail ? '' : sessions.length < trail.total
      ? `${sessions.length} of ${trail.total} sessions` : AUR.counted(trail.total, 'session');
    A.setRailCount('log', trail ? trail.total : 0, sessions.length === 0);
    // With no log read, main still answers an export (EMPTY or WRITE_FAILED).
    els.exportButton.disabled = trail !== null && trail.total === 0;
    releaseGone();
    A.syncShipLogRoute();
    const stale = log.stale;
    log.stale = new Set();
    if (A.panelState('log') !== 'open') {
      AUR.clear(els.list);
      log.drawn = null;
      els.note = null;
      return;
    }
    if (els.note) els.note.remove();
    let drawn = log.drawn;
    if (!drawn) {
      drawn = log.drawn = drawAll(els.list);
    } else {
      // From the bottom of the list up: the section each is put before is then in its place already.
      const at = new Map(sessions.map((session, i) => [session.id, i]));
      const upward = [...stale].sort((a, b) => (at.get(b) ?? -1) - (at.get(a) ?? -1));
      for (const id of upward) drawSession(id, els.list, drawn);
    }
    const rows = [...drawn.values()].some((section) => section.rows.size > 0);
    const note = !trail ? NOTES.none : !sessions.length ? NOTES.empty : !rows && log.filter !== 'all' ? NOTES.filtered : '';
    els.note = note ? els.list.appendChild(AUR.el('div', 'empty-note', note)) : null;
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
      Object.assign(S.shipLog, { filter: key, drawn: null, timelines: new Map() }); // each Timeline as the filter opens it
      press(key);
      A.renderShipLog();
    });
    press(S.shipLog.filter);
    const exportButton = /** @type {HTMLButtonElement} */ (tools.appendChild(AUR.button('btn btn--line chip log-export', 'Export .md', exportLog)));
    exportButton.title = "Save this project's whole log as a Markdown file";
    S.shipLog.els = { panel, list, project, count, exportButton, compact: document.getElementById('compact-log-button'), note: null };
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
    const result = await AUR.settle(() => window.AU.trailExport(projectId), (/** @type {unknown} */ error) => AUR.log('trailExport err', AUR.errorText(error)));
    log.exporting = false;
    if (result.ok === true) {
      A.showToast(typeof result.name === 'string' && result.name ? `Saved the ship's log as ${result.name}.` : "Saved the ship's log.");
    } else if (result.code !== 'CANCELED') {
      A.showToast(EXPORT_NOTES[String(result.code)] || "The ship's log could not be exported.");
    }
  }
})();
