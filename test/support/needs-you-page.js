'use strict';

// A page with the Needs you panel (app/chrome-hud.js), the terminal action and the project card
// (app/project/control.js), the real chrome queue (app/chrome-queue.js) and the replay commands
// (app/replay.js), for the tests of the ways to an agent's terminal: a row's Open Terminal, Shift N and
// a desktop notification's click. Main holds each terminal request in `asked` until the test answers it;
// each notification raised goes in `notifications`.

const { appLayer, runApp, runRenderer } = require('./renderer-source');
const { fakeDocument, fakeElement, fakeTimers, withClass } = require('./fake-dom');
const { deferred } = require('./main-wiring');

const { CHROME, TOAST_MS } = appLayer().const;

/** The Fleet's order (app/chrome.js `shipsSorted`: attention rank, then the store's), over `state`. */
function fleetOrder(state) {
  const window = { AUR_PANEL_LAYOUT: { panelsOn: () => [] } };
  return runApp(['app/chrome.js'], { state, const: { CHROME } }, { window, document: fakeDocument() }).app.shipsSorted;
}

const TERMINAL_NOT_FOUND = 'The agent’s existing terminal could not be found. It may be closed or running without a terminal.';
const TERMINAL_FAILED = 'Could not open the terminal. Try again.';

/** A live agent in project `project`, waiting on a permission unless `attention` says otherwise. */
const agent = (id, project, attention = 'permission') =>
  ({ id, name: id, project, attention, attentionSince: 0, lastEvent: 0, status: 'Building', kind: 'main' });

/**
 * The page's parts the Needs you panel lives among: the left rail holding its module, and the
 * cockpit (hidden), with what of the CSS decides whether they show: `.hidden` (styles/base.css),
 * `.is-dismissed` and a folded module, which keeps only its header (styles/modules.css), and the fade
 * of what agent focus makes inert (styles/focus-rooms.css).
 */
function page() {
  const document = fakeDocument();
  const byId = (id) => document.getElementById(id);
  const head = Object.assign(document.createElement('header'), { className: 'mod-h' });
  Object.assign(byId('needs-you-panel').dataset, { module: 'needs-you' });
  byId('needs-you-panel').append(head, byId('needs-you-list'), byId('needs-you-status'));
  Object.assign(byId('rail-left').dataset, { module: 'rail-left' });
  byId('rail-left').appendChild(byId('needs-you-panel'));
  byId('agent-focus').className = 'hidden';
  byId('agent-focus').append(byId('agent-focus-action-status'), byId('agent-focus-action-region'));
  document.body.append(byId('rail-left'), byId('agent-focus'));
  document.styleOf = (node) => {
    const up = node.parentNode;
    const folded = up && up.dataset.module && up.classList.contains('is-collapsed') && !node.classList.contains('mod-h');
    const gone = folded || ['hidden', 'is-dismissed'].some((name) => node.classList.contains(name));
    return { display: gone ? 'none' : 'block', opacity: node.inert && document.body.classList.contains('agent-focus-active') ? 0 : 1 };
  };
  return document;
}

/**
 * `ships` are the store's agents, in its order; the page shows `view` of `projectId` (its
 * card drawn when that is a system). `files` are more app modules to load and `more` what they need.
 */
