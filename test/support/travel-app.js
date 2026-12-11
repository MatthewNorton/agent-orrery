'use strict';

// src/renderer/app/travel.js with app/route.js and boot.js's A.setView and A.drawFrame, over
// Babylon's own scenes (NullEngine) and views that stand in for the universe and a system.

const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { fakeDocument, fakeElement } = require('./fake-dom');
const { runRenderer, withoutBoot } = require('./renderer-source');

BABYLON.Logger.LogLevels = BABYLON.Logger.NoneLogLevel;

const FRAME = 1000 / 60;
const SUNS = { p: [30, 0, -12], q: [-40, 0, 20] }; // where the universe draws each system's sun
const GROWING = 0.3; // the scale of a sun's root until the travel's anchor settles it

// app/state.js's own constants and starting state, on stubs of the two modules it calls at load.
const REAL = (() => {
  const window = { AUR: { ProjectVcsStatus: { FILTERS: { ALL: 'all' } }, worlds: { textures: { create: () => ({}) } } } };
  runRenderer('app/state.js', { window });
  return window.AUR.app;
})();
const KEY = REAL.const.TRAVEL_STORAGE_KEY;

/**
 * The app showing the universe, with `stored` as the saved Camera travel setting (none if
 * undefined), under reduced motion if `reduced`, with Settings' Camera travel row if `settings`.
 * A NullEngine never compiles a shader: the streak counts as compiled unless `compiled` is false.
 * `views` lists each view built: its name, scene, camera, the batches it was given and the fades.
 */
