// @ts-check
'use strict';
// HUD chrome: the view's name over the universe, the live clock, and the needs-you alarm and module,
// whose rows, key (Shift N) and desktop notifications open an agent's terminal.
(function () {
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/chrome-hud.js');
  const S = A.state, C = A.const;

  const VIEW_KIND = { universe: 'Star chart · live view', system: 'System · live view', planet: 'Planet · live view' };
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const count = AUR.counted;

  // ---------- the view's name ----------
  A.renderViewTitle = function renderViewTitle() {
    const name = document.getElementById('view-name');
    const kind = document.getElementById('view-kind');
    const sub = document.getElementById('view-sub');
    if (!name || !kind || !sub) return;
    const view = S.current.view;
    let title = 'Universe';
    let line = '';
    if (view === 'system' || view === 'planet') {
      const project = S.store.projects.get(S.current.projectId);
      const ships = A.shipsInProject(S.current.projectId);
      const pd = view === 'planet' ? A.activePlanetData() : null;
      title = pd ? String(pd.name) : (project ? project.name : 'System');
      const builds = project ? (project.totalBuilds || 0) : 0;
      line = pd
        ? (project ? project.name : '') + ' · ' + count(ships.length, 'agent')
        : count(ships.length, 'agent') + ' · ' + count(builds, 'build');
    } else {
      line = count(S.store.projects.size, 'solar system') + ' · ' + A.onlineProjectCount() + ' online';
    }
    kind.textContent = VIEW_KIND[view] || VIEW_KIND.universe;
    name.textContent = title;
    name.classList.toggle('is-long', title.length > 12);
    sub.textContent = line;
  };

  // ---------- needs you: the alarm in the top bar and the module in the left rail ----------
  // Each row follows its agent on a click, and has its own Open Terminal under it.

  /** Whether the ship's project still has its folder on disk. */
  const hasFolder = (ship) => Boolean(S.store.projects.get(ship.project)?.exists);
  function needsRow(ship, first) {
    const meta = AUR.attentionMeta(ship.attention);
    const row = AUR.el('div', 'needs-row');
    row.dataset.shipId = String(ship.id);
    row.style.setProperty('--tint', meta ? meta.color : '');
    const follow = AUR.button('needs-follow', null, () => A.enterAgentFocus(ship.id));
    follow.setAttribute('aria-label', 'Open ' + ship.name + ' in agent focus');
    follow.setAttribute('data-needs-control', 'follow');
    const name = AUR.el('span', 'needs-name', ship.name + ' · ');
    name.appendChild(AUR.el('em', null, meta ? meta.label : ''));
    follow.append(
      name,
      AUR.el('span', 'needs-wait', AUR.relTime(ship.attentionSince ?? ship.lastEvent, A.playbackReferenceTs())),
      AUR.el('span', 'needs-sub', A.projectName(ship.project) + ' · ' + ship.status)
    );

    const actions = AUR.el('div', 'needs-actions');
    const note = S.needsYouNote.shipId === ship.id ? S.needsYouNote.text : '';
    // A ship id is any text from a transcript; its code points in hex are a valid id, one per ship.
    const noteId = note && 'needs-you-note-' + Array.from(String(ship.id), (ch) => ch.codePointAt(0).toString(16)).join('-');
    // As on the project card, a project whose folder is gone offers no terminal.
    if (hasFolder(ship)) {
      const presentation = A.terminalPresentation(ship.project, ship.id);
      // The name says what the visible text does, Open Terminal or Opening…, and whose terminal.
      const label = (presentation.requested ? 'Opening' : 'Open') + ' terminal for ' + ship.name;
      const terminal = AUR.button('btn btn--line needs-terminal', null, () => A.openShipTerminal(ship, 'row'));
      A.applyTerminalPresentation(terminal, presentation);
      terminal.setAttribute('aria-label', label);
      terminal.setAttribute('data-needs-control', 'terminal');
      if (note) terminal.setAttribute('aria-describedby', noteId);
      // Shift N opens the first row's terminal, so that row's title names the key.
      if (first) A.titleWithKeyOnce(terminal, label, 'needs-you-terminal');
      else terminal.title = label;
      actions.appendChild(terminal);
    }
    // Drawn afresh with each redraw, so the panel's lasting #needs-you-status announces it instead.
    if (note) {
      const shown = actions.appendChild(AUR.el('div', 'project-control-status', note));
      shown.id = noteId;
      shown.dataset.state = 'failure';
      shown.setAttribute('aria-hidden', 'true');
    }
    row.append(follow, actions);
    return row;
  }

  /** The rows of the agents in `ships` that need you, in that order (the Fleet's, A.shipsSorted). */
  A.renderNeedsYou = function renderNeedsYou(ships = A.shipsSorted()) {
    const panel = document.getElementById('needs-you-panel');
    const list = document.getElementById('needs-you-list');
    const count = document.getElementById('needs-you-panel-count');
    const alarm = document.getElementById('needs-you');
    const alarmCount = document.getElementById('needs-you-count');
    if (!panel || !list || !alarm) return;
    const waiting = ships.filter((s) => AUR.needsYou(s.attention));
    A.away?.sync(waiting);
    // A row's note goes with its row, and with live: history cannot make the request it tells of.
    const noted = waiting.find((s) => s.id === S.needsYouNote.shipId);
    if (S.playback.mode !== 'live' || !noted) A.clearNeedsYouNote();
    const status = document.getElementById('needs-you-status');
    if (status) A.sayInRegion(status, noted && S.needsYouNote.text ? noted.name + ' · ' + S.needsYouNote.text : '');
    panel.classList.toggle('hidden', waiting.length === 0);
    A.panelNav?.setCount('needs-you', waiting.length);
    alarm.classList.toggle('hidden', waiting.length === 0);
    if (count) count.textContent = pad(waiting.length);
    if (alarmCount) alarmCount.textContent = String(waiting.length);
    alarm.setAttribute('aria-label', waiting.length + ' agents need you; open the first');
    const place = focusedPlace(list);
    // Focus that fell back to a follow button goes back to Open Terminal if it is still there.
    const back = place && place.kind === 'follow' && place.shipId === S.needsYouFocusBack;
    S.needsYouFocusBack = null;
    // A row drawn as it is stays, with its focus: only one that differs is replaced.
    const rows = /** @type {HTMLElement[]} */ ([...list.children]);
    waiting.forEach((s, i) => {
      const fresh = needsRow(s, i === 0), old = rows[i];
      if (!old) return void list.appendChild(fresh);
      // The wait ticks: a new time alone does not cost the row its place.
      const wait = old.querySelector('.needs-wait'), freshWait = fresh.querySelector('.needs-wait');
      if (wait && freshWait) wait.textContent = freshWait.textContent;
      if (!old.isEqualNode(fresh)) list.replaceChild(fresh, old);
    });
    for (const gone of rows.slice(waiting.length)) gone.remove();
    restoreFocus(list, back ? { ...place, kind: 'terminal' } : place);
  };

  /** @param {Element} row @param {string} kind */
  const controlOf = (row, kind) => /** @type {HTMLElement | null} */ (row.querySelector('[data-needs-control="' + kind + '"]'));

  /**
   * The row and the control in it that has focus, for a redraw to give back; null when focus is
   * elsewhere (app/ideas-list.js keeps the IDEAS rows' place the same way).
   * @param {HTMLElement} list
   */
  function focusedPlace(list) {
    for (const row of /** @type {HTMLElement[]} */ ([...list.children])) {
      for (const kind of ['follow', 'terminal']) {
        if (controlOf(row, kind) === document.activeElement) return { shipId: row.dataset.shipId, kind };
      }
    }
    return null;
  }

  /**
   * Focus back on the same control of the same row, or on its follow button when that control
   * cannot take it (a terminal button is disabled while its request is out), until a later redraw
   * finds the terminal button enabled. A row gone takes none.
   * @param {HTMLElement} list @param {{ shipId: string | undefined, kind: string } | null} place
   */
  function restoreFocus(list, place) {
    if (!place) return;
    const row = /** @type {HTMLElement[]} */ ([...list.children]).find((r) => r.dataset.shipId === place.shipId);
    if (!row) return;
    const control = controlOf(row, place.kind);
    if (control && document.activeElement !== control) control.focus({ preventScroll: true });
    const follow = controlOf(row, 'follow');
    if (document.activeElement === control || !follow) return;
    if (document.activeElement !== follow) follow.focus({ preventScroll: true });
    if (place.kind === 'terminal') S.needsYouFocusBack = place.shipId || null;
  }

  A.wireNeedsYou = function wireNeedsYou() {
    const alarm = document.getElementById('needs-you');
    const list = document.getElementById('needs-you-list');
    if (!alarm || !list) return;
    // Focus the viewer moves within the list is theirs: no later redraw moves it back to Open Terminal.
    // The window coming back is not a move: its focus event comes first, then focusin on the element
    // that held focus. restoreFocus sets the wish after its own focus().
    window.addEventListener('focus', () => {
      const active = document.activeElement;
      S.windowFocusReturn = active && active !== document.body ? active : null;
    });
    list.addEventListener('focusin', (event) => {
      if (event.target !== S.windowFocusReturn) S.needsYouFocusBack = null;
    });
    // Run after the list's own: any move ends the return.
    for (const type of ['focusin', 'focusout']) document.addEventListener(type, () => { S.windowFocusReturn = null; });
    alarm.addEventListener('click', () => {
      const first = /** @type {HTMLElement | null} */ (document.querySelector('#needs-you-list .needs-follow'));
      if (first) first.click();
    });
  };

  /**
   * Asks main for the terminal of the agent `shown` names, by the ship's own ID: main focuses that
   * session's terminal and never opens a new shell for it. A refusal or a failure is told in the
   * agent's Needs you row when the row asked and still shows in live; otherwise in a toast that names it.
   * @param {{ id: string, name: string }} shown the agent as the row, the key or the notification knew it
   * @param {'row' | 'toast'} via
   */
  A.openShipTerminal = async function openShipTerminal(shown, via) {
    const ship = S.store.ships.get(shown.id);
    // An ID can come back for another agent (a drone's is its tool call's); names are never reused.
    if (!ship || ship.name !== shown.name || !hasFolder(ship)) return tell(shown, via, A.terminalFailureText('NOT_FOUND'));
    const presentation = A.terminalPresentation(ship.project, ship.id);
    // A row's control shows itself disabled; the key says why.
    if (presentation.disabled) return via === 'row' ? undefined : tell(shown, via, presentation.note);
    const result = await A.requestProjectTerminal(ship.project, ship.id);
    // The cockpit following this agent says the failure in its own status (app/agent-focus.js).
    const cockpit = S.agentFocus.shipId === ship.id && onScreen(document.getElementById('agent-focus-action-status'));
    if (result && !result.ok && !cockpit) tell(shown, via, A.terminalFailureText(result.code));
  };

  /**
   * Whether `el` is seen and heard: rendered and not faded out (a folded module or rail hides it,
   * styles/modules.css), and not in the chrome agent focus makes inert, which may still be fading.
   * @param {HTMLElement | null} el
   */
  const onScreen = (el) => Boolean(el) && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !el.closest('[inert]');

  /** @param {{ id: string, name: string }} shown @param {'row' | 'toast'} via @param {string} text */
  function tell(shown, via, text) {
    const ship = S.store.ships.get(shown.id);
    // A row's note lives in live only (renderNeedsYou), and only a row on screen is seen or heard:
    // otherwise the failure is a toast, and no note is kept to show it a second time.
    if (via === 'row' && S.playback.mode === 'live' && ship && AUR.needsYou(ship.attention) &&
      onScreen(document.getElementById('needs-you-status'))) {
      S.needsYouNote = { shipId: ship.id, text };
      A.renderChromeNow(C.CHROME.NEEDS_YOU);
    } else {
      A.showToast(shown.name + ' · ' + text);
    }
  }

  /** Shift N: the terminal of the first agent that needs you, in the panel's order. */
  A.openFirstNeedsYouTerminal = function openFirstNeedsYouTerminal() {
    const first = A.shipsSorted().find((/** @type {{ attention: string | null }} */ s) => AUR.needsYou(s.attention));
    if (!first) {
      A.showToast('No agent needs you right now');
      return Promise.resolve();
    }
    return A.openShipTerminal(first, 'toast');
  };

  /**
   * A click on the desktop notification main raised for an agent (src/main/attention-notifier.js,
   * which brought the window forward; app/boot.js passes it on once its batch is applied): the app
   * follows the agent and asks
   * for its terminal. Main sends it in live only; history refuses it all the same.
   * @param {{ id: string, name: string }} shown
   */
  A.answerNeedsYouNotification = async function answerNeedsYouNotification(shown) {
    // The replayed store does not say whether a live agent is still there.
    if (S.playback.mode !== 'live') return void A.showToast(shown.name + ' · ' + A.terminalFailureText('REPLAY'));
    // A follow still opening is an earlier choice, the viewer's or an earlier click's: it stands.
    const opening = S.agentFocus.pendingShipId;
    if (opening && opening !== shown.id) return;
    // Agent focus toggles: a second follow would leave the cockpit. None opens under a modal dialog,
    // and none for an agent gone or whose ID now names another (openShipTerminal then says so).
    const follow = !opening && S.store.ships.get(shown.id)?.name === shown.name &&
      S.agentFocus.shipId !== shown.id && !document.querySelector('dialog:modal');
    try {
      if (follow) await A.enterAgentFocus(shown.id);
    } finally {
      await A.openShipTerminal(shown, 'toast');
    }
  };

  // ---------- galaxies: one row per group, with its systems, agents and builds ----------
  A.renderGalaxies = function renderGalaxies() {
    const list = document.getElementById('galaxies-list');
    const count = document.getElementById('galaxies-count');
    const GALAXY = window.AUR_GALAXY;
    // Hidden, the list waits; app/panels/layout.js renders it as it comes back.
    if (!list || !GALAXY || S.panels.hidden.has('galaxies')) return;
    if (A.panelNav?.enabled && A.panelNav.current !== 'galaxies') {
      const keys = new Set();
      for (const project of S.store.projects.values()) keys.add(GALAXY.projectGalaxy(project).key);
      A.setRailCount('galaxies', keys.size);
      return;
    }
    const keyOf = new Map();
    const rows = new Map();
    for (const p of S.store.projects.values()) {
      const galaxy = GALAXY.projectGalaxy(p);
      keyOf.set(String(p.id), galaxy.key);
      let row = rows.get(galaxy.key);
      if (!row) {
        row = { key: galaxy.key, label: galaxy.label, systems: 0, agents: 0, builds: 0 };
        rows.set(galaxy.key, row);
      }
      row.systems += 1;
      row.builds += p.totalBuilds || 0;
    }
    for (const ship of S.store.ships.values()) {
      const row = rows.get(keyOf.get(String(ship.project)));
      if (row) row.agents += 1;
    }
    A.setRailCount('galaxies', rows.size);
    if (count) count.textContent = rows.size + (rows.size === 1 ? ' galaxy' : ' galaxies');
    AUR.clear(list);
    if (rows.size === 0) { list.appendChild(AUR.el('div', 'empty-note', 'No galaxies yet')); return; }
    for (const row of rows.values()) {
      const el = AUR.el('div', 'galaxy-row');
      const swatch = AUR.el('i', 'galaxy-swatch');
      swatch.style.background = GALAXY.galaxyColor(row.key);
      el.append(
        swatch,
        AUR.el('span', 'galaxy-name', row.label),
        AUR.el('span', 'galaxy-builds', String(row.builds)),
        AUR.el('span', 'galaxy-sub', row.systems + (row.systems === 1 ? ' system · ' : ' systems · ') +
          row.agents + (row.agents === 1 ? ' agent' : ' agents'))
      );
      list.appendChild(el);
    }
  };

  // ---------- builds per half hour, under the timeline; live only ----------
  A.renderBuildHistogram = function renderBuildHistogram() {
    const svg = document.getElementById('history-histogram');
    const total = document.getElementById('history-builds');
    if (!svg) return;
    const h = S.store.buildHistogram;
    if (!h || S.playback.mode === 'replay') { svg.innerHTML = ''; if (total) total.textContent = ''; return; }
    const max = Math.max(1, ...h.bins);
    const nowBin = AUR.clamp(Math.floor((Date.now() - h.day) / 1800000), 0, 47);
    let sum = 0, out = '';
    h.bins.forEach((v, i) => {
      sum += v;
      const height = v > 0 ? Math.max(2, (v / max) * 20) : (i <= nowBin ? 1 : 0);
      if (height) out += '<rect x="' + (i * 10 + 1.5) + '" y="' + (20 - height) + '" width="7" height="' + height + '"' + (i === nowBin ? ' class="now"' : '') + '></rect>';
    });
    svg.innerHTML = out;
    if (total) total.textContent = sum ? sum + (sum === 1 ? ' build today' : ' builds today') : '';
  };

  // ---------- the clock: live time, or the replayed time ----------
  function tickClock() {
    const time = document.getElementById('clock-time');
    const date = document.getElementById('clock-date');
    const mode = document.getElementById('clock-mode');
    if (!time || !date || !mode) return;
    const replay = S.playback.mode === 'replay';
    const d = new Date(replay ? A.playbackReferenceTs() : Date.now());
    time.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    date.textContent = DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
    mode.textContent = replay ? 'Replay' : 'Live';
    mode.classList.toggle('is-replay', replay);
  }

  A.startClock = function startClock() {
    tickClock();
    setInterval(tickClock, 1000);
  };
})();
