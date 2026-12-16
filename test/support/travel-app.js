'use strict';

// src/renderer/app/travel.js with app/route.js and boot.js's A.setView and A.drawFrame, over
// Babylon's own scenes (NullEngine) and views that stand in for the universe and a system.

const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { fakeDocument, fakeElement } = require('./fake-dom');
const { runRenderer, withoutBoot } = require('./renderer-source');
const { fakeWorlds } = require('./scene-fakes');
const M = require('../../src/renderer/travel-math.js');

BABYLON.Logger.LogLevels = BABYLON.Logger.NoneLogLevel;

const FRAME = 1000 / 60;
const SUNS = { p: [30, 0, -12], q: [-40, 0, 20] }; // where the universe draws each system's sun
const GROWING = 0.3; // the scale of a sun's root until the travel's anchor settles it
const ORBIT = { radius: 17, speed: 0.08, spin: 0.15 }; // the system's planet src: its orbit, and its speeds in radians a second

// app/state.js's own constants and starting state, on stubs of the two modules it calls at load.
const REAL = (() => {
  const window = { AUR: { ProjectVcsStatus: { FILTERS: { ALL: 'all' } }, worlds: { textures: { create: () => ({}) } } } };
  runRenderer('app/state.js', { window });
  return window.AUR.app;
})();
const KEY = REAL.const.TRAVEL_STORAGE_KEY;
// The routes a test walks a page through (page.walk), by the view each opens.
const STEPS = { universe: (app) => app.goUniverse(), system: (app) => app.goSystem('p'), planet: (app) => app.goPlanet('p', 'src') };

/**
 * The app showing the universe, with `stored` as the saved Camera travel setting (none if
 * undefined), under reduced motion if `reduced`, with Settings' Camera travel row if `settings`.
 * A NullEngine never compiles a shader: the streak counts as compiled unless `compiled` is false.
 * `views` lists each view built: its name, scene, camera, the batches it was given and the fades.
 */
