'use strict';

// Stand-ins for running a view's code without Babylon or a page clock: a value that accepts
// anything, a scene disposed in Babylon's order, timers that can be read back, and a view built over them.

const assert = require('node:assert/strict');
const { fakeDocument, fakeElement } = require('./fake-dom');
const { runRenderer } = require('./renderer-source');

// A Proxy handler for an object whose missing properties are each `anything()`, kept once read.
const accepting = { get: (target, key) => (key in target ? target[key] : (target[key] = anything())) };

// Callable, constructible, and every property is another one: it stands in for Babylon and for
// whatever a drawing helper returns.
function anything() {
  return new Proxy(function () {}, { ...accepting, apply: () => anything(), construct: () => anything() });
}

// A camera as AUR.travelRig makes one, marked as a travel's (AUR.travelDraws).
const travelCamera = () => ({ name: 'travel-camera', metadata: { travel: true } });

// AUR.worlds for a view to make its globe and moons with, `globe(scene, opts)` making each one's mesh:
// a world keeps the light it is given (`sun`), and its detail map never comes. `made` lists them.
function fakeWorlds(globe) {
  const made = [];
  return {
    made,
    textures: { SIZES: { low: { detail: 1024 }, balanced: { detail: 1024 }, high: { detail: 2048 } }, PLACEHOLDER: { planet: 128 } },
    worldSpec: () => ({}), moonSpec: () => ({}),
    createWorld(scene, spec, opts) {
      const world = { globe: globe(scene, opts), spec: { cls: 'rocky' }, outerRadius: opts.radius * 1.05, sun: null,
        setSun(at) { world.sun = at; }, setClouds() {}, update() {}, show: () => new Promise(() => {}) };
      made.push(world);
      return world;
    },
  };
}

// A scene as `new BABYLON.Scene(engine)` makes one: listed by `engine` until disposed, holding the
// pending data it is given. It disposes as Babylon 9.36 does: once; its onDisposeObservable first,
// where an observer that throws skips the ones after it and its error is not thrown (it is kept in
// `engine.disposeErrors`, which assertNoDisposeErrors reads); then it leaves the engine's list and
// is disposed. Setting its active camera notifies onActiveCameraChanged; `frame()` runs its
// onBeforeRenderObservable's observers, as a render does. What else a view asks of it (its other
// observables, its metadata) accepts anything.
function fakeScene(engine) {
  const observers = [], cameraObservers = [], beforeRender = [];
  let activeCamera = null;
  if (!engine.disposeErrors) engine.disposeErrors = [];
  const scene = new Proxy({
    isDisposed: false, pendingData: new Set(),
    get activeCamera() { return activeCamera; },
    set activeCamera(camera) { activeCamera = camera; for (const fn of cameraObservers) fn(scene); },
    onActiveCameraChanged: { add: (fn) => cameraObservers.push(fn) },
    onBeforeRenderObservable: {
      add: (fn) => { beforeRender.push(fn); return fn; },
      remove: (fn) => { if (beforeRender.includes(fn)) beforeRender.splice(beforeRender.indexOf(fn), 1); },
      clear: () => { beforeRender.length = 0; },
    },
    frame: () => { for (const fn of [...beforeRender]) fn(scene); },
    getEngine: () => engine,
    onDisposeObservable: { add: (fn) => observers.push(fn), addOnce: (fn) => observers.push(fn) },
    addPendingData: (data) => scene.pendingData.add(data),
    removePendingData: (data) => scene.pendingData.delete(data),
    dispose() {
      if (scene.isDisposed) return;
      try {
        for (const fn of observers.splice(0)) fn(scene);
      } catch (error) {
        engine.disposeErrors.push(error); // Babylon logs it and goes on disposing
      }
      const index = engine.scenes.indexOf(scene);
      if (index > -1) engine.scenes.splice(index, 1);
      scene.isDisposed = true;
    },
  }, accepting);
  engine.scenes.push(scene);
  return scene;
}

// setTimeout and clearTimeout to give a script; delays() lists the timers set and not yet cleared,
// and run() runs them, those they set included.
function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimeout: (fn, ms) => { pending.set(next, { fn, ms }); return next++; },
    clearTimeout: (id) => { pending.delete(id); },
    delays: () => [...pending.values()].map((timer) => timer.ms),
    run() {
      for (let ran = 0; pending.size && ran < 100; ran++) {
        const [id, timer] = pending.entries().next().value;
        pending.delete(id);
        timer.fn();
      }
    },
  };
}

// A view of `file` over stand-ins for Babylon (but for what `babylon` gives), the page and its timers,
// with the parts of its folder that `parts(real)` sets (given the parts the files loaded). Built
// through AUR.buildView.
function loadView(file, { partFiles = [], parts = () => {}, aur = {}, babylon = {} } = {}) {
  const dialog = { listeners: 0, addEventListener() { this.listeners++; }, removeEventListener() { this.listeners--; } };
  const document = Object.assign(fakeDocument(), { body: fakeElement('body'), querySelectorAll: () => [dialog] });
  const timers = fakeTimers();
  const window = { AUR_POLISH: anything(), AUR_GALAXY: anything() };
  runRenderer('util.js', { window, document });
  const real = Object.assign(window.AUR, { log: () => {}, ships: { dispose() {} } }, aur);
  // What util.js and common.js do not define (the Babylon-facing helpers) accepts anything.
  window.AUR = new Proxy(real, accepting);
  const engine = { scenes: [], getRenderingCanvas: () => ({ style: {} }) };
  const made = [];
  const BABYLON = new Proxy({ ...babylon, Scene: function Scene(owner) { return made[made.push(fakeScene(owner)) - 1]; } }, accepting);
  const globals = { window, document, BABYLON, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout };
  runRenderer('scene/common.js', globals);
  for (const part of partFiles) runRenderer(part, globals);
  Object.assign(real, aur); // over what common.js defines too
  parts(real.sceneParts);
  runRenderer(file, globals);
  return { AUR: real, engine, document, dialog, timers, made };
}
/** Asserts that no dispose observer of a stand-in scene of `engine` threw. */
function assertNoDisposeErrors(engine) {
  const thrown = (engine.disposeErrors || []).map((error) => error && error.message);
  assert.deepEqual(thrown, [], 'a dispose observer threw');
}

module.exports = { accepting, anything, assertNoDisposeErrors, fakeScene, fakeTimers, fakeWorlds, loadView, travelCamera };
