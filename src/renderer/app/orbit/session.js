// @ts-check
// A snapshot stays put while the live tracker runs. Only the selected session crosses the
// bridge. Closing, switching systems or choosing another ship invalidates an in-flight read.
'use strict';

/**
 * @import { OrbitalEdit, OrbitalHistory } from '../../../types/contract'
 * @import { TrailSessionView } from '../../../types/trail'
 */
(function () {
  const AUR = window.AUR, A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/orbit/session.js');
  const S = A.state, el = AUR.el, count = AUR.counted;

  /** @param {OrbitalEdit[]} edits */
  function totals(edits) {
    let n = 0, withheld = 0;
    const files = new Map();
    for (const edit of edits) {
      n += edit.count;
      if (!edit.file) withheld += edit.count;
      else files.set(edit.file, (files.get(edit.file) || 0) + edit.count);
    }
    const fileCount = count(files.size, 'file');
    return { n, files, fileCount: withheld ? (files.size ? fileCount + ' named' : 'Names withheld') : fileCount };
  }

  function span(from, to) {
    const start = A.formatHistoryTime(from);
    return from === to ? start : start + ' – ' + A.formatHistoryTime(to);
  }

  A.wireOrbit = function wireOrbit() {
    const byId = id => document.getElementById('orbit-' + id);
    const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('orbit'));
    const select = /** @type {HTMLSelectElement} */ (byId('session'));
    const open = byId('open'), refresh = byId('refresh'), reset = byId('reset');
    const summary = byId('summary'), map = byId('map'), detail = byId('detail');
    const pages = byId('pages'), prev = byId('prev'), next = byId('next');
    /** @type {TrailSessionView[]} */
    let choices = [];
    /** @type {OrbitalHistory | null} */
    let history = null;
    /** @type {OrbitalEdit[] | null} */
    let interval = null;
    /** @type {OrbitalEdit | null} */
    let picked = null;
    /** @type {OrbitalEdit[]} File rows still on screen, including their scroll position. */
    let displayed = [];
    let sky = null, page = 0, request = 0;

    function inspect(marker) {
      if (displayed.length === marker.edits.length && displayed.every((e, i) => e === marker.edits[i])) return detail;
      displayed = marker.edits;
      picked = marker.edits[0];
      const { files, n, fileCount } = totals(marker.edits);
      detail.replaceChildren(
        el('h3', 'orbit-bucket', picked.bucket),
        el('strong', 'orbit-number', count(n, 'edit') + ' · ' + fileCount),
        el('p', 'orbit-stamp', span(marker.from, marker.to))
      );
      if (files.size) {
        const list = el('ol', 'orbit-files');
        list.tabIndex = 0;
        list.setAttribute('aria-label', 'Files ordered by edit count');
        for (const [file, edits] of [...files].sort((a, b) => b[1] - a[1])) {
          const row = el('li');
          const name = el('span', '', file);
          name.title = file;
          row.append(name, el('span', '', count(edits, 'edit')));
          list.append(row);
        }
        detail.append(el('h4', 't-mod-title', 'Most edited files'), list);
      }
      const scope = interval || history.edits;
      if (marker.to > marker.from && marker.edits.length > 1 &&
          scope.some(e => e.ts < marker.from || e.ts > marker.to)) {
        detail.append(AUR.button('history-btn', 'Inspect interval', () => {
          // Keep simultaneous work in other folders. A folded record has one known start.
          interval = scope.filter(e => e.ts >= marker.from && e.ts <= marker.to);
          changePage(0);
          reset.focus();
        }));
      }
      return detail;
    }

    function paint() {
      if (!history || !sky) return;
      const edits = interval || history.edits;
      const result = A.drawOrbit(map, sky, edits, page, picked, inspect);
      page = result.page;
      if (!result.selected) {
        picked = null;
        displayed = [];
        detail.replaceChildren();
      }
      reset.hidden = !interval;
      pages.hidden = result.pages === 1;
      byId('range').textContent = 'Folders ' + (page + 1) + ' / ' + result.pages;
      prev.toggleAttribute('disabled', page === 0);
      next.toggleAttribute('disabled', page + 1 === result.pages);
      const { n, fileCount } = totals(edits);
      summary.replaceChildren(
        el('strong', 'orbit-number', count(n, 'edit')),
        el('div', 'orbit-meta', fileCount + ' · ' + count(result.folderCount, 'folder')),
        el('p', 'orbit-stamp', span(result.from, result.to)),
        el('div', 'orbit-legend', 'Single edit'),
        el('div', 'orbit-legend grouped', 'Edits in one folder'),
        el('p', 'orbit-note', 'Clockwise from the first edit · ' + count(result.markers, 'marker'))
      );
      if (history.cut) summary.append(el('p', 'orbit-note', 'Earlier records are unavailable.'));
    }

    function changePage(value) {
      page = value;
      picked = null;
      paint();
    }

    function clear() {
      history = interval = picked = null;
      displayed = [];
      detail.replaceChildren();
      map.replaceChildren();
      pages.hidden = reset.hidden = refresh.hidden = true;
    }

    async function loadSession() {
      const ticket = ++request;
      clear();
      sky.place(innerWidth / 2, innerHeight / 2, []);
      const projectId = S.current.projectId, sessionId = select.value, epoch = S.streamEpoch;
      summary.textContent = 'Loading edits…';
      try {
        const result = await window.AU.getSystem({ projectId, sessionId });
        if (ticket !== request || !dialog.open || projectId !== S.current.projectId || epoch !== S.streamEpoch) return;
        if (!result?.edits.length) {
          summary.textContent = result ? 'No retained edits in this session.' : 'This session is no longer available.';
          return;
        }
        history = result;
        changePage(0);
      } catch {
        if (ticket !== request) return;
        clear();
        summary.textContent = 'Could not display this session.';
        refresh.hidden = false;
      }
    }

    function close() {
      if (!sky && !dialog.open) return;
      ++request;
      if (dialog.open) dialog.close();
      sky?.dispose();
      sky = null;
      clear();
      summary.replaceChildren();
      select.replaceChildren();
      byId('project').textContent = '';
    }

    function listSessions(id) {
      select.replaceChildren(...choices.map(s => new Option(s.ship + ' · ' + A.formatHistoryEdge(s.from), s.id)));
      select.value = id;
    }

    function show(id) {
      if (dialog.open || S.current.view !== 'system' || !choices.length || S.playback.mode !== 'live') return;
      if (S.travel.trip) A.endTravel(true);
      try {
        sky = AUR.sceneParts.system.history(S.engine, S.activeView.systemData, {
          worldMaps: S.worldMaps, quality: S.renderQuality, skyLook: S.skyLook,
        });
        byId('project').textContent = A.projectName(S.current.projectId);
        listSessions(id);
        dialog.showModal();
        loadSession();
      } catch {
        close();
        A.showToast('Session history could not open.');
      }
    }

    A.orbit = {
      get scene() { return sky?.scene; },
      close,
      /** @param {TrailSessionView[]} sessions */
      sync(sessions) {
        choices = sessions.filter(s => s.did.planets.length);
        open.hidden = !choices.length || S.playback.mode !== 'live';
        if (!dialog.open) return;
        if (!choices.some(s => s.id === select.value)) return close();
        if (choices.length !== select.length || choices.some((s, i) => select.options[i].value !== s.id)) {
          listSessions(select.value);
        }
        if (S.shipLog.stale.has(select.value)) refresh.hidden = false;
      },
      /** @param {HTMLElement} container @param {TrailSessionView} session */
      addSessionLink(container, session) {
        if (!session.did.planets.length || S.playback.mode !== 'live') return;
        const link = AUR.button('orbit-link', 'View in orbit', () => show(session.id));
        link.setAttribute('aria-haspopup', 'dialog');
        link.setAttribute('aria-label', 'Session history for ' + session.ship + ' · ' + session.span);
        container.append(link);
      },
    };
    open.onclick = () => show(choices[0]?.id);
    byId('back').onclick = close;
    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.onkeydown = event => event.stopPropagation();
    select.onchange = refresh.onclick = loadSession;
    prev.onclick = () => changePage(page - 1);
    next.onclick = () => changePage(page + 1);
    reset.onclick = () => {
      interval = null;
      changePage(0);
      select.focus();
    };
    new ResizeObserver(paint).observe(map);
  };
})();