function needsYouPage({ ships = [], view = 'universe', projectId = null, files = [], more = {}, globals = {} } = {}) {
  const document = page();
  const asked = [], toasts = [], followed = [], logged = [], keyTitled = [], notifications = [], drawn = { agents: 0 };
  const project = (id) => ({ id, name: id, exists: true, totalBuilds: 0, lastActivity: 0 });
  const state = {
    current: { view, projectId },
    store: { projects: new Map(['p', 'q'].map((id) => [id, project(id)])), ships: new Map(ships.map((s) => [s.id, s])) },
    projectControl: { projectId: null }, terminalRequestSerial: 0, projectForget: { projectId: null, pending: false, note: '' },
    playback: { mode: 'live' }, replayTransitionPending: false, replayBusy: false, replayRequest: 0,
    historyPreviewTs: null, transitionEventQueue: [], streamEpoch: 1,
    needsYouNote: { shipId: null, text: '' }, needsYouFocusBack: null, windowFocusReturn: null, unheard: new Map(),
    agentFocus: { shipId: null },
    notificationByShip: new Map(), lastNotificationAt: -Infinity,
    ...more.state,
  };
  const none = () => {};
  const app = {
    state,
    // No throttle on notifications (app/store.js): a test raises its own at once.
    const: { CHROME, TOAST_MS, NOTIFICATION_SHIP_THROTTLE_MS: 0, NOTIFICATION_GLOBAL_THROTTLE_MS: 0 },
    shipsSorted: fleetOrder(state),
    shipsInProject: (id) => [...state.store.ships.values()].filter((s) => s.project === id),
    projectName: (id) => id,
    moduleHead: (card) => card.appendChild(document.createElement('h2')),
    // The Fleet (app/chrome.js) draws the Needs you rows with its own.
    renderAgents() { drawn.agents++; app.renderNeedsYou(); },
    renderFeed: none, renderHistory: none, renderProjectSettings: none, renderIdeas: none,
    // app/keys.js, when it is loaded, puts its own here.
    titleWithKeyOnce: (el) => keyTitled.push(el),
    // Following an agent opens its system with the cockpit over it, and makes the rail inert and
    // fades it, as app/agent-focus.js does.
    async enterAgentFocus(id) {
      followed.push(id);
      await null;
      Object.assign(state.current, { view: 'system', projectId: state.store.ships.get(id).project });
      state.agentFocus.shipId = id;
      document.body.classList.add('agent-focus-active');
      document.getElementById('rail-left').inert = true;
      app.renderChromeNow(CHROME.FOCUS);
    },
    // The cockpit, its status line and the line's live region, as app/agent-focus.js draws them.
    renderAgentFocus() {
      const ship = state.store.ships.get(state.agentFocus.shipId);
      document.getElementById('agent-focus').classList.toggle('hidden', !ship);
      if (!ship) return;
      const { note } = app.projectControlPresentation(ship.project, ship.id);
      document.getElementById('agent-focus-action-status').textContent = note;
      app.sayInRegion(document.getElementById('agent-focus-action-region'), note);
    },
    ...more.app,
  };
  class Notification {
    constructor(title, options) {
      Object.assign(this, fakeElement('notification'), { title, body: options.body });
      notifications.push(this);
    }
  }
  const window = Object.assign(document.defaultView, {
    AU: { openTerminal(id) { const held = deferred(); asked.push({ id, held }); return held.promise; } },
    Notification,
    ...more.window,
  });
  const AUR = runApp(['app/chrome-queue.js', 'app/project/control.js', 'app/replay.js', ...files], app, {
    document, window, globals: { requestAnimationFrame: (frame) => frame(), ...globals },
    aur: { ProjectVcsStatus: { renderDetails() {} }, log: (...args) => logged.push(args.join(' ')) },
  });
  // chrome-hud.js reads the page's global AUR.
  runRenderer('app/chrome-hud.js', { window, document, AUR });
  // The real toast, whose time never runs out here; `toasts` are the texts it shows, in order. Its
  // 0 ms timers are the page's tasks, run with a closed dialog's close event (document.runTasks).
  runRenderer('app/toast.js', { window, document, ...fakeTimers(document) });
  const toast = document.body.appendChild(document.getElementById('toast'));
  const append = toast.appendChild;
  toast.appendChild = (node) => { if (node.className === 'toast-text') toasts.push(node.textContent); return append(node); };
  app.wireNeedsYou();

  const list = () => document.getElementById('needs-you-list');
  /** The panel as drawn now: each row's ship id, its Open Terminal's text, disabled and busy, and its note. */
  const rows = () => withClass(list(), 'needs-row').map((row) => {
    const terminal = withClass(row, 'needs-terminal')[0];
    const note = withClass(row, 'project-control-status')[0];
    return {
      id: row.dataset.shipId, text: terminal.textContent, disabled: terminal.disabled,
      busy: terminal.getAttribute('aria-busy'), note: note ? note.textContent : '',
    };
  });
  const draw = () => app.renderChromeNow(CHROME.AGENTS | CHROME.PROJECT);
  const row = (id) => withClass(list(), 'needs-row').find((r) => r.dataset.shipId === id);
  const terminalOf = (id) => withClass(row(id), 'needs-terminal')[0];
  const followOf = (id) => withClass(row(id), 'needs-follow')[0];
  /** The project card's terminal button: its text and whether it is disabled. */
  const card = () => {
    const button = withClass(document.getElementById('project-card'), 'project-terminal')[0];
    return [button.textContent, button.disabled];
  };
  /** What the cockpit's own status says. */
  const cockpit = () => document.getElementById('agent-focus-action-status').textContent;
  return { app, state, document, window, AU: window.AU, asked, toasts, followed, logged, keyTitled, notifications, drawn,
    rows, draw, terminalOf, followOf, card, cockpit };
}

module.exports = { agent, needsYouPage, TERMINAL_NOT_FOUND, TERMINAL_FAILED };