async function load({ stored, reduced = false, settings = false, compiled = true } = {}) {
  BABYLON.PostProcess.prototype.isReady = () => compiled;
  const motion = { matches: reduced };
  const document = Object.assign(fakeDocument([...(settings ? ['camera-travel', 'camera-travel-value'] : []), 'back-btn', 'planet-card', 'panels-menu']), { body: fakeElement('body') });
  const events = fakeElement('window'); // its key listeners, which page.window.fire runs
  const window = { AU: {}, matchMedia: () => motion, addEventListener: events.addEventListener, fire: events.fire };
  const logged = [], saved = [], waits = [];
  // travel.js's timers with a delay (the one that ends a travel) run when a test says, once they are due
  // by its wall clock (page.waitDue); its others as usual. Its wall clock moves a frame's time with each
  // frame drawn.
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
  runRenderer('util-scene.js', { window, BABYLON }); // AUR.orbitPoint; its drawing helpers are stood in for below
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
    retiredEpochs: new Set(), deferredEpochBatches: [], lastEventSequence: -Infinity, renderQuality: { key: 'high' }, worldMaps: { open: () => 1 },
    travel: { ...REAL.state.travel }, projectSettings: { open: false }, projectSearch: { els: null }, projectDirectory: { open: false },
  };
  const none = () => {};
  const { PLANET } = REAL.const.CHROME;
  window.AUR.app = {
    state, const: { CHROME: { PLANET }, TRAVEL_STORAGE_KEY: KEY, TRAVEL_CHOICES: REAL.const.TRAVEL_CHOICES, FRAME_ERRORS: REAL.const.FRAME_ERRORS,
      FRAME_ERROR_CHARS: REAL.const.FRAME_ERROR_CHARS,
      AGENT_FOCUS_ENVIRONMENTS: { exterior: { camera: 'exterior' } } },
    clearProjectSearch: none, exitAgentFocus: none, stopTasksView: none, startTasksView: none, showShipLog: none, expectShipLog: none,
    refreshProjectSearchFromStore: none, applyEvent: none, chromeMaskFor: () => 0, refreshShipHulls: none, workedShipIds: () => [],
    // The chrome drawn at once: the planet card (app/project/control.js) of each mask with it.
    renderChrome: () => window.AUR.app.renderPlanetCard(),
    scheduleChrome(mask) { if (mask & PLANET) window.AUR.app.renderPlanetCard(); },
    renderHistory: none, renderAgents: none, renderChromeNow: none,
    requestPlanetSystem: async () => null, planetSystemOpened: none,
    activePlanetData: () => (state.activeView && state.activeView.planetData) || null, shipsInProject: () => [],
    planetFolderCounts: () => null, moduleHead: none,
  };
  window.AUR.worldProfile = () => ({ key: 'rocky' });
  for (const file of ['app/replay.js', 'app/route.js', 'app/agent-focus.js', 'app/project/control.js']) runRenderer(file, { window, document, BABYLON });
  // An element as the Esc tests make one: anything with a tag name.
  const Element = { [Symbol.hasInstance]: (target) => Boolean(target) && typeof target.tagName === 'string' };
  runRenderer('app/travel.js', { window, document, BABYLON, ...timers });
  runRenderer('app/travel-controls.js', { window, document, Element });
  runRenderer('app/boot.js', { window, document, BABYLON }, withoutBoot);
  const app = window.AUR.app;
  app.wireTravel();
  app.wireBackButton();

  const views = [];
  let failing = null; // a view whose build throws
  // The view as the tests see it: its name, scene, own camera, the batches it was given and its fades
  // (each with whether its own camera had the scene then), and once it goes, whether its own camera,
  // with the pointer, had the scene. One not `ready` waits as a texture still loading would.
  // `alive`: the scenes alive once its own is made.
  const watched = (name, data, ctx, view) => {
    const { scene } = view;
    const camera = scene.activeCamera;
    const record = { name, data, ctx, scene, camera, view, batches: [], fades: [], ready: true, alive: scene.getEngine().scenes.length };
    const waiting = scene.getWaitingItemsCount.bind(scene);
    scene.getWaitingItemsCount = () => (record.ready ? waiting() : 1);
    views.push(record);
    const { update, setTravelFade, dispose } = view;
    return Object.assign(view, {
      update(batch) { record.batches.push(batch); update(batch); },
      setTravelFade(level) { record.fades.push([level, scene.activeCamera === camera]); setTravelFade(level); },
      dispose() {
        record.left = [scene.activeCamera === camera, Boolean(camera.inputs.attachedToElement)];
        dispose();
      },
    });
  };
  const standIn = (name, radius, beta, anchors) => (eng, data, ctx) => {
    if (failing === name) throw new Error('boom');
    const scene = new BABYLON.Scene(eng);
    const camera = new BABYLON.ArcRotateCamera(`${name}-camera`, -Math.PI / 2, beta, radius, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(null, true);
    return watched(name, data, ctx, {
      scene, update() {}, resize() { if (name === 'universe') camera.radius = 200; },
      travelAnchor: anchors(scene, data), setTravelFade() {},
      dispose: () => window.AUR.disposeView(scene, { dispose() {} }), // as every view ends
    });
  };
  const sphere = (scene, name, radius, at) => {
    const mesh = BABYLON.MeshBuilder.CreateSphere(name, { diameter: 2 * radius, segments: 8 }, scene);
    mesh.position.fromArray(at);
    mesh.isReady = () => true; // a NullEngine material never compiles
    return mesh;
  };
  // The planet view itself (scene/planet/view.js), over stand-ins for its worlds (each a sphere that
  // keeps the light it is given), its sky, its labels and its ships. Its detail map never comes.
  const worlds = fakeWorlds((scene, opts) => sphere(scene, opts.name, opts.radius, [0, 0, 0]));
  Object.assign(window.AUR, {
    worlds,
    color4: (hex, alpha) => new BABYLON.Color4(0, 0, 0, alpha), addSky: () => ({ setSize() {}, setLook() {} }), guiLayer: () => ({ rootContainer: { alpha: 1 }, dispose() {} }), label: () => ({ dispose() {} }),
    shipMesh: (scene, ship) => ({ mesh: new BABYLON.TransformNode(`p_${ship.id}`, scene), scale: 1 }),
    shipLights: none, shipFit: () => ({}), fitShip: none,
  });
  runRenderer('scene/planet/view.js', { window, document, BABYLON, setTimeout: () => 0, clearTimeout: none });
  const planetView = window.AUR.views.planet;
  Object.assign(window.AUR.views, {
    // Each sun under a root still growing in, which the anchor settles at full size, and tilted with
    // its galaxy, as the universe view's are.
    universe: standIn('universe', 175, 0.82, (scene) => {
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
        return sun ? { mesh: sun } : null;
      };
    }),
    // A sun, and the planet src on its orbit, lit from the sun.
    system: standIn('system', 94.5, 0.92, (scene, data) => {
      const sun = sphere(scene, 'sun', 4.5, [0, 0, 0]);
      sun.rotation.y = 0.6; // it spins
      const planet = sphere(scene, 'pl_src', 0.8, [0, 0, 0]);
      let angle = 0.6;
      const orbit = () => window.AUR.orbitPoint(angle, ORBIT.radius, 0, planet.position);
      orbit();
      scene.onBeforeRenderObservable.add(() => {
        angle += ORBIT.speed / 60;
        planet.rotation.y += ORBIT.spin / 60;
        orbit();
      });
      return (route) => {
        if (route.view === 'universe') return { mesh: sun, closeUp: true };
        const src = route.view === 'planet' && route.projectId === data.projectId && route.planetName === 'src';
        return src ? { mesh: planet, light: sun.position } : null;
      };
    }),
    planet: (eng, data, ctx) => {
      if (failing === 'planet') throw new Error('boom');
      return watched('planet', data, ctx, planetView(eng, data, ctx));
    },
  });
  let answer = (id) => ({ project: { id }, planets: [{ name: 'src' }] });
  window.AU.getSystem = async (id) => answer(id);
  let planetAnswer = (id, name) => ({ name, project: { id, seed: 1 }, builds: 0, resources: [] });
  window.AU.getPlanet = async (id, name) => planetAnswer(id, name);

  // `count` frames, each `ms` of wall time after the one before. `idle` passes wall time with no
  // frame, as a hidden window does.
  const idle = (ms) => { clock.now += ms; };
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
  // Frames while `going()` holds, `each()` after each one, at most `limit`; asserts it stopped holding
  // (a regression fails the test instead of hanging it) and returns how many it took.
  const framesWhile = (going, each = () => {}, limit = 400) => {
    let count = 0;
    while (going() && count < limit) { frame(); each(); count++; }
    assert.ok(!going(), `still going after ${limit} frames`);
    return count;
  };
  // The scene drawn on top: the view the travel leaves until its swap, else the view shown.
  const shown = () => (state.travel.trip && state.travel.trip.next ? state.travel.trip.leg.scene : state.activeScene);
  app.showUniverse();
  const page = {
    app, state, engine, views, logged, saved, document, window, motion, frame, idle, turns, travelOut, framesWhile, shown,
    answerWith: (fn) => { answer = fn; },
    answerPlanetWith: (fn) => { planetAnswer = fn; },
    // The systems' and the planets' data held back until the function returned is called.
    holdAnswers() {
      let release;
      const late = new Promise((resolve) => { release = resolve; });
      const [system, planet] = [answer, planetAnswer];
      answer = (...args) => late.then(() => system(...args));
      planetAnswer = (...args) => late.then(() => planet(...args));
      return release;
    },
    failBuilding: (name) => { failing = name; },
    waitDue: () => {
      for (const wait of waits.filter(({ due }) => due <= clock.now)) { waits.splice(waits.indexOf(wait), 1); wait.fn(); }
    },
    queued: () => waits.length, // the timers waiting, due or not
    // The light the world `mesh` draws is given now, as a travel's pose moves it; null if no world draws it.
    lightOf: (mesh) => (worlds.made.find((world) => world.globe === mesh) || {}).sun || null,
    // AUR.travelRig, or with `fn` given, replaced by it.
    rig: (fn) => (fn ? (window.AUR.travelRig = fn) : window.AUR.travelRig),
    // Each rig made from now on gives `fn` what its streak draws, and itself, once it has drawn it;
    // returns what puts the rig back.
    onStreak(fn) {
      const real = window.AUR.travelRig;
      window.AUR.travelRig = (...args) => {
        const rig = real(...args);
        const streak = rig.streak;
        rig.streak = (...drawn) => { streak(...drawn); fn(...drawn, rig); };
        return rig;
      };
      return () => { window.AUR.travelRig = real; };
    },
    back: () => document.getElementById('back-btn').fire('click'),
    // Each view of `path` ('system' for system p, 'planet' for its planet src, 'universe') in turn,
    // asked for as the page shows the one before, and at rest.
    async walk(path) {
      for (const view of path) {
        STEPS[view](app);
        await turns();
        await atRest(page);
      }
    },
  };
  return page;
}

