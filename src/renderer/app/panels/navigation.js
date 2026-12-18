// @ts-check
// The left icon rail selects one of the existing panels. Each panel stays in its own container,
// so its inputs, list position and event handlers survive both selection and layout changes.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/navigation.js');
  const S = A.state, C = A.const;
  const L = window.AUR_PANEL_LAYOUT;

  // Order on the strip. Only these static paths go into the SVG, never a label from a project.
  const ICONS = {
    agents: '<path fill="currentColor" stroke="none" d="M2 3 22 12 2 21 6 12Z"/>',
    galaxies: '<circle cx="12" cy="12" r="6"/><ellipse cx="12" cy="12" rx="11" ry="3.5" transform="rotate(-32 12 12)"/>',
    feed: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
    ideas: '<path d="M9 18h6M10 21h4M9 15c0-3-3.5-3.1-3.5-7a6.5 6.5 0 0 1 13 0c0 3.9-3.5 4-3.5 7Z"/>',
    summary: '<path d="M3 20h18M5 16v-5m7 5V4m7 12V8" stroke-width="2.2"/>',
    project: '<path d="M2 5h8l2 3h10v12H2zM2 10h20"/>',
    tasks: '<path d="m2 7 2 2 4-5m-6 12 2 2 4-5m3-6h10m-10 9h10"/>',
    log: '<path d="M6 3h14v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v18m3-13h6m-6 4h5"/>',
    planet: '<circle cx="11" cy="13" r="8"/><circle cx="20" cy="4" r="2"/>',
    'needs-you': '<path d="M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5m9-9v6m0 3v1"/>',
  };
  /** @typedef {{ panel: HTMLElement, button: HTMLButtonElement, count: HTMLElement }} Item */
  /** @type {Map<string, Item>} */
  const items = new Map();
  let enabled = false;
  /** @type {string | null} */
  let current = null;
  /** @type {HTMLElement} */
  let rail;

  // The menu and Settings follow the same order as the controls on screen.
  function groups() {
    if (enabled) return [
      { label: 'Icon rail', panels: Object.keys(ICONS).map((key) => L.panel(key)) },
      { label: L.rail('bottom').label, panels: L.panelsOn('bottom') },
    ];
    return L.RAILS.map((rail) => ({ label: rail.label, panels: L.panelsOn(rail.side) }));
  }

  /** Keep keyboard focus on a visible control when an icon or its drawer disappears.
   * @param {HTMLElement} icons @param {HTMLElement} [drawer] */
  function returnFocus(icons, drawer) {
    if (icons.contains(document.activeElement) || drawer?.contains(document.activeElement)) {
      document.getElementById('panels-toggle')?.focus();
    }
  }

  /** @param {string} key @param {Item} item */
  function sync(key, item) {
    const state = A.panelState(key);
    const hidden = state === 'hidden' || !L.showsIn(L.panel(key), S.current.view) ||
      item.panel.classList.contains('hidden');
    if (hidden && !item.button.hidden) returnFocus(item.button, item.panel);
    item.button.hidden = hidden;
    if (current === key && (hidden || state === 'folded')) close(!hidden);
  }

  function refresh() {
    if (!enabled) return;
    items.forEach((item, key) => sync(key, item));
  }

  /** Counts share the panel renderers' refresh cycle. Tasks and Needs you can appear independently of a view switch.
   * @param {string} key @param {number} n */
  function setCount(key, n) {
    const item = items.get(key);
    if (!item) return;
    if (item.count.textContent !== String(n)) {
      item.count.textContent = String(n);
      item.button.setAttribute('aria-label', L.panel(key).name + ', ' + n);
    }
    if (enabled && (key === 'needs-you' || key === 'tasks')) sync(key, item);
  }

  function close(refocus = true) {
    const item = current && items.get(current);
    if (!item) return false;
    current = null;
    A.putBackExpanded();
    item.panel.classList.remove('is-current-panel');
    item.button.setAttribute('aria-expanded', 'false');
    if (refocus) item.button.focus();
    return true;
  }

  /** @param {boolean} show */
  function setVisible(show) {
    if (!show) {
      returnFocus(rail, current ? items.get(current)?.panel : undefined);
      close(false);
    }
    rail.hidden = !show;
    A.syncPanelsToggle();
  }

  /** Open from an icon, a panel shortcut or an expand action.
   * @param {string} key @param {boolean} [focusPanel] */
  function open(key, focusPanel = false) {
    const item = items.get(key);
    if (!enabled || !item || current === key) return;
    if (item.panel.classList.contains('hidden')) {
      A.showToast(L.panel(key).name + ' is unavailable in this view');
      return;
    }
    close(false);
    if (rail.hidden) setVisible(true);
    if (A.panelState(key) === 'hidden') A.togglePanelHidden(key);
    current = key;
    item.panel.classList.add('is-current-panel');
    item.button.setAttribute('aria-expanded', 'true');
    A.setPanelState(key, 'open');
    item.button.scrollIntoView({ block: 'nearest' });
    if (focusPanel) item.panel.focus({ preventScroll: true });
  }

  /** @param {string} key @param {boolean} [focusPanel] */
  function toggle(key, focusPanel = false) {
    if (current === key) return close();
    open(key, focusPanel);
  }

  /** @param {boolean} useIcons */
  function setEnabled(useIcons) {
    close(false);
    A.putBackExpanded();
    enabled = useIcons;
    rail.hidden = !enabled;
    document.body.classList.toggle('panel-navigation', enabled);
    if (enabled) {
      // The split rails' folded rules hide their contents, including any selected drawer.
      for (const { module } of L.RAILS) {
        if (module && S.modules.collapsed.has(module)) A.setModuleCollapsed(module, false);
      }
      refresh();
    }
    AUR.storeJson(C.PANEL_NAVIGATION_STORAGE_KEY, enabled);
    if (S.booting) return; // boot wires these controls after the initial layout
    A.refreshModules();
    A.syncPanelsToggle();
    A.refreshShortcutList();
    A.refreshLaunchRows();
    A.renderShipLog();
    if (!enabled) A.renderChromeNow(C.CHROME.GALAXIES);
    A.refitRails();
  }

  A.panelNav = {
    get enabled() { return enabled; },
    get current() { return current; },
    get visible() { return !rail.hidden; },
    groups, setEnabled, setVisible, refresh, setCount, open, toggle, close,
  };

  /** @param {boolean} useIcons */
  A.wirePanelNavigation = function wirePanelNavigation(useIcons) {
    const nav = document.getElementById('panel-navigation');
    if (!nav) return;
    rail = nav;
    for (const [key, icon] of Object.entries(ICONS)) {
      const { id, name } = L.panel(key);
      const panel = document.getElementById(id);
      if (!panel) continue;
      panel.tabIndex = -1;
      const button = AUR.button('panel-nav-button', '', (/** @type {MouseEvent} */ event) => toggle(key, event.detail === 0));
      button.dataset.panel = key;
      button.setAttribute('aria-controls', id);
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', name);
      A.titleWithKey(button, name, 'panel-' + key);
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
        'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + icon + '</svg>';
      const count = button.appendChild(AUR.el('span', 'panel-nav-count'));
      items.set(key, { button, panel, count });
      rail.appendChild(button);
    }
    setEnabled(useIcons);
  };
})();