async function load({ stored, reduced = false, settings = false, compiled = true } = {}) {
  BABYLON.PostProcess.prototype.isReady = () => compiled;
  const motion = { matches: reduced };
  const document = Object.assign(fakeDocument([...(settings ? ['camera-travel', 'camera-travel-value'] : []), 'back-btn', 'panels-menu']), { body: fakeElement('body') });
  const events = fakeElement('window'); // its key listeners, which page.window.fire runs
  const window = { AU: {}, matchMedia: () => motion, addEventListener: events.addEventListener, fire: events.fire };
  const logged = [], saved = [], waits = [];
  // travel.js's timers with a delay (the one that ends a travel) run when a test says (page.waitOut, or
  // page.waitDue for those due by its wall clock); its others as usual. Its wall clock moves a frame's
  // time with each frame drawn.
  const clock = { now: 0 };
  let serial = 0, step = FRAME;
  const timers = {
    setTimeout: (fn, ms, ...args) => (ms ? waits.push({ id: ++serial, fn: () => fn(...args), due: clock.now + ms }) && serial : setTimeout(fn, ms, ...args)),
    clearTimeout(id) {
      const at = waits.findIndex((wait) => wait.id === id);
      if (at >= 0) waits.splice(at, 1);
      else clearTimeout(id);
    },
    performance: { now: () => clock.now },
  };
  runRenderer('util.js', { window, document });
  for (const file of ['travel-math.js', 'shortcuts.js']) runRenderer(file, { window });
  Object.assign(window.AUR, {
    log: (...args) => logged.push(args.join(' ')), ships: { dispose() {} },
    storedJson: (key, fallback) => (key === KEY && stored !== undefined ? stored : fallback), storeJson: (...args) => saved.push(args),
  });
  runRenderer('scene/common.js', { window, document, BABYLON });
  runRenderer('scene/travel.js', { window, BABYLON });
  const engine = new BABYLON.NullEngine({ renderWidth: 1200, renderHeight: 720, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
  engine.getDeltaTime = () => step;
  const state = {
    engine, activeView: null, activeScene: null, frameErrors: new WeakMap(), current: { view: 'universe', projectId: null, planetName: null },
    store: { projects: new Map([['p', { id: 'p' }], ['q', { id: 'q' }]]), ships: new Map([['s', { id: 's', project: 'p' }]]) },
    agentFocus: { shipId: null, pendingShipId: null, environment: 'exterior' }, planetSystem: {}, routeRequestGeneration: 0, streamEpoch: 1,
    retiredEpochs: new Set(), deferredEpochBatches: [], lastEventSequence: -Infinity, renderQuality: { key: 'high' },
    travel: { ...REAL.state.travel }, projectSettings: { open: false }, projectSearch: { els: null }, projectDirectory: { open: false },
  };
  const none = () => {};
  window.AUR.app = {
    state, const: { CHROME: {}, TRAVEL_STORAGE_KEY: KEY, TRAVEL_CHOICES: REAL.const.TRAVEL_CHOICES, FRAME_ERRORS: REAL.const.FRAME_ERRORS, FRAME_ERROR_CHARS: REAL.const.FRAME_ERROR_CHARS,
      AGENT_FOCUS_ENVIRONMENTS: { exterior: { camera: 'exterior' } } },
    clearProjectSearch: none, exitAgentFocus: none, stopTasksView: none, renderChrome: none, startTasksView: none,
    refreshProjectSearchFromStore: none, applyEvent: none, chromeMaskFor: () => 0, refreshShipHulls: none, workedShipIds: () => [],
    scheduleChrome: none, renderHistory: none, renderAgents: none, renderChromeNow: none,
  };
  for (const file of ['app/replay.js', 'app/route.js', 'app/agent-focus.js']) runRenderer(file, { window, document, BABYLON });
  // An element as the Esc tests make one: anything with a tag name.
  const Element = { [Symbol.hasInstance]: (target) => Boolean(target) && typeof target.tagName === 'string' };
  runRenderer('app/travel.js', { window, document, BABYLON, Element, ...timers });
  runRenderer('app/boot.js', { window, document, BABYLON }, withoutBoot);
  const app = window.AUR.app;
  app.wireTravel();
  app.wireBackButton();

  const views = [];
  let failing = null; // a view whose build throws
  const build = (name, radius, beta, anchors) => (eng, data, ctx) => {
    if (failing === name) throw new Error('boom');
    const scene = new BABYLON.Scene(eng);
    const camera = new BABYLON.ArcRotateCamera(`${name}-camera`, -Math.PI / 2, beta, radius, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(null, true);
    // `alive`: the scenes alive once this one is made.
    const record = { name, data, ctx, scene, camera, batches: [], fades: [], ready: true, anchors: anchors(scene, data), alive: eng.scenes.length };
    scene.getWaitingItemsCount = () => (record.ready ? 0 : 1); // as a texture still loading would
    views.push(record);
    return {
      scene,
      update: (batch) => record.batches.push(batch),
      resize() { if (name === 'universe') camera.radius = 200; },
      travelAnchor: (route) => record.anchors(route),
      // Each fade, and whether the view's own camera had the scene then.
      setTravelFade: (level) => record.fades.push([level, scene.activeCamera === camera]),
      // Whether its own camera, with the pointer, had the scene when the view went.
      dispose() {
        record.left = [scene.activeCamera === camera, Boolean(camera.inputs.attachedToElement)];
        window.AUR.disposeView(scene, { dispose() {} }); // as every view ends
      },
    };
  };
  const sphere = (scene, name, radius, at) => {
    const mesh = BABYLON.MeshBuilder.CreateSphere(name, { diameter: 2 * radius, segments: 8 }, scene);
    mesh.position.fromArray(at);
    mesh.isReady = () => true; // a NullEngine material never compiles
    return mesh;
  };
  Object.assign(window.AUR.views, {
    // Each sun under a root still growing in, which the anchor settles at full size, and tilted with
    // its galaxy, as the universe view's are.
    universe: build('universe', 175, 0.82, (scene) => {
      const suns = new Map(Object.entries(SUNS).map(([id, at]) => {
        const root = new BABYLON.TransformNode(`g_${id}`, scene);
        root.position.fromArray(at);
        root.scaling.setAll(GROWING);
        root.rotation.set(0.3, 0, -0.2);
        const sun = sphere(scene, `sun_${id}`, 1.65, [0, 0, 0]);
        sun.parent = root;
        sun.computeWorldMatrix(true);
        return [id, sun];
      }));
      return (route) => {
        const sun = route.view === 'system' && suns.get(route.projectId);
        if (sun) sun.parent.scaling.setAll(1);
        return sun || null;
      };
    }),
    system: build('system', 94.5, 0.92, (scene, data) => {
      const sun = sphere(scene, 'sun', 4.5, [0, 0, 0]);
      sun.rotation.y = 0.6; // it spins
      return (route) => (route.view === 'system' && route.projectId === data.projectId ? sun : null);
    }),
  });
  let answer = (id) => ({ project: { id }, planets: [{ name: 'src' }] });
  window.AU.getSystem = async (id) => answer(id);

  // `count` frames, each `ms` of wall time after the one before.
  const frame = (count = 1, ms = FRAME) => {
    step = ms;
    for (let i = 0; i < count; i++) { clock.now += ms; app.drawFrame(); }
    step = FRAME;
  };
  // Lets the routes' answers and the timers they start come in.
  const turns = async (count = 4) => { for (let i = 0; i < count; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
  // Frames until the travel is over, at most `limit`; returns how many it took.
  const travelOut = (limit = 400) => {
    let count = 0;
    while (state.travel.trip && count < limit) { frame(); count++; }
    return count;
  };
  // The scene drawn on top: the view the travel leaves until its swap, else the view shown.
  const shown = () => (state.travel.trip && state.travel.trip.next ? state.travel.trip.leg.scene : state.activeScene);
  app.showUniverse();
  return {
    app, state, engine, views, logged, saved, document, window, motion, frame, turns, travelOut, shown,
    answerWith: (fn) => { answer = fn; },
    failBuilding: (name) => { failing = name; },
    waitOut: () => { for (const { fn } of waits.splice(0)) fn(); },
    waitDue: () => {
      for (const wait of waits.filter(({ due }) => due <= clock.now)) { waits.splice(waits.indexOf(wait), 1); wait.fn(); }
    },
    queued: () => waits.length, // the timers waitOut would run
    // AUR.travelRig, or with `fn` given, replaced by it.
    rig: (fn) => (fn ? (window.AUR.travelRig = fn) : window.AUR.travelRig),
  };
}

// Once the travel is over and the timers it set have run, one scene is alive and nothing of the
// travel is left but the streak kept. Assertions compare flags, never a travel itself: printing one
// prints Babylon.
async function atRest(page, label) {
  page.travelOut();
  await page.turns();
  const kept = page.state.travel.streak && page.state.travel.streak.pass;
  assert.deepEqual([page.engine.scenes.length, Boolean(page.state.travel.trip), page.engine.postProcesses.filter((pass) => pass !== kept).length],
    [1, false, 0], label);
}

// Where the view shown stands once nothing moves: its camera's pose, the scenes alive, and what
// a travel could have left behind (its effect, its observers on the scene).
function settledState({ state, engine }) {
  const scene = state.activeScene;
  const camera = scene.activeCamera;
  return {
    view: state.current.view, projectId: state.current.projectId, scenes: engine.scenes.length, camera: camera.name,
    pose: [camera.alpha, camera.beta, camera.radius, camera.target.x, camera.target.y, camera.target.z].map((n) => Math.round(n * 1e9) / 1e9),
    pointer: camera.inputs.attachedToElement, cameras: scene.cameras.map((c) => c.name),
    effects: scene.cameras.reduce((n, c) => n + c._postProcesses.filter(Boolean).length, 0) + scene.postProcesses.length,
    trip: Boolean(state.travel.trip),
    observers: [scene.onDisposeObservable, scene.onBeforeRenderObservable, scene.onAfterRenderObservable].map((o) => o.observers.length),
  };
}

module.exports = { BABYLON, FRAME, KEY, REAL, load, atRest, settledState };