// Once the travel is over and the timers it set have run, one scene is alive and nothing of the
// travel is left but the streak kept (the planet view's glow has passes of its own). Assertions
// compare flags, never a travel itself: printing one prints Babylon.
async function atRest(page, label) {
  page.travelOut();
  await page.turns();
  const kept = page.state.travel.streak && page.state.travel.streak.pass;
  assert.deepEqual([page.engine.scenes.length, Boolean(page.state.travel.trip), page.engine.postProcesses.filter((pass) => pass.name === 'travel-streak' && pass !== kept).length],
    [1, false, 0], label);
}

const heading = (v) => Math.atan2(v.z, v.x);

// Each frame of the travel under way, to its end: the scene drawn on top and, for the object flown
// at there, its radius on screen in pixels, where its center is, and how far the camera is from it
// in its radii, the turn in heading and pitch left to the view's own camera, and the travel's planned
// length in seconds; for a world lit in both views (its anchor answer names a `light`), the way to
// the light it is given then and the way its pole points, each a unit vector [x, y, z] in the
// camera's frame, and the heading, in the world's own frame, of the face it shows the camera.
function flight(page) {
  const seen = [];
  const v = new BABYLON.Vector3();
  for (let frames = 0; page.state.travel.trip && frames < 400; frames++) {
    const scene = page.shown();
    const { leg, timing } = page.state.travel.trip;
    page.frame();
    const camera = scene.activeCamera;
    const at = leg.anchor.getAbsolutePosition();
    const distance = BABYLON.Vector3.Distance(camera.position, at);
    BABYLON.Vector3.ProjectToRef(at, BABYLON.Matrix.IdentityReadOnly, camera.getTransformationMatrix(), new BABYLON.Viewport(0, 0, 1200, 720), v);
    const pixels = (leg.radius / Math.sqrt(distance * distance - leg.radius * leg.radius)) / Math.tan(camera.fov / 2) * 360;
    const eye = camera.position.subtract(at);
    const left = [M.nearestAngle(0, leg.camera.alpha - heading(eye)), leg.camera.beta - Math.acos(eye.y / distance)];
    const one = { scene, pixels, x: v.x, y: v.y, lnDistance: Math.log(distance) - Math.log(leg.radius), left, planned: timing ? timing.total : null };
    if (leg.light) {
      const world = leg.anchor.getWorldMatrix();
      const local = BABYLON.Vector3.TransformNormal(eye, world.clone().invert());
      const seen = (direction) => BABYLON.Vector3.TransformNormal(direction, camera.getViewMatrix()).normalize().asArray();
      const light = page.lightOf(leg.anchor) || leg.light;
      Object.assign(one, { light: seen(light.subtract(at)), pole: seen(BABYLON.Vector3.TransformNormal(BABYLON.Axis.Y, world)), face: heading(local) });
    }
    seen.push(one);
  }
  return seen;
}

