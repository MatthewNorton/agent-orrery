// @ts-check
// Compact command rail, project-name helpers, agents/summary renderers, back button. The feed is
// app/panels/feed.js.
'use strict';

/** @import { PlanetData } from '../../types/contract' */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/chrome.js');
  const S = A.state;

  // ---------- command rail: the rail and its sections fold through app/modules.js ----------
  /** @type {{ key: string, id: string }[]} the right rail's panels (panel-layout.js) */
  const RAIL_SECTIONS = window.AUR_PANEL_LAYOUT.panelsOn('right');

  A.wireCommandRail = function wireCommandRail() {
    /** @type {Record<string, { panel: HTMLElement | null, count: HTMLElement | null }>} */
    const els = {};
    for (const { key, id } of RAIL_SECTIONS) {
      els[key] = {
        panel: document.getElementById(id),
        count: document.getElementById(`compact-${key}-count`),
      };
      // A compact-rail button opens the rail on that section, unfolded.
      const button = document.getElementById(`compact-${key}-button`);
      if (button) button.addEventListener('click', () => {
        A.setModuleCollapsed('rail-right', false);
        A.setModuleCollapsed(key, false);
      });
    }
    S.commandRail.els = els;
  };

  /**
   * A rail section's count on its compact button; `empty`, when given, also marks the section.
   * @param {string} key @param {number} n @param {boolean} [empty]
   */
  A.setRailCount = function setRailCount(key, n, empty) {
    A.panelNav?.setCount(key, n);
    const section = S.commandRail.els && S.commandRail.els[key];
    if (!section) return;
    if (section.panel && typeof empty === 'boolean') section.panel.classList.toggle('is-empty', empty);
    if (section.count) section.count.textContent = String(n);
  };

  // ---------- agents / summary renderers ----------
  function shipsSorted() {
    const arr = [...S.store.ships.values()];
    arr.sort((a, b) => {
      const ma = AUR.attentionMeta(a.attention);
      const mb = AUR.attentionMeta(b.attention);
      const ra = ma ? ma.rank : 4;
      const rb = mb ? mb.rank : 4;
      return ra - rb;
    });
    return arr;
  }
  // The order of the Fleet and Needs you rows, which Shift N follows (app/chrome-hud.js).
  A.shipsSorted = shipsSorted;

  A.projectName = function projectName(id) {
    const p = S.store.projects.get(id);
    return p ? p.name : id;
  };

  A.projectLabel = function projectLabel(project) {
    return project.name || project.id;
  };

  /** A sort comparator on projectLabel, with no id tiebreak. */
  A.byProjectName = function byProjectName(a, b) {
    return String(A.projectLabel(a)).localeCompare(String(A.projectLabel(b)));
  };

  A.projectGalaxyLabel = function projectGalaxyLabel(project) {
    if (typeof project.galaxy === 'string') return project.galaxy;
    if (project.galaxy) return project.galaxy.label || project.galaxy.key || '';
    return '';
  };

  A.activePlanetData = function activePlanetData() {
    return S.activeView && S.activeView.planetData ? S.activeView.planetData : null;
  };

  /**
   * @param {number} kb @param {number} files
   * @param {boolean} floor the least it can be (a read that stopped short): rounded down, never "< 1 KB"
   */
  function sizeText(kb, files, floor) {
    if (kb === 0) return files > 0 && !floor ? '< 1 KB' : '0 KB';
    if (kb < 1024) return kb + ' KB';
    const tenth = (/** @type {number} */ n) => (floor ? Math.floor(n * 10) : Math.round(n * 10)) / 10;
    const mb = tenth(kb / 1024);
    return mb < 1024 ? mb.toFixed(1) + ' MB' : tenth(kb / 1048576).toFixed(1) + ' GB';
  }

  /**
   * A planet's folder counts as the cards show them, or null where main read no folder (a
   * procedural planet, a folder that could not be read, or history). Where the read stopped short,
   * files and size end in `+`.
   * @param {PlanetData | null} pd
   * @returns {{ files: string, size: string, subdirs: string } | null}
   */
  A.planetFolderCounts = function planetFolderCounts(pd) {
    if (!pd || (pd.folderRead !== 'full' && pd.folderRead !== 'partial')) return null;
    const floor = pd.folderRead === 'partial', more = floor ? '+' : '';
    return { files: pd.files + more, size: sizeText(pd.sizeKb || 0, pd.files, floor) + more, subdirs: String(pd.subdirs) };
  };

  A.onlineProjectCount = function onlineProjectCount() {
    const online = new Set();
    for (const s of S.store.ships.values()) online.add(s.project);
    return online.size;
  };

  /**
   * A Fleet row's button for ship `id`, its glyph or its body (renderAgents), or null.
   * @param {string} id
   * @param {'agent-glyph' | 'agent-body'} part
   * @returns {HTMLElement | null}
   */
  A.fleetRowButton = function fleetRowButton(id, part) {
    const row = document.querySelector(`.agent-row[data-ship-id="${CSS.escape(String(id))}"]`);
    return row ? row.querySelector('.' + part) : null;
  };

  A.renderAgents = function renderAgents() {
    const list = document.getElementById('agents-list');
    const count = document.getElementById('agents-count');
    const ships = shipsSorted();
    A.setRailCount('agents', ships.length, ships.length === 0);
    let needsYou = 0;
    for (const s of ships) {
      if (AUR.needsYou(s.attention)) needsYou++;
    }
    count.textContent = needsYou > 0 ? needsYou + ' need you' : ships.length + ' Running';
    count.classList.toggle('needs-you', needsYou > 0);
    A.renderNeedsYou(ships);
    AUR.clear(list);
    if (ships.length === 0) {
      list.appendChild(AUR.el('div', 'empty-note', 'No agents in flight'));
      return;
    }
    ships.forEach((s, index) => {
      const provider = AUR.providerMeta(s.provider);
      const tint = AUR.shipTint(s.id, s.provider);
      const attention = AUR.attentionMeta(s.attention);
      const focused = S.agentFocus.shipId === String(s.id);
      const pending = S.agentFocus.pendingShipId === String(s.id);
      // Two targets: the glyph enters the ship view, the rest shows the ship on the map.
      const row = AUR.el('div', 'agent-row' + (s.kind === 'drone' ? ' drone' : '') +
        (focused ? ' focused' : '') + (pending ? ' pending' : ''));
      row.dataset.shipId = String(s.id);
      row.dataset.provider = provider.key;
      if (attention) {
        row.classList.add('has-attention');
        row.style.setProperty('--attention-color', attention.color);
      }
      const glyph = AUR.button('agent-glyph', null, () => A.enterAgentFocus(s.id));
      glyph.setAttribute('aria-pressed', String(focused));
      glyph.setAttribute('aria-busy', String(pending));
      glyph.setAttribute('aria-label', focused
        ? `Exit agent focus for ${s.name}`
        : `Enter agent focus for ${s.name} in ${A.projectName(s.project)}`);
      glyph.title = focused ? 'Exit agent focus' : 'Enter agent focus';
      glyph.innerHTML = AUR.shipSvg(tint, AUR.isSignalEntity(s));
      const body = AUR.button('agent-body', null, () => A.showShipOnMap(s.id));
      body.setAttribute('aria-label', `Show ${s.name} on the map`);
      body.title = 'Show on the map';
      // Its label is the action, so what the row shows is its description: ids by the row's place,
      // safe whatever the ship's id holds.
      /** @type {HTMLElement[]} */
      const described = [];
      const nameLine = AUR.el('span', 'agent-name-line');
      const dot = AUR.el('span', 'agent-dot');
      const dotColor = attention ? attention.color : AUR.statusColor(s.status);
      dot.style.background = dotColor;
      dot.style.boxShadow = '0 0 7px ' + dotColor;
      if (AUR.needsYou(s.attention)) dot.classList.add('attention-pulse');
      nameLine.append(AUR.el('span', 'agent-name', s.name), dot);
      if (attention) {
        const badge = AUR.el('span', 'agent-attention-badge', attention.label);
        badge.style.color = attention.color;
        badge.style.borderColor = attention.color;
        badge.style.backgroundColor = attention.color + '1f';
        nameLine.appendChild(badge);
        described.push(badge);
      }
      const modelLabel = AUR.modelLabel(s);
      if (modelLabel) {
        const model = AUR.el('span', 'agent-model-tag' + (s.local ? ' local' : ''), modelLabel);
        nameLine.appendChild(model);
        described.push(model);
      }
      const sub = AUR.el('span', 'agent-sub');
      const providerTag = AUR.el('span', 'agent-provider-tag', provider.label.toUpperCase());
      providerTag.dataset.provider = provider.key;
      providerTag.style.color = provider.color;
      providerTag.style.borderColor = provider.color;
      providerTag.style.backgroundColor = provider.color + '17';
      const subText = AUR.el(
        'span', 'agent-sub-text', s.status + ' · ' + A.projectName(s.project)
      );
      sub.append(providerTag, subText);
      described.push(sub);
      described.forEach((el, part) => { el.id = `fleet-row-${index}-${part}`; });
      body.setAttribute('aria-describedby', described.map((el) => el.id).join(' '));
      body.append(nameLine, sub);
      row.append(glyph, body);
      list.appendChild(row);
    });
  };

  function statBlock(num, label) {
    const b = AUR.el('div', 'stat');
    b.append(AUR.el('div', 'stat-label', label), AUR.el('div', 'stat-num', String(num)));
    return b;
  }

  A.renderSummary = function renderSummary() {
    const card = document.getElementById('summary-card');
    AUR.clear(card);
    let title, stats;
    if (S.current.view === 'system') {
      title = 'PROJECT SUMMARY';
      stats = projectSummaryStats(S.current.projectId);
    } else if (S.current.view === 'planet') {
      title = 'PLANET SUMMARY';
      stats = planetSummaryStats();
    } else {
      title = 'UNIVERSE SUMMARY';
      stats = universeSummaryStats();
    }
    A.moduleHead(card, title);
    const row = AUR.el('div', 'summary-stats stats');
    for (const [n, l] of stats) row.appendChild(statBlock(n, l));
    card.appendChild(row);
    A.renderViewTitle();
    A.renderBuildHistogram();
  };

  function universeSummaryStats() {
    return [[S.store.projects.size, 'Systems'], [S.store.ships.size, 'Agents'],
      [A.onlineProjectCount(), 'Online']];
  }

  A.shipsInProject = function shipsInProject(projectId) {
    const arr = [];
    for (const s of S.store.ships.values()) if (s.project === projectId) arr.push(s);
    return arr;
  };

  function projectSummaryStats(projectId) {
    const ships = A.shipsInProject(projectId);
    let building = 0, gathering = 0, exploring = 0;
    for (const s of ships) {
      if (s.status === 'Building') building++;
      else if (s.status === 'Gathering Resources') gathering++;
      else if (s.status === 'Exploring' || s.status === 'Scanning') exploring++;
    }
    return [[ships.length, 'Agents'], [building, 'Building'],
      [gathering, 'Gathering'], [exploring, 'Exploring']];
  }

  function planetSummaryStats() {
    const ships = A.shipsInProject(S.current.projectId);
    const pd = A.activePlanetData();
    const counts = A.planetFolderCounts(pd);
    return [[ships.length, 'Agents'], [counts ? counts.files : '—', 'Files'],
      [counts ? counts.subdirs : '—', 'Subfolders'], [pd ? pd.builds : 0, 'Builds']];
  }

  A.renderBackButton = function renderBackButton() {
    const btn = document.getElementById('back-btn');
    if (S.current.view === 'universe') { btn.classList.add('hidden'); return; }
    btn.classList.remove('hidden');
    if (S.activeView?.leaveSurface) { btn.textContent = '← Orbit'; return; }
    btn.textContent = S.current.view === 'planet'
      ? '← ' + (A.projectName(S.current.projectId) || 'System')
      : '← Universe';
  };
})();
