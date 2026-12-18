// @ts-check
// A list panel expanded: Tasks on the left rail, Fleet, Galaxies, the event feed, the ship's log
// and Ideas on the right, one at a time, from the expand button left of the fold chevron in its
// header. Expanded, its rail widens (app/panels/resize.js keeps that width apart), it takes the
// rail's height, and the rail's other panels show folded without changing their own state
// (app/modules.js asks A.foldedByExpanded): all but the Needs you alert, which stays as it is.
// Folding or hiding it, a view hiding it (Tasks and the ship's log outside the system view),
// folding its rail, opening one of the rail's other panels (the alert excepted), expanding another
// panel or Escape puts it back. The feed adds its own expanded list (app/panels/feed.js) through
// A.onExpandChange.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/expand.js');
  const S = A.state;
  const L = window.AUR_PANEL_LAYOUT;
  /** @type {Record<string, string>} the panels that expand, and the shortcut each has ('' for none) */
  const EXPANDS = { tasks: '', agents: '', galaxies: '', feed: 'feed', log: '', ideas: '' };
  /** @param {string} path */
  const icon = (path) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"></path></svg>`;
  const EXPAND = icon('M9.5 2.5 H13.5 V6.5 M13.5 2.5 L9 7 M6.5 13.5 H2.5 V9.5 M2.5 13.5 L7 9');
  const PUT_BACK = icon('M13.5 2.5 L9.5 6.5 M9.5 3.5 V6.5 H12.5 M2.5 13.5 L6.5 9.5 M6.5 12.5 V9.5 H3.5');

  /** @type {Map<string, { panel: HTMLElement, button: HTMLElement }>} the panels wired, by key */
  const wired = new Map();
  /** @type {Map<string, () => void>} what a panel does as it expands or goes back */
  const hooks = new Map();

  /** @param {string} key */
  const sideOf = (key) => L.panel(key).rail;
  /** The data-module of a panel's rail. @param {string} key */
  const railOf = (key) => L.rail(sideOf(key)).module;

  /** @param {string} key */
  A.expandLabel = function expandLabel(key) {
    const name = L.panel(key).name.toLowerCase();
    return S.panels.expanded === key ? `Put the ${name} back` : `Expand the ${name}`;
  };

  /**
   * While a panel is expanded, its rail's other panels show folded: all but one that never hides
   * (the Needs you alert), whose rows stay in sight. @param {string} key
   */
  A.foldedByExpanded = function foldedByExpanded(key) {
    const expanded = S.panels.expanded, panel = L.panel(key);
    return Boolean(expanded && panel && key !== expanded && panel.rail === sideOf(expanded) && panel.never !== 'hidden');
  };

  /** @param {string} key @param {() => void} run */
  A.onExpandChange = (key, run) => { hooks.set(key, run); };

  /** @param {string} key @param {HTMLElement} button */
  function syncButton(key, button) {
    const label = A.expandLabel(key), on = S.panels.expanded === key;
    // The label says which way the button goes, so it carries no aria-pressed to say it twice.
    button.classList.toggle('is-on', on);
    button.setAttribute('aria-label', label);
    A.titleWithKey(button, label, EXPANDS[key]);
    button.innerHTML = on ? PUT_BACK : EXPAND;
  }

  /** Expands a panel, putting back any other, or puts it back; whether it changed. @param {string} key @param {boolean} on */
  A.setExpanded = function setExpanded(key, on) {
    const part = wired.get(key);
    if (!part || (S.panels.expanded === key) === on) return false;
    if (on) {
      if (part.panel.classList.contains('hidden')) return false;
      if (S.panels.expanded) A.setExpanded(S.panels.expanded, false);
      // The panel and its rail open first: either one folded would put it straight back.
      if (A.panelNav?.enabled) A.panelNav.open(key, true);
      else A.setPanelState(key, 'open');
      A.setModuleCollapsed(railOf(key), false);
    }
    S.panels.expanded = on ? key : null;
    part.panel.classList.toggle('is-wide', on);
    syncButton(key, part.button);
    A.refreshModules();
    A.fitRails(sideOf(key));
    hooks.get(key)?.();
    return true;
  };

  /** @param {string} key */
  A.toggleExpanded = (key) => A.setExpanded(key, S.panels.expanded !== key);

  /** Escape: puts back the panel expanded; whether there was one. */
  A.putBackExpanded = () => {
    const key = S.panels.expanded;
    return key !== null && A.setExpanded(key, false);
  };

  /**
   * After a panel folds, opens, hides or shows (A.panelsChanged), or a view hides one: the expanded
   * panel needs itself and its rail open and on screen, and goes back as one of the rail's other
   * panels opens. @param {string} key @param {boolean} opened
   */
  A.syncExpanded = function syncExpanded(key, opened) {
    const expanded = S.panels.expanded;
    const part = expanded ? wired.get(expanded) : null;
    if (!expanded || !part) return;
    if (A.panelState(expanded) !== 'open' || S.modules.collapsed.has(railOf(expanded)) ||
        part.panel.classList.contains('hidden') || (opened && A.foldedByExpanded(key))) {
      A.setExpanded(expanded, false);
    }
  };

  A.wireExpand = function wireExpand() {
    for (const key of Object.keys(EXPANDS)) {
      const panel = document.getElementById(L.panel(key).id);
      const fold = panel && panel.querySelector('.mod-x');
      if (!panel || !fold || !fold.parentNode) continue;
      const button = AUR.button('mod-btn', '', () => A.toggleExpanded(key));
      fold.parentNode.insertBefore(button, fold);
      wired.set(key, { panel, button });
      syncButton(key, button);
    }
  };
})();
