// @ts-check
// Shared app-layer state (AUR.app.state) and constants (AUR.app.const).
'use strict';

(function () {
  const AUR = window.AUR;
  const VCS = AUR.ProjectVcsStatus;

  const C = {
    FEED_CAP: 60,
    FEED_SHOW: 30,
    REPLAY_SPEEDS: [1, 10, 100, 1000],
    HISTORY_SLIDER_MAX: 10_000,
    HISTORY_MARKER_LIMIT: 24,
    SEARCH_DEBOUNCE_MS: 120,
    // The folded modules before launch layouts (app/panels/layout.js reads it once, to carry them over).
    MODULES_STORAGE_KEY: 'agent-universe.modules.v1',
    PANEL_LAUNCH_STORAGE_KEY: 'agent-universe.panels.launch.v1', // the At launch layout
    PANEL_NAVIGATION_STORAGE_KEY: 'agent-universe.panel-navigation.v1', // left icons or split rails
    PANEL_SIZES_STORAGE_KEY: 'agent-universe.panel-sizes.v1', // rail widths and panel heights, CSS px
    TOAST_MS: 4500,
    AGENT_FOCUS_ENVIRONMENT_STORAGE_KEY: 'agent-universe.focus-environment.v2', // v2: exterior is the default
    AGENT_FOCUS_VANTAGE_STORAGE_KEY: 'agent-universe.focus-vantage.v1',
    RENDER_QUALITY_STORAGE_KEY: 'agent-universe.render-quality.v1',
    // Graphics tiers, cheapest first; the last is the default (app/render-quality.js). `sky` is the
    // face size of the system and planet views' sky (scene/sky.js), close to the pixels each tier renders.
    RENDER_QUALITIES: Object.freeze([
      Object.freeze({ key: 'low', label: 'Low', resolution: 0.6, steps: 20, stars: 0.4, sky: 1024 }),
      Object.freeze({ key: 'balanced', label: 'Balanced', resolution: 0.8, steps: 32, stars: 0.7, sky: 1536 }),
      Object.freeze({ key: 'high', label: 'High', resolution: 1, steps: 48, stars: 1, sky: 2048 }),
    ]),
    // Settings: the look of that sky, as baked by scripts/bake-sky.js (app/scenery.js), and the
    // system view's orbit rings.
    SKY_LOOK_STORAGE_KEY: 'agent-universe.sky-look.v1',
    SKY_LOOKS: Object.freeze([
      Object.freeze({ key: 'vivid', label: 'Vivid' }),
      Object.freeze({ key: 'soft', label: 'Soft' }),
      Object.freeze({ key: 'distant', label: 'Distant' }),
      Object.freeze({ key: 'faint', label: 'Faint' }),
    ]),
    ORBIT_RINGS_STORAGE_KEY: 'agent-universe.orbit-rings.v1',
    // Settings › Graphics › Camera travel (app/travel-controls.js); `system` travels unless the system asks for reduced motion.
    TRAVEL_STORAGE_KEY: 'agent-universe.camera-travel.v1',
    TRAVEL_CHOICES: Object.freeze([
      Object.freeze({ key: 'system', label: 'Follow system' }),
      Object.freeze({ key: 'always', label: 'Always' }),
      Object.freeze({ key: 'never', label: 'Never' }),
    ]),
    FRAME_ERRORS: 5, // the most errors logged for one scene (app/boot.js)
    FRAME_ERROR_CHARS: 200, // the most of a frame error's text logged
    // Settings › Panels (app/panels/look.js): the panels' fill opacity in percent, and the text
    // size of the chrome as a zoom factor.
    PANEL_OPACITY_STORAGE_KEY: 'agent-universe.panel-opacity.v1',
    PANEL_OPACITY_MIN: 20,
    PANEL_OPACITY_DEFAULT: 86, // the alpha of the --paper token, which the panels keep at the default
    PANEL_OPACITY_MAX: 100,
    TEXT_SIZE_STORAGE_KEY: 'agent-universe.text-size.v1',
    // Settings › Shortcuts (app/keys.js): whether single-key shortcuts are on.
    SINGLE_KEYS_STORAGE_KEY: 'agent-universe.single-keys.v1',
    TEXT_SIZES: Object.freeze([1, 1.1, 1.25, 1.5]),
    // The least room, in CSS px, the chrome was checked to lay out in without its parts overlapping
    // (the view title meets the right rail near 930 wide): text grows only while the window keeps it.
    TEXT_SIZE_ROOM: Object.freeze({ width: 1024, height: 576 }),
    // Where agent focus puts the viewer: `camera` is 'exterior' (a chase camera outside the hull,
    // the default) or 'room' (first person inside it, behind a generated foreground `asset`).
    AGENT_FOCUS_ENVIRONMENTS: Object.freeze({
      exterior: { camera: 'exterior', label: 'CHASE CAMERA', asset: null },
      cockpit: { camera: 'room', label: 'COCKPIT LINK', asset: 'assets/cockpit-frame.png' },
      quarters: { camera: 'room', label: 'LIVING QUARTERS', asset: 'assets/environment-quarters.png' },
      office: { camera: 'room', label: 'ORBITAL OFFICE', asset: 'assets/environment-office.png' },
      station: { camera: 'room', label: 'STATION OBSERVATORY', asset: 'assets/environment-station.png' },
    }),
    AGENT_FOCUS_VANTAGES: Object.freeze({
      forward: 'FORWARD',
      starboard: 'STARBOARD',
      aft: 'AFT',
      port: 'PORT',
    }),
    // Overlay chrome sections as dirty-mask bits (app/chrome-queue.js).
    CHROME: Object.freeze({
      AGENTS: 1 << 0,
      FEED: 1 << 1,
      SUMMARY: 1 << 2,
      PROJECT: 1 << 3,
      PLANET: 1 << 4,
      GALAXIES: 1 << 5,
      SEARCH: 1 << 6,
      SETTINGS: 1 << 7,
      DIRECTORY: 1 << 8,
      IDEAS: 1 << 9,
      FOCUS: 1 << 10,
      HISTORY: 1 << 11,
      NEEDS_YOU: 1 << 12, // the Needs you rows alone; AGENTS draws them with the Fleet
      LOG: 1 << 13, // the SHIP'S LOG (app/panels/log/panel.js)
    }),
  };

  const S = {
    // ---------- store ----------
    store: {
      projects: new Map(), // id -> Project
      ships: new Map(),    // id -> Ship
      feed: [], buildHistogram: null,            // chronological FeedEntry[], capped
      warnings: [],                              // problems this run (snapshot.warnings), pinned above the feed
    },

    // A failure told in an agent's Needs you row (app/chrome-hud.js), until it leaves the panel or any
    // control's next terminal request (app/project/control.js), or history.
    needsYouNote: { shipId: null, text: '' },
    // The ship whose row's focus fell back from its disabled Open Terminal to its follow button, to
    // go back once the button is enabled (app/chrome-hud.js).
    needsYouFocusBack: /** @type {string | null} */ (null),
    // The element focus comes back to with the window, until focus next moves: its focusin is not the
    // viewer's move (app/chrome-hud.js).
    windowFocusReturn: /** @type {Element | null} */ (null),
    // What a live region, the toast included, has to say once no modal dialog or inert chrome hides it,
    // by region; the latest replaces any earlier one (app/toast.js A.sayWhenHeard).
    unheard: /** @type {Map<Element, () => void>} */ (new Map()),
    liveProjectEvents: new Map(),
    galaxyFields: new Map(), // per galaxy key: its emission atlas and star samples (scene/universe/stars.js)
    worldMaps: AUR.worlds.textures.create(), // generated planet maps: their LRU and the workers that fill it (worlds/textures.js)
    renderQuality: C.RENDER_QUALITIES[C.RENDER_QUALITIES.length - 1], // the viewer's graphics tier
    skyLook: 'distant',  // a key of C.SKY_LOOKS
    orbitRings: true,
    panelOpacity: C.PANEL_OPACITY_DEFAULT, // percent
    textSize: 1,         // one of C.TEXT_SIZES

    // ---------- runtime ----------
    engine: null,
    canvas: null,
    activeView: null,   // what the view factory returned (kit/SPEC.md view contract)
    activeScene: null,
    frameErrors: new WeakMap(), // a scene's last error logged and how many it has logged (A.drawFrame)
    current: { view: 'universe', projectId: null, planetName: null },
    // The open planet's system, for its card's solar-system rows: set as the planet opens, fetched
    // again (one request at a time) when a build starts a planet, also one that came while the
    // planet of project `awaited` was opening (`missed`) (app/project/control.js).
    planetSystem: { data: null, arriving: null, loading: false, stale: false, awaited: null, missed: false },
    routeRequestGeneration: 0,
    // The rebuild of the view shown on its way (A.rebuildRoute): its route, and what to run once it lands.
    rebuild: /** @type {{ request: number, after: (() => void) | null } | null} */ (null),
    // Camera travel (app/travel.js, app/travel-controls.js): the Settings choice, the test runs' hold, and the travel under way.
    travel: { mode: 'system', testHold: false, trip: null, streak: null },
    booting: true,
    bootEventQueue: [],
    bootVcsQueue: [],
    lastEventSequence: -Infinity,
    streamEpoch: null,
    retiredEpochs: new Set(),
    deferredEpochBatches: [],
    transitionEventQueue: [],
    replayTransitionPending: false,
    replayRequest: 0,
    replayBusy: false,
    historyPreviewTs: null,
    historyPreviewFrame: null,
    historyPendingPreviewTs: null,
    historyMarkerKey: '',
    historyPerf: {
      inputEvents: 0,
      previewFrames: 0,
      seekRequests: 0,
      maxInputHandlerMs: 0,
    },
    historyEls: null,
    terminalRequestSerial: 0,
    projectControl: {
      projectId: null,
      requestId: 0,
      phase: 'idle',
      code: null,
    },
    taskPanel: {
      owner: 0,
      request: 0,
      projectId: null,
      items: [],
      trusted: false,
      saving: false,
      refreshAfterSave: false,
      status: '',
      error: false,
      focusAfterRender: null,
      interval: null,
      els: null,
    },
    ideaPanel: {
      request: 0,
      items: [],
      busy: false,
      refreshAfterBusy: false,
      selections: new Map(),
      status: '',
      error: false,
      interval: null,
      visibleLimit: 100,
      renderKey: '',
      focusAfterRender: null,
      els: null,
    },
    projectSearch: {
      timer: null,
      query: '',
      filter: VCS.FILTERS.ALL,
      results: [],
      selected: 0,
      sharedKey: null, // a row key two results had at the last render (listbox.js); none is expected
      els: null,
      filterEls: null, // the top bar's GitHub filter, wired with or without the palette
      opener: null,    // what had focus before the palette opened; a pick clears it
    },
    projectDirectory: {
      open: false,
      timer: null,
      query: '',
      results: [],
      selected: 0,
      sharedKey: null,
      els: null,
    },
    modules: { collapsed: new Set() }, // data-module keys of the modules folded to their header
    // the panels hidden in this run (app/panels/layout.js), the sizes the viewer dragged
    // (app/panels/resize.js, panel-layout.js normalizeSizes) and the panel expanded (app/panels/expand.js)
    panels: { hidden: new Set(), sizes: { rails: {}, panels: {} }, expanded: /** @type {string | null} */ (null) },
    commandRail: { els: null },
    // The SHIP'S LOG (app/panels/log/panel.js): the project the system view shows and its log as main
    // worded it (SystemData.trail), kept current by LIVE `trail` events; the revision each session
    // was last worded at; the sessions changed since drawn, and the sections drawn (null: the list
    // is not built); the filter, the row or planet line picked and its file list, the Timelines opened or closed; the system being opened and its
    // trail events since, for a log fetched before they came.
    shipLog: {
      projectId: /** @type {string | null} */ (null),
      trail: /** @type {import('../../types/trail').TrailView | null} */ (null),
      revs: /** @type {Map<string, number>} */ (new Map()),
      stale: /** @type {Set<string>} */ (new Set()),
      drawn: /** @type {Map<string, import('./panels/log/panel.js').DrawnSession> | null} */ (null),
      filter: 'all',
      picked: /** @type {string | null} */ (null),
      // Each session's Timeline the viewer opened (true) or closed (false) since the view or the filter changed (app/panels/log/panel.js).
      timelines: /** @type {Map<string, boolean>} */ (new Map()),
      // The session whose route the map shows (app/panels/log/route.js): the wording drawn, and how many of its stops are on the map.
      route: /** @type {{ session: import('../../types/trail').TrailSessionView, drawn: number } | null} */ (null),
      filesEl: /** @type {HTMLElement | null} */ (null),
      opening: /** @type {string | null} */ (null),
      recent: /** @type {import('../../types/contract').TrailEvent[]} */ ([]),
      exporting: false, // an Export .md out to main
      els: /** @type {{ panel: HTMLElement, list: HTMLElement, project: HTMLElement, count: HTMLElement, exportButton: HTMLButtonElement, compact: HTMLElement | null, note: HTMLElement | null } | null} */ (null),
    },
    agentFocus: {
      shipId: null,
      pendingShipId: null,
      entry: /** @type {number | null} */ (null), // the route generation of the system an entry is opening
      previousFocus: null,
      lastFlightUpdate: 0,
      environment: 'exterior',
      vantage: 'forward',
      els: null,
    },
    projectSettings: {
      open: false,
      owner: 0,
      request: 0,
      busy: false,
      scanPerformed: false,
      scanRoot: '',
      matches: new Map(),
      // Missing projects ticked for Forget selected (app/project/missing.js), by id.
      selected: new Set(),
      status: '',
      error: false,
      // The Projects column's own line, for Add folders.
      addStatus: '',
      addError: false,
      backupStatus: '',
      backupError: false,
      els: null,
    },
    // The project card's Forget button.
    projectForget: { projectId: null, pending: false, note: '' },
    playback: {
      mode: 'live', available: false, indexing: true,
      minTs: null, maxTs: null, cursorTs: null,
      playing: false, speed: 1, truncated: false,
    },
  };

  AUR.app = { state: S, const: C };
  // Lets util.js's AUR.shipTint, which the scenes call with an id, see a ship's local flag.
  AUR.shipLookup = (id) => S.store.ships.get(id) || null;
})();