// Where the view shown stands once nothing moves: its camera's pose, the scenes alive, its overlays and readiness, and what
// a travel could have left behind (its effect, its observers on the scene).
function settledState({ state, engine, views, document, lightOf }) {
  const scene = state.activeScene;
  const camera = scene.activeCamera;
  const fades = views.find((record) => record.scene === scene).fades;
  return {
    view: state.current.view, projectId: state.current.projectId, scenes: engine.scenes.length, camera: camera.name,
    pose: [camera.alpha, camera.beta, camera.radius, camera.target.x, camera.target.y, camera.target.z].map((n) => Math.round(n * 1e9) / 1e9),
    pointer: camera.inputs.attachedToElement, cameras: scene.cameras.map((c) => c.name),
    effects: scene.cameras.reduce((n, c) => n + c._postProcesses.filter(Boolean).length, 0) + scene.postProcesses.length,
    trip: Boolean(state.travel.trip),
    // How far its overlays are faded, whether the planet card is up, and what its readiness waits for.
    fade: fades.length ? fades.at(-1)[0] : 0, card: !document.getElementById('planet-card').classList.contains('hidden'),
    pending: scene.getWaitingItemsCount(),
    // A planet's tilt and how high its light stands, which a travel's pose changes on the way.
    planet: state.current.view === 'planet' ? planetPose(state, lightOf) : null,
    observers: [scene.onDisposeObservable, scene.onBeforeRenderObservable, scene.onAfterRenderObservable].map((o) => o.observers.length),
  };
}

function planetPose({ activeView, activeScene, current }, lightOf) {
  const { mesh } = activeView.travelAnchor({ view: 'system', projectId: current.projectId, planetName: null });
  const up = lightOf(mesh).subtract(mesh.getAbsolutePosition()).normalize().y;
  return [activeScene.getTransformNodeByName('planet-tilt').rotation.z, up].map((n) => Math.round(n * 1e6) / 1e6);
}

// The angle between two unit vectors [x, y, z].
const apart = (a, b) => Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));

module.exports = { BABYLON, FRAME, KEY, REAL, load, atRest, settledState, flight, apart };
