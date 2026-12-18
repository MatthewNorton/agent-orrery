'use strict';

// src/renderer/app/panels/expand.js: a list panel expanded from the button in its header (Tasks on
// the left rail; Fleet, Galaxies, the event feed, the ship's log and Ideas on the right), with the
// real folds and layout (app/modules.js, app/panels/layout.js), rail widths (app/panels/resize.js),
// the event feed (app/panels/feed.js), the ship's log (app/panels/log/), the keys (app/keys.js) and
// the Tasks panel's hiding (app/project/tasks.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/renderer/panel-layout.js');
const K = require('../src/renderer/shortcuts.js');
const { appLayer, runApp } = require('./support/renderer-source');
const { fakeDocument, fakeElement, textOf, withClass } = require('./support/fake-dom');
const { did, didPlanet, row, session, stop, trailEvent } = require('./support/ship-log-page');

const RIGHT = ['agents', 'galaxies', 'feed', 'log', 'ideas'];
const LEFT = ['needs-you', 'tasks', 'summary'];
const CARDS = ['tasks', 'agents', 'galaxies', 'log', 'ideas'];
const NAMES = { tasks: 'tasks', agents: 'fleet', galaxies: 'galaxies', log: 'ship\'s log', ideas: 'ideas', feed: 'event feed' };
const LOG_FILES = ['app/panels/log/panel.js', 'app/panels/log/route.js', 'app/panels/log/did.js', 'app/panels/log/timeline.js'];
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
      const head = el.appendChild(Object.assign(document.createElement('header'), { className: 'mod-h' }));
      head.append(Object.assign(document.createElement('h2'), { className: 'mod-title', textContent: panel.name }));
      const actions = head.appendChild(Object.assign(document.createElement('span'), { className: 'panel-head-actions' }));
      actions.appendChild(Object.assign(document.createElement('button'), { className: 'mod-x' }));
      if (key === 'feed') el.appendChild(Object.assign(document.createElement('div'), { id: 'feed-list', className: 'feed-list' }));
      if (key === 'log') {
        const note = head.insertBefore(document.createElement('span'), actions);
        for (const id of ['log-project', 'log-count']) note.appendChild(Object.assign(document.createElement('span'), { id }));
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
  const toasts = [], dismissed = [], routes = [];
  // The system view, as the ship's log asks it to light a planet and draw or take away a route.
  app.state.activeView = {
    markPlanet() {}, showRoute: (stops) => { routes.push('show'); return stops.length; }, clearRoute: () => { routes.push('clear'); },
  };
  Object.assign(app, {
    uiZoom: () => 1, syncPanelsMenu() {}, closePanelsMenu: () => false,
    // Of the chrome, only the ship's log draws here (app/chrome-queue.js).
    renderChromeNow: (mask) => { if (mask & app.const.CHROME.LOG) app.renderShipLog(); },
    showToast: (text) => toasts.push(text), dismissToast: () => { dismissed.push(1); return false; },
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
  return { AUR, app, S, document, $, panelOf, buttonOf, button, wide, folded, width, press, toasts, dismissed, routes };
}

/** What a system view's answer gives the ship's log: the project shown and its log. */
const shown = (projectId, sessions) => ({ projectId, system: { trail: { rev: 1, total: sessions.length, sessions } } });

test('expand: each list card has the feed\'s button, left of its fold chevron, named for the card', () => {
  const { buttonOf, button, panelOf } = page();
  for (const key of [...CARDS, 'feed']) {
    const el = buttonOf(key);
    assert.deepEqual([el.tagName, el.type, el.className], ['BUTTON', 'button', 'mod-btn'], key);
    const actions = withClass(panelOf(key), 'panel-head-actions')[0];
    assert.deepEqual(actions.children.map((child) => child.className), ['mod-btn', 'mod-x'], key);
    assert.match(el.innerHTML, /^<svg viewBox="0 0 16 16" aria-hidden="true">/, key);
  }
  // The feed's title names Shift E; the others have no key.
  assert.deepEqual(button('feed'), ['false', 'Expand the event feed', 'Expand the event feed (Shift E)']);
  assert.equal(buttonOf('feed').getAttribute('aria-keyshortcuts'), 'Shift+E');
  for (const key of CARDS) {
    assert.deepEqual(button(key), ['false', `Expand the ${NAMES[key]}`, `Expand the ${NAMES[key]}`], key);
    assert.equal(buttonOf(key).getAttribute('aria-keyshortcuts'), null, key);
  }
  // The Needs you alert and the Summary have none.
  for (const key of ['needs-you', 'summary']) assert.equal(buttonOf(key), undefined, key);
});

test('expand: each card expands from its button, widens its rail, folds its rail\'s other panels, and goes back', () => {
  const { S, buttonOf, button, wide, folded, width } = page();
  for (const key of CARDS) {
    const side = L.panel(key).rail;
    const others = side === 'left' ? LEFT.filter((k) => k !== key) : RIGHT.filter((k) => k !== key);
    const across = side === 'left' ? RIGHT : LEFT;
    const shut = buttonOf(key).innerHTML;
    buttonOf(key).fire('click');
    assert.deepEqual([S.panels.expanded, wide(key), button(key)],
      [key, true, ['true', `Put the ${NAMES[key]} back`, `Put the ${NAMES[key]} back`]], key);
    assert.notEqual(buttonOf(key).innerHTML, shut, `${key}: the icon turns to put back`);
    // 46% of a 1600 px window is past 640: the rail is 640 px; the other rail keeps its width.
    assert.deepEqual([width(side), width(side === 'left' ? 'right' : 'left')], ['640px', side === 'left' ? '312px' : '296px'], key);
    // All but the Needs you alert, which never hides while an agent waits.
    assert.deepEqual(folded(others), others.filter((other) => other !== 'needs-you'), `${key}: its rail's other panels show folded`);
    assert.deepEqual([folded([key]), folded(across)], [[], []], `${key}: itself and the other rail open`);
    assert.equal(S.modules.collapsed.size, 0, `${key}: no panel's own fold changed`);
    buttonOf(key).fire('click');
    assert.deepEqual([S.panels.expanded, wide(key), button(key)[0], width(side)], [null, false, 'false', side === 'left' ? '296px' : '312px'], key);
    assert.deepEqual(folded([...LEFT, ...RIGHT]), [], `${key}: every panel open again`);
    assert.equal(buttonOf(key).innerHTML, shut, key);
  }
});

test('expand: the rail\'s other panels come back as they were, a folded one still folded', () => {
  const { app, S, buttonOf, folded } = page();
  app.setModuleCollapsed('galaxies', true);
  app.setModuleCollapsed('summary', true);
  buttonOf('ideas').fire('click');
  assert.deepEqual([folded(RIGHT), [...S.modules.collapsed]], [['agents', 'galaxies', 'feed', 'log'], ['galaxies', 'summary']]);
  buttonOf('ideas').fire('click');
  assert.deepEqual(folded([...LEFT, ...RIGHT]), ['summary', 'galaxies']);
  // A folded card opens as it expands, and stays open after.
  buttonOf('galaxies').fire('click');
  assert.deepEqual([S.panels.expanded, S.modules.collapsed.has('galaxies')], ['galaxies', false]);
});

test('expand: one card at a time, on the same rail or across, and the feed is put back as another takes its place', () => {
  const { S, $, buttonOf, button, wide, width, folded } = page();
  S.store.feed.push({ kind: 'build', text: 'Built src', ts: 9000 });
  buttonOf('agents').fire('click');
  buttonOf('ideas').fire('click');
  assert.deepEqual([S.panels.expanded, wide('agents'), button('agents')[0], wide('ideas')], ['ideas', false, 'false', true]);
  assert.deepEqual(folded(RIGHT), ['agents', 'galaxies', 'feed', 'log']);

  buttonOf('feed').fire('click');
  const list = $('feed-list');
  assert.equal(withClass(list, 'feed-clock').length, 1, 'the expanded feed shows each event\'s time of day');
  list.scrollTop = 200;
  list.classList.add('is-scrolled');
  buttonOf('tasks').fire('click');
  assert.deepEqual([S.panels.expanded, wide('feed'), button('feed')[0], width('right'), width('left')], ['tasks', false, 'false', '312px', '640px']);
  // The feed went back as it does from its own button: its short list, at its newest event.
  assert.deepEqual([withClass(list, 'feed-clock').length, withClass(list, 'feed-row').length, list.scrollTop, list.classList.contains('is-scrolled')], [0, 1, 0, false]);
  assert.deepEqual(folded(RIGHT), [], 'the right rail\'s panels open again');
  // The Needs you alert stays open beside an expanded panel: it never hides while an agent waits.
  assert.deepEqual(folded(LEFT), ['summary']);
});

test('expand: Escape puts the expanded card back, and with none expanded goes on to the toast', () => {
  const { S, buttonOf, press, dismissed } = page();
  for (const key of CARDS) {
    buttonOf(key).fire('click');
    const pressed = press('Escape');
    assert.deepEqual([S.panels.expanded, pressed.prevented, dismissed.length], [null, 1, 0], key);
  }
  press('Escape');
  assert.equal(dismissed.length, 1);
});

test('expand: folding or hiding the expanded card, folding its rail or opening one of its rail\'s other panels puts it back', () => {
  const { app, S, buttonOf, wide } = page();
  const ways = {
    fold: (key) => app.setModuleCollapsed(key, true),
    hide: (key) => app.togglePanelHidden(key),
    'fold its rail': (key) => app.setModuleCollapsed(L.rail(L.panel(key).rail).module, true),
    'open another': (key) => app.setModuleCollapsed(L.panel(key).rail === 'left' ? 'summary' : key === 'log' ? 'ideas' : 'log', false),
    'fold every panel': () => app.toggleAllRails(),
  };
  for (const key of CARDS) {
    for (const [way, act] of Object.entries(ways)) {
      app.applyPanelLayout(Object.fromEntries(L.PANELS.map((p) => [p.key, 'open'])));
      for (const module of ['rail-left', 'rail-right']) app.setModuleCollapsed(module, false);
      buttonOf(key).fire('click');
      assert.equal(S.panels.expanded, key, `${key}, ${way}`);
      act(key);
      assert.deepEqual([S.panels.expanded, wide(key)], [null, false], `${key}, ${way}`);
    }
  }
  // A panel of the other rail opening leaves it expanded.
  app.applyPanelLayout(Object.fromEntries(L.PANELS.map((p) => [p.key, 'open'])));
  for (const module of ['rail-left', 'rail-right']) app.setModuleCollapsed(module, false);
  buttonOf('agents').fire('click');
  app.setModuleCollapsed('summary', true);
  app.setModuleCollapsed('summary', false);
  assert.equal(S.panels.expanded, 'agents');
});

test('expand: Tasks goes back as a view hides it, and cannot expand while hidden', () => {
  const { app, S, panelOf, buttonOf, wide, width } = page();
  S.taskPanel.els = { panel: panelOf('tasks') };
  buttonOf('tasks').fire('click');
  assert.equal(S.panels.expanded, 'tasks');
  app.stopTasksView(); // a view switch
  assert.deepEqual([S.panels.expanded, wide('tasks'), width('left')], [null, false, '296px']);
  assert.equal(app.setExpanded('tasks', true), false);
  assert.equal(S.panels.expanded, null);
  // Another panel expanded stays so as Tasks hides.
  panelOf('tasks').classList.remove('hidden');
  buttonOf('agents').fire('click');
  app.stopTasksView();
  assert.equal(S.panels.expanded, 'agents');
});

test('expand: the ship\'s log goes back as another view hides it, stays expanded from one system to the next, and cannot expand while hidden', () => {
  const { app, S, panelOf, buttonOf, wide, width, folded } = page();
  app.showShipLog(null); // the universe map, as the page starts
  assert.deepEqual([panelOf('log').classList.contains('hidden'), app.setExpanded('log', true), S.panels.expanded], [true, false, null]);
  app.showShipLog(shown('p', [session()]));
  buttonOf('log').fire('click');
  assert.deepEqual([S.panels.expanded, wide('log'), width('right'), folded(RIGHT)], ['log', true, '640px', ['agents', 'galaxies', 'feed', 'ideas']]);
  app.showShipLog(shown('q', [])); // another system
  assert.deepEqual([S.panels.expanded, wide('log')], ['log', true]);
  app.showShipLog(null); // a view switch
  assert.deepEqual([S.panels.expanded, wide('log'), width('right'), folded(RIGHT)], [null, false, '312px', []]);
  assert.equal(buttonOf('log').getAttribute('aria-label'), 'Expand the ship\'s log');
  // Another panel expanded stays so as the log hides.
  app.showShipLog(shown('p', [session()]));
  buttonOf('agents').fire('click');
  app.showShipLog(null);
  assert.equal(S.panels.expanded, 'agents');
});

test('expand: the ship\'s log expands while empty or unreadable, and a folded log draws its sessions as it expands', () => {
  const { app, S, $, buttonOf } = page();
  const sessions = () => withClass($('log-list'), 'log-session').length;
  app.setModuleCollapsed('log', true);
  app.showShipLog(shown('p', [session()]));
  assert.equal(sessions(), 0, 'folded, it builds no rows');
  buttonOf('log').fire('click');
  assert.deepEqual([S.panels.expanded, S.modules.collapsed.has('log'), sessions()], ['log', false, 1]);
  buttonOf('log').fire('click');
  assert.deepEqual([S.panels.expanded, sessions()], [null, 1], 'put back, it stays open with its sessions');
  app.showShipLog(shown('p', []));
  buttonOf('log').fire('click');
  assert.deepEqual([S.panels.expanded, textOf($('log-list'))], ['log', 'No log yet. Sessions in this project are logged as their agents work.']);
  app.showShipLog({ projectId: 'p', system: { trail: null } });
  assert.deepEqual([S.panels.expanded, textOf($('log-list'))], ['log', 'The ship\'s log could not be read.']);
});

test('expand: a picked planet line, a drawn route and its line under the header stay through expanding, a redraw and putting back', () => {
  const { app, S, $, buttonOf, wide, routes } = page();
  const routed = session({ route: { stops: [stop('docs'), stop('src')], earlier: 0, cut: false }, did: did({ planets: [didPlanet()] }) });
  app.showShipLog(shown('p', [routed]));
  const first = (name) => withClass($('log-list'), name)[0];
  first('log-route').fire('click');
  first('log-did-planet').fire('click');
  const held = () => [S.shipLog.route && S.shipLog.route.session.id, first('log-route-note').hidden, textOf(first('log-route-note')),
    first('log-did-planet').getAttribute('aria-pressed'), first('log-route').getAttribute('aria-label')];
  const before = held();
  assert.deepEqual(before, ['a1', false, 'Route on the map: 2 stops', 'true', 'Hide the route']);
  buttonOf('log').fire('click');
  assert.deepEqual([wide('log'), held()], [true, before], 'expanded');
  // A newer wording of the session redraws its section while expanded.
  app.takeShipLogEvent(trailEvent({ ...routed, ship: 'Orion-1b', to: 3000 }, 2, { total: 1 }));
  app.renderShipLog();
  assert.deepEqual([S.panels.expanded, textOf(first('log-ship')), held()], ['log', 'Orion-1b', before], 'redrawn');
  buttonOf('log').fire('click');
  assert.deepEqual([wide('log'), held()], [false, before], 'put back');
  assert.deepEqual(routes, ['show'], 'the route was drawn once and never taken away');
});

test('expand: with a neighbor expanded the ship\'s log shows folded, its own fold and its route left as they were', () => {
  const { app, S, $, buttonOf, folded, routes } = page();
  app.showShipLog(shown('p', [session({ route: { stops: [stop('docs')], earlier: 0, cut: false } })]));
  withClass($('log-list'), 'log-route')[0].fire('click');
  buttonOf('agents').fire('click');
  assert.deepEqual([folded(['log']), S.modules.collapsed.has('log'), S.shipLog.route !== null, routes], [['log'], false, true, ['show']]);
  buttonOf('agents').fire('click');
  assert.deepEqual([folded(['log']), withClass($('log-list'), 'log-route-note')[0].hidden], [[], false]);
});

test('expand: the ship\'s log stays expanded at either recording level, as main reads it again, and through a filter', async () => {
  const { AUR, app, S, $, buttonOf, wide } = page();
  const asked = () => withClass($('log-list'), 'log-asked').map(textOf);
  app.showShipLog(shown('p', [session({ title: null })])); // level 1: signals only
  buttonOf('log').fire('click');
  assert.deepEqual(asked(), []);
  for (const [title, said] of [['Add a CSV export', ['Asked: "Add a CSV export"']], [null, []]]) {
    // A change of level while not on LIVE: the log is read again (app/panels/log/level.js).
    AUR.fetchSystem = async () => ({ trail: { rev: 2, total: 1, sessions: [session({ title, rows: [row(), row({ ts: 900, kind: 'wait', words: 'Waited', object: '', planet: null, key: null, files: [] })], rowTotal: 2 })] } });
    await app.reloadShipLog();
    assert.deepEqual([S.panels.expanded, wide('log'), asked()], ['log', true, said], String(title));
  }
  withClass($('log-tools'), 'chip').find((chip) => chip.textContent === 'Waits').fire('click');
  assert.deepEqual([S.panels.expanded, withClass($('log-list'), 'log-row').map((b) => b.getAttribute('aria-label'))], ['log', ['14:02 Waited']]);
});

test('expand: the feed keeps its own ways in, Shift E and the panels menu\'s entry, and its expanded list', () => {
  const { app, S, $, press, button, wide, folded } = page();
  S.store.feed.push({ kind: 'build', text: 'Built src', ts: 9000 }, { kind: 'spawn', text: 'Launched Orion-1', ts: 9500 });
  const shifted = press('E', { shiftKey: true });
  assert.deepEqual([shifted.prevented, S.panels.expanded, wide('feed'), button('feed')], [1, 'feed', true, ['true', 'Put the event feed back', 'Put the event feed back (Shift E)']]);
  assert.deepEqual(folded(RIGHT), ['agents', 'galaxies', 'log', 'ideas']);
  assert.equal(withClass($('feed-list'), 'feed-clock').length, 2);
  assert.equal(app.expandLabel('feed'), 'Put the event feed back');
  app.toggleExpanded('feed'); // the panels menu's entry
  assert.deepEqual([S.panels.expanded, app.expandLabel('feed'), withClass($('feed-list'), 'feed-clock').length], [null, 'Expand the event feed', 0]);
  assert.deepEqual([app.setExpanded('feed', true), app.setExpanded('feed', true), S.panels.expanded], [true, false, 'feed']);
  assert.deepEqual([app.setExpanded('feed', false), app.setExpanded('feed', false), S.panels.expanded], [true, false, null]);
});

test('expand: a rail width dragged while one of its panels is expanded is kept apart, for either rail', () => {
  const { S, buttonOf, width } = page();
  S.panels.sizes.rails.leftExpanded = 500;
  S.panels.sizes.rails.rightExpanded = 520;
  buttonOf('tasks').fire('click');
  assert.equal(width('left'), '500px');
  buttonOf('agents').fire('click');
  assert.deepEqual([width('left'), width('right')], ['296px', '520px']);
});

test('expand: a rail drag ends as the expanded panel goes back under it, and the rail\'s own width is left alone', () => {
  const { app, S, document, $, buttonOf, width } = page();
  // The fake DOM's style lacks removeProperty, which a panel with no kept height asks for.
  for (const panel of L.PANELS) if ($(panel.id)) $(panel.id).style.removeProperty = () => {};
  app.wirePanelSizes();
  const rail = $('rail-left');
  const grip = withClass(rail, 'rail-grip')[0];
  rail.getBoundingClientRect = () => ({ width: parseFloat(width('left')) });
  let captured = null;
  grip.removeEventListener = () => {};
  grip.setPointerCapture = (id) => { captured = id; };
  grip.releasePointerCapture = (id) => { if (captured === id) { captured = null; grip.fire('lostpointercapture'); } };
  buttonOf('tasks').fire('click');
  const wide = parseFloat(width('left'));
  grip.fire('pointerdown', { button: 0, clientX: wide, pointerId: 1 });
  grip.fire('pointermove', { clientX: wide - 40, pointerId: 1 });
  assert.deepEqual([S.panels.sizes.rails.leftExpanded, width('left')], [wide - 40, `${wide - 40}px`]);
  // Tasks goes back mid-drag (Escape, or a poll that could not read the task file).
  app.putBackExpanded();
  assert.equal(width('left'), '296px');
  grip.fire('pointermove', { clientX: wide - 20, pointerId: 1 });
  assert.deepEqual([S.panels.sizes.rails.left, S.panels.sizes.rails.leftExpanded, width('left'), captured], [undefined, wide - 40, '296px', null]);
  assert.equal(document.documentElement.classList.contains('is-resizing'), false);
});

test('expand: a header\'s two buttons never share a verb, and the label alone says which way the expand button goes', () => {
  const { app, buttonOf, panelOf } = page();
  app.refreshModules();
  const verbs = (key) => [withClass(panelOf(key), 'mod-x')[0], buttonOf(key)].map((el) => el.getAttribute('aria-label').split(' ')[0]);
  assert.deepEqual(verbs('agents'), ['Fold', 'Expand']);
  buttonOf('galaxies').fire('click'); // Fleet shows folded beside it
  assert.deepEqual([verbs('agents'), verbs('galaxies')], [['Open', 'Expand'], ['Fold', 'Put']]);
  for (const key of [...CARDS, 'feed']) assert.equal(buttonOf(key).getAttribute('aria-pressed'), null, key);
});

test('expand: the Needs you alert folds and opens beside an expanded Tasks without putting it back', () => {
  const { app, S, buttonOf, folded } = page();
  buttonOf('tasks').fire('click');
  app.setModuleCollapsed('needs-you', true);
  assert.deepEqual([S.panels.expanded, folded(['needs-you'])], ['tasks', ['needs-you']]);
  app.setModuleCollapsed('needs-you', false);
  assert.deepEqual([S.panels.expanded, folded(['needs-you'])], ['tasks', []]);
});

test('expand: the style sheet caps the Needs you alert above an expanded panel and hides its height grip', () => {
  const fs = require('node:fs'), path = require('node:path');
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8');
  const css = read('styles/rail.css'), html = read('index.html');
  /** A rule's declarations, by property. @param {string} selector */
  const rule = (selector) => {
    const from = css.indexOf(`\n${selector} {`);
    assert.ok(from >= 0, selector);
    const body = css.slice(css.indexOf('{', from) + 1, css.indexOf('}', from));
    return Object.fromEntries(body.split(';').map((part) => part.split(':').map((side) => side.trim())).filter(([name]) => name));
  };
  // The alert neither grows nor shrinks there: its height is the one the viewer set (its rows' own
  // with none set), cut off at 40% of the rail, however long the expanded panel's list is.
  const [grow, shrink, ...basis] = rule('.mod--alert:not(.is-collapsed):has(~ .mod.is-wide)').flex.split(' ');
  assert.deepEqual([grow, shrink, basis.join(' ')], ['0', '0', 'var(--panel-h, auto)']);
  assert.equal(rule('.mod--alert:not(.is-collapsed):has(~ .mod.is-wide)')['max-height'], '40%');
  assert.equal(rule('.mod--alert:has(~ .mod.is-wide) + .panel-grip').display, 'none');
  // `~` reaches later siblings only: the alert comes before the left rail's expandable panel.
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('rail-left') >= 0 && at('needs-you-panel') > at('rail-left') && at('needs-you-panel') < at('tasks-panel'), 'the alert, before Tasks');
  assert.match(html, /class="mod mod--alert[^"]*" id="needs-you-panel"/);
});
