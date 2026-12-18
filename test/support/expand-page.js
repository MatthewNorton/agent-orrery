'use strict';

// A page with both rails and their panels for test/app-panels-expand.test.js: the real folds and
// layout (app/modules.js, app/panels/layout.js), rail widths (app/panels/resize.js), the expand
// module, the event feed (app/panels/feed.js), the ship's log (app/panels/log/), the keys
// (app/keys.js) and the Tasks panel (app/project/tasks.js).

const L = require('../../src/renderer/panel-layout.js');
const K = require('../../src/renderer/shortcuts.js');
const { appLayer, runApp } = require('./renderer-source');
const { fakeDocument, fakeElement, withClass } = require('./fake-dom');
const { logParts, LOG_FILES } = require('./ship-log-page');

const RIGHT = ['agents', 'galaxies', 'feed', 'log', 'ideas'];
const LEFT = ['needs-you', 'tasks', 'summary'];
const WINDOW_W = 1600;

/** `before` and `after`, which the fake DOM lacks, on an element made by the page. */
function withSiblings(el) {
  el.before = (...nodes) => { for (const node of nodes) el.parentNode.insertBefore(node, el); };
  el.after = (...nodes) => {
    const parent = el.parentNode;
    const next = parent.children[parent.children.indexOf(el) + 1] || null;
    for (const node of nodes) parent.insertBefore(node, next);
  };
  return el;
}

/**
 * A page with both rails and their panels, each a `section.mod` with a header of title and fold
 * chevron, every panel open. The fake DOM knows only simple selectors, so each `[data-module]` answers
 * the two that app/modules.js asks of its header itself.
 */
function page() {
  const document = fakeDocument([]);
  const create = document.createElement;
  document.createElement = (tag) => withSiblings(create(tag));
  document.documentElement = fakeElement('html');
  const modules = [];
  /** @param {string} tag @param {string} id @param {string} key */
  const moduleEl = (tag, id, key) => {
    const el = Object.assign(document.createElement(tag), { id });
    el.setAttribute('data-module', key);
    el.dataset.module = key;
    const own = el.querySelector;
    el.querySelector = (selector) => {
      const head = el.children.find((child) => child.classList && child.classList.contains('mod-h'));
      if (selector === ':scope > .mod-h .mod-x') return head ? withClass(head, 'mod-x')[0] : null;
      if (selector === ':scope > .mod-h .mod-title') return head ? withClass(head, 'mod-title')[0] : null;
      return own(selector);
    };
    modules.push(el);
    return el;
  };
  for (const side of ['left', 'right']) {
    const rail = L.rail(side);
    const railEl = document.body.appendChild(moduleEl('div', rail.side === 'left' ? 'rail-left' : 'sidebar', rail.module));
    for (const key of side === 'left' ? LEFT : RIGHT) {
      const panel = L.panel(key);
      const el = railEl.appendChild(moduleEl('section', panel.id, key));
      el.className = 'panel mod';
      // As index.html has them: the Needs you alert's and the Summary's chevron right in the header
      // (app/modules.js moduleHead), every other panel's after its note in the header's actions.
      const head = el.appendChild(Object.assign(document.createElement('header'), { className: 'mod-h' }));
      head.append(Object.assign(document.createElement('h2'), { className: 'mod-title', textContent: panel.name }));
      const fold = Object.assign(document.createElement('button'), { className: 'mod-x' });
      if (key === 'needs-you' || key === 'summary') {
        head.appendChild(fold);
        continue;
      }
      const actions = head.appendChild(Object.assign(document.createElement('span'), { className: 'panel-head-actions' }));
      const note = actions.appendChild(Object.assign(document.createElement('span'), { className: key === 'log' ? 'panel-note log-note' : 'panel-note' }));
      actions.appendChild(fold);
      if (key === 'feed') el.appendChild(Object.assign(document.createElement('div'), { id: 'feed-list', className: 'feed-list' }));
      if (key === 'log') {
        for (const id of ['log-project', 'log-count']) note.appendChild(Object.assign(document.createElement('span'), { id, className: id }));
        for (const id of ['log-tools', 'log-list']) el.appendChild(Object.assign(document.createElement('div'), { id, className: id }));
      }
    }
  }
  document.querySelectorAll = (selector) => {
    if (selector !== '[data-module]') throw new Error('page knows [data-module] only: ' + selector);
    return modules;
  };

  const app = appLayer();
  Object.assign(app.state, { projectSettings: { open: false }, current: { view: 'system', projectId: 'p' } });
  const dismissed = [], routes = [];
  // The system view, as the ship's log asks it to light a planet and draw or take away a route.
  app.state.activeView = {
    markPlanet() {}, showRoute: (stops) => { routes.push('show'); return stops.length; }, clearRoute: () => { routes.push('clear'); },
  };
  Object.assign(app, {
    uiZoom: () => 1, syncPanelsMenu() {}, closePanelsMenu: () => false,
    // Of the chrome, only the ship's log draws here (app/chrome-queue.js).
    renderChromeNow: (mask) => { if (mask & app.const.CHROME.LOG) app.renderShipLog(); },
    showToast() {}, dismissToast: () => { dismissed.push(1); return false; },
    setRailCount() {}, playbackReferenceTs: () => 10_000, projectName: (id) => id,
  });
  const tokens = { '--rail-l': '296px', '--rail-r': '312px', '--dock-h': '52px', '--space-3': '12px', '--sidebar-compact-w': '56px' };
  const getComputedStyle = (el) => ({ display: 'block', getPropertyValue: (name) => (el === document.documentElement ? tokens[name] || '' : '') });
  const window = { AUR_PANEL_LAYOUT: L, AUR_SHORTCUTS: K, AU: {} };
  const AUR = runApp(['app/modules.js', 'app/panels/layout.js', 'app/panels/resize.js', 'app/panels/expand.js', 'app/panels/feed.js',
    'app/keys.js', 'app/project/tasks.js', ...LOG_FILES], app, {
    document, window,
    aur: {
      isShown: (el) => Boolean(el) && !el.classList.contains('hidden') && !el.classList.contains('is-dismissed'),
      storedJson: (key, fallback) => fallback, storeJson() {},
    },
    globals: { getComputedStyle, innerWidth: WINDOW_W, requestAnimationFrame() {}, navigator: { platform: 'Win32' }, Element: class {} },
  });
  app.wireKeys();
  app.wireExpand();
  app.wireFeed();
  app.wireShipLog();
  app.fitRails();

  const $ = (id) => document.getElementById(id);
  const S = app.state;
  const panelOf = (key) => $(L.panel(key).id);
  const buttonOf = (key) => withClass(panelOf(key), 'mod-btn')[0];
  /** What the button says: pressed, its label and its title. */
  const button = (key) => [String(buttonOf(key).classList.contains('is-on')), buttonOf(key).getAttribute('aria-label'), buttonOf(key).title];
  const wide = (key) => panelOf(key).classList.contains('is-wide');
  /** The panels shown folded, of `keys`. */
  const folded = (keys) => keys.filter((key) => panelOf(key).classList.contains('is-collapsed'));
  const width = (side) => document.documentElement.style[side === 'left' ? '--rail-l' : '--rail-r'];
  const press = (key, mods = {}) => document.fire('keydown', {
    key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, target: null, defaultPrevented: false, ...mods,
  });
  return { AUR, app, S, document, $, panelOf, buttonOf, button, wide, folded, width, press, dismissed, routes, ...logParts($) };
}

module.exports = { page, LEFT, RIGHT };
