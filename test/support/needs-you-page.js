'use strict';

// A page with the Needs you panel (app/chrome-hud.js), the terminal action and the project card
// (app/project/control.js), the real chrome queue (app/chrome-queue.js) and the replay commands
// (app/replay.js), for the tests of the ways to an agent's terminal: a row's Open Terminal and Shift N.
// Main holds each terminal request in `asked` until the test answers it.

const { runApp, runRenderer } = require('./renderer-source');
const { fakeDocument, withClass } = require('./fake-dom');
const { deferred } = require('./main-wiring');

/** The chrome dirty bits as app/state.js defines them, on stubs of the two modules it calls at load. */
function chromeBits() {
  const window = { AUR: { ProjectVcsStatus: { FILTERS: { ALL: 'all' } }, worlds: { textures: { create: () => ({}) } } } };
  runRenderer('app/state.js', { window });
  return window.AUR.app.const.CHROME;
}
const CHROME = chromeBits();

/** The Fleet's order (app/chrome.js `shipsSorted`: attention rank, then the store's), over `state`. */
function fleetOrder(state) {
  const window = { AUR_PANEL_LAYOUT: { panelsOn: () => [] } };
  return runApp(['app/chrome.js'], { state, const: { CHROME } }, { window, document: fakeDocument() }).app.shipsSorted;
}

const TERMINAL_NOT_FOUND = 'The agent’s existing terminal could not be found. It may be closed or running without a terminal.';

/** A live agent in project `project`, waiting on a permission unless `attention` says otherwise. */
const agent = (id, project, attention = 'permission') =>
  ({ id, name: id, project, attention, attentionSince: 0, lastEvent: 0, status: 'Building', kind: 'main' });

/**
 * `ships` are the store's agents, in its order; the page shows `view` of `projectId` (its
 * card drawn when that is a system). `files` are more app modules to load and `more` what they need.
 */
function needsYouPage({ ships = [], view = 'universe', projectId = null, files = [], more = {}, globals = {} } = {}) {
  const document = fakeDocument();
  const asked = [], toasts = [], followed = [], logged = [], keyTitled = [], drawn = { agents: 0 };
  const project = (id) => ({ id, name: id, exists: true, totalBuilds: 0, lastActivity: 0 });
  const state = {
    current: { view, projectId },
    store: { projects: new Map(['p', 'q'].map((id) => [id, project(id)])), ships: new Map(ships.map((s) => [s.id, s])) },
    projectControl: { projectId: null }, terminalRequestSerial: 0, projectForget: { projectId: null, pending: false, note: '' },
    playback: { mode: 'live' }, replayTransitionPending: false, replayBusy: false, replayRequest: 0,
    historyPreviewTs: null, transitionEventQueue: [], streamEpoch: 1,
    needsYouNote: { shipId: null, text: '' }, needsYouFocusBack: null, agentFocus: { shipId: null },
    ...more.state,
  };
  const none = () => {};
  const app = {
    state,
    const: { CHROME },
    shipsSorted: fleetOrder(state),
    shipsInProject: (id) => [...state.store.ships.values()].filter((s) => s.project === id),
    projectName: (id) => id,
    moduleHead: (card) => card.appendChild(document.createElement('h2')),
    // The Fleet (app/chrome.js) draws the Needs you rows with its own.
    renderAgents() { drawn.agents++; app.renderNeedsYou(); },
    renderFeed: none, renderHistory: none, renderProjectSettings: none, renderIdeas: none, renderAgentFocus: none,
    showToast: (text) => toasts.push(text),
    // app/keys.js, when it is loaded, puts its own here.
    titleWithKeyOnce: (el) => keyTitled.push(el),
    // Following an agent opens its system with the cockpit over it, as app/agent-focus.js does.
    async enterAgentFocus(id) {
      followed.push(id);
      await null;
      Object.assign(state.current, { view: 'system', projectId: state.store.ships.get(id).project });
      state.agentFocus.shipId = id;
    },
    ...more.app,
  };
  const window = {
    AU: { openTerminal(id) { const held = deferred(); asked.push({ id, held }); return held.promise; } },
    ...more.window,
  };
  const AUR = runApp(['app/chrome-queue.js', 'app/project/control.js', 'app/replay.js', ...files], app, {
    document, window, globals: { requestAnimationFrame: (frame) => frame(), ...globals },
    aur: { ProjectVcsStatus: { renderDetails() {} }, log: (...args) => logged.push(args.join(' ')) },
  });
  // chrome-hud.js reads the page's global AUR.
  runRenderer('app/chrome-hud.js', { window, document, AUR });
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
  return { app, state, document, AU: window.AU, asked, toasts, followed, logged, keyTitled, drawn, rows, draw, terminalOf, followOf, card };
}

module.exports = { agent, needsYouPage, TERMINAL_NOT_FOUND };
