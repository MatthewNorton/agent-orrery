// @ts-check
// The timeline offers a return briefing. It never interrupts the viewer or moves the camera.
'use strict';

/** @import { Ship } from '../../../types/contract' */
(function () {
  const AUR = window.AUR, A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/away/panel.js');
  const S = A.state;
  const LAST_VISIT = 'agent-universe.last-visit.v1', MIN_AWAY = 60_000;
  const live = () => S.playback.mode === 'live' && !S.replayTransitionPending;
  const count = AUR.counted;
  // Security: names can come from imported state. Display short labels only, never paths.
  const label = (name) => typeof name === 'string' && !/[\\/]/.test(name)
    ? name.slice(0, 96).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim() || 'Unnamed' : 'Unnamed';
  // A pathless provider's fallback name can encode an entire workspace path.
  const projectLabel = project => !project?.path || project.name === project.id
    ? 'Unnamed project' : label(project.name);
  const totals = (row) => [count(row.edits, 'edit'), count(row.files, 'file'),
    count(row.done, 'turn') + ' finished'].join(' · ');

  A.wireAway = function wireAway() {
    const open = document.getElementById('away-open');
    const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('away-dialog'));
    const when = document.getElementById('away-time'), summary = document.getElementById('away-summary');
    const projects = document.getElementById('away-projects'), needs = document.getElementById('away-needs');
    const replay = /** @type {HTMLButtonElement} */ (document.getElementById('away-replay'));
    const note = document.getElementById('away-note');
    const close = document.getElementById('away-close');
    let collecting = null, report = null;
    let waitingKey = '';

    function reset() {
      if (dialog.open) dialog.close();
      collecting = report = null;
      open.hidden = true;
      AUR.clear(projects);
      AUR.clear(needs);
      waitingKey = '';
      AUR.storeJson(LAST_VISIT, null);
    }

    function leave() {
      if (collecting || !live()) return;
      collecting = A.beginAway(Date.now());
      // A timestamp only. Project, agent and file identities never go to localStorage.
      AUR.storeJson(LAST_VISIT, collecting.from);
    }

    function arrive(reopened = false) {
      if (!collecting || (!reopened && document.hidden)) return;
      const absence = collecting;
      collecting = null;
      AUR.storeJson(LAST_VISIT, null);
      const now = Date.now();
      if (!live() || now - absence.from < MIN_AWAY) return;
      const next = absence.finish(now, reopened);
      if (!next.rows.length) {
        let waiting = false;
        for (const ship of S.store.ships.values()) {
          if (AUR.needsYou(ship.attention)) { waiting = true; break; }
        }
        if (!waiting) return;
      }
      report = next;
      open.hidden = false;
      if (dialog.open) render();
    }

    function action(title, detail, verb, run) {
      const button = AUR.button('away-item', '', () => {
        if (!live()) return;
        dialog.close();
        run();
      });
      const name = AUR.el('bdi', 'away-name', label(title));
      button.append(name, AUR.el('span', 'away-detail', detail), AUR.el('span', 'away-verb', verb));
      return button;
    }

    // Keep live waits distinct from the fixed report, and leave keyboard focus alone on a tick.
    /** @param {Ship[]} waiting */
    function sync(waiting) {
      if (!dialog.open || !report) return;
      const shown = waiting.slice(0, 12);
      const key = JSON.stringify([waiting.length, ...shown.map((s) => [s.id, s.attention, s.project, s.name, projectLabel(S.store.projects.get(s.project))])]);
      if (key === waitingKey) return;
      waitingKey = key;
      if (needs.contains(document.activeElement)) close.focus();
      AUR.clear(needs);
      needs.hidden = !waiting.length;
      if (!waiting.length) return;
      needs.appendChild(AUR.el('h3', 'mod-title', 'Needs you now · ' + waiting.length));
      for (const ship of shown) {
        const project = S.store.projects.get(ship.project);
        const detail = [project && projectLabel(project), AUR.attentionLabel(ship.attention)].filter(Boolean).join(' · ');
        needs.appendChild(action(ship.name, detail, 'Locate', () => {
          if (AUR.needsYou(S.store.ships.get(ship.id)?.attention)) A.showShipOnMap(ship.id);
        }));
      }
      if (waiting.length > shown.length) {
        needs.appendChild(AUR.el('p', 'away-detail', 'See all requests in Needs You.'));
      }
    }

    function render() {
      when.textContent = A.formatHistoryEdge(report.from) + ' – ' + A.formatHistoryEdge(report.until);
      const headline = [count(report.rows.length, 'project')];
      if (!report.reopened) headline.push(count(report.agents, 'agent'), totals(report));
      summary.textContent = headline.join(' · ');
      note.textContent = report.reopened
        ? 'Since your last visit, only project activity times are available. Edit and turn counts are unknown.'
        : '';
      if (report.limited) note.textContent += ' Some records were omitted. Counts are partial.';
      AUR.clear(projects);
      for (const row of report.rows) {
        const project = S.store.projects.get(row.id);
        if (!project) continue;
        const detail = report.reopened ? 'Last active ' + A.formatHistoryEdge(row.last)
          : [...row.names.map(label), totals(row)].join(' · ');
        projects.appendChild(action(projectLabel(project), detail, 'Review', () => A.jumpToProject(row.id)));
      }
      replay.hidden = !Number.isFinite(report.firstEdit);
      replay.disabled = A.historyBusy();
      sync(A.shipsSorted().filter((s) => AUR.needsYou(s.attention)));
    }

    // The history index may predate the edits. Refresh it only at the viewer's request.
    async function play() {
      if (!report || !live() || A.historyBusy()) return;
      const current = report, first = report.firstEdit;
      if (!Number.isFinite(first)) return;
      const covers = () => S.playback.available && Number.isFinite(S.playback.minTs) &&
        S.playback.minTs <= first && S.playback.maxTs >= first;
      if (!covers()) {
        await A.issueReplay({ action: 'index' });
        if (report !== current || !dialog.open || !live()) return;
        if (!covers()) {
          note.textContent = 'History does not cover the first edit. You can still review each project.';
          return;
        }
      }
      const seek = A.issueReplay({ action: 'seek', ts: Math.max(S.playback.minTs, first - 1000) });
      const request = S.replayRequest;
      await seek;
      if (S.replayRequest === request && S.playback.mode === 'replay' && !A.historyBusy()) {
        await A.issueReplay({ action: 'play' });
      } else if (report === current && dialog.open) {
        note.textContent = 'Could not start replay. You can still review each project.';
      }
    }

    A.away = {
      get open() { return dialog.open; },
      get collector() { return live() ? collecting : null; },
      setBusy(busy) { if (dialog.open) replay.disabled = busy; },
      reset, sync,
    };
    AUR.listen(open, 'click', () => {
      if (!report || !live()) return;
      dialog.showModal();
      render();
    });
    AUR.listen(close, 'click', () => dialog.close());
    AUR.listen(document.getElementById('away-dismiss'), 'click', () => {
      reset();
      const scrubber = S.historyEls?.scrubber;
      const toggle = document.getElementById('playback-toggle');
      if (scrubber?.offsetWidth && !scrubber.disabled) scrubber.focus();
      else if (toggle?.offsetWidth) toggle.focus();
      else document.getElementById('search-button')?.focus();
    });
    AUR.listen(replay, 'click', play);
    window.addEventListener('blur', leave);
    window.addEventListener('pagehide', leave);
    window.addEventListener('focus', () => arrive());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) leave();
      else if (document.hasFocus()) arrive();
    });
    const saved = AUR.storedJson(LAST_VISIT, null);
    if (Number.isSafeInteger(saved) && saved > 0 && saved < Date.now()) {
      collecting = A.beginAway(saved);
      arrive(true);
    }
  };
})();
