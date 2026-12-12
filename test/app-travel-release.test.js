'use strict';

// src/renderer/app/travel.js and scene/travel.js (test/support/travel-app.js): each step that puts a
// travel's view at rest runs even if one before it throws, and a rig that fails as it is made leaves
// its scene as it found it.

const assert = require('node:assert/strict');
const test = require('node:test');
const { BABYLON, load, atRest, settledState } = require('./support/travel-app');

// The next call of `owner[key]` throws `message`; the one after works again.
function failOnce(owner, key, message) {
  const real = owner[key];
  owner[key] = function () { owner[key] = real; throw new Error(message); };
}

// Each step of putting the system's leg at rest, made to throw once: the system view's record, and
// its leg's rig.
const STEPS = {
  gone: (view) => failOnce(view.scene.onDisposeObservable, 'remove', 'gone'),
  camera: (view) => {
    const { get, set } = Object.getOwnPropertyDescriptor(BABYLON.Scene.prototype, 'activeCamera');
    Object.defineProperty(view.scene, 'activeCamera', { configurable: true, get,
      set() { Object.defineProperty(view.scene, 'activeCamera', { configurable: true, get, set }); throw new Error('camera'); } });
  },
  pointer: (view) => failOnce(view.camera, 'attachControl', 'pointer'),
  rig: (view, rig) => { const dispose = rig.dispose; rig.dispose = () => { dispose(); throw new Error('rig'); }; },
  fade: (view) => failOnce(view.fades, 'push', 'fade'),
};

// The system shown at rest after the step `name` threw: only that step's own effect is missing.
async function assertRested(page, name, control = true) {
  await atRest(page, name);
  const system = page.views[1];
  const now = settledState(page);
  const rested = system.fades.filter(([level, own]) => level === 0 && own).length; // the fade put back once its camera has the scene
  assert.deepEqual([now.view, now.camera, now.pointer, now.cameras, now.effects, control, rested, page.logged.includes(`camera travel undo failed: Error: ${name}`)],
    ['system', 'system-camera', name !== 'pointer', ['system-camera'], 0, true, name === 'fade' ? 0 : 1, true], name);
}

test('travel: a step of the undo of a booking that throws leaves the later steps to run and both views at rest', async () => {
  for (const [name, fail] of Object.entries(STEPS)) {
    const page = await load();
    const real = page.rig();
    let [rigs, control] = [0, true];
    page.rig((scene, from, tier) => {
      const rig = real(scene, from, tier);
      if (++rigs !== 2) return rig;
      const attach = scene.attachControl;
      scene.attachControl = (...args) => { attach.apply(scene, args); control = true; };
      control = false;
      // The booking's last step throws; the system's leg then fails at `name` as it is put back.
      const left = page.views[0].scene.onBeforeRenderObservable;
      left.add = () => { fail(page.views[1], rig); throw new Error('watch'); };
      return rig;
    });
    page.app.goSystem('p');
    await page.turns();
    assert.equal(page.logged.at(-1), 'camera travel failed: Error: watch', name);
    await assertRested(page, name, control);
  }
});

test('travel: a step that throws as a travel ends, before or after its swap, leaves the later steps to run and the view at rest', async () => {
  for (const phase of ['depart', 'arrive']) {
    // The travel's own steps first: its frame, the view left's disposal watch and the new scene's pointer.
    const own = phase === 'depart' ? {
      observer: (trip) => failOnce(trip.leg.scene.onBeforeRenderObservable, 'remove', 'observer'),
      left: (trip) => failOnce(trip.leg.scene.onDisposeObservable, 'remove', 'left'),
      scene: (trip) => failOnce(trip.next.scene, 'attachControl', 'scene'),
    } : { observer: (trip) => failOnce(trip.leg.scene.onBeforeRenderObservable, 'remove', 'observer') };
    for (const [name, fail] of [...Object.entries(own), ...Object.entries(STEPS)]) {
      const page = await load();
      page.app.goSystem('p');
      await page.turns();
      page.frame(phase === 'depart' ? 5 : 50);
      const trip = page.state.travel.trip;
      assert.equal(trip.phase, phase, name);
      const leg = phase === 'depart' ? trip.next : trip.leg;
      if (name in own) own[name](trip);
      else fail(page.views[1], leg.rig);
      page.app.endTravel();
      await assertRested(page, `${name}`);
    }
  }
});

test('travel: a streak pass whose disposal throws still takes its camera with it, and each error is logged', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(5);
  const pass = page.state.travel.trip.next.rig.camera._postProcesses.find(Boolean);
  failOnce(pass, 'dispose', 'pass');
  page.app.endTravel();
  await assertRested(page, 'pass');

  // Its camera's disposal throws too, once it has gone: both are logged, in turn.
  const both = await load();
  both.app.goSystem('p');
  await both.turns();
  both.frame(5);
  const camera = both.state.travel.trip.next.rig.camera;
  failOnce(camera._postProcesses.find(Boolean), 'dispose', 'pass');
  const dispose = camera.dispose;
  camera.dispose = function (...args) { dispose.apply(this, args); throw new Error('camera'); };
  both.app.endTravel();
  await atRest(both);
  const now = settledState(both);
  assert.deepEqual([now.view, now.cameras, now.effects, both.logged.filter((line) => line.startsWith('camera travel undo failed'))],
    ['system', ['system-camera'], 0, ['camera travel undo failed: Error: pass', 'camera travel undo failed: Error: camera']]);
});

test('travel: a rig that throws as it is made, before or after its streak exists, leaves its scene without its camera or streak', async () => {
  // Last, its streak's disposal throws too: that is logged, and the error passed on is still the rig's own.
  for (const where of ['streak', 'samples', 'released']) {
    const page = await load();
    const [Real, samples] = [BABYLON.PostProcess, Object.getOwnPropertyDescriptor(BABYLON.PostProcess.prototype, 'samples')];
    let made = 0; // the streak kept, then the universe's rig's, then the system's
    if (where === 'streak') {
      BABYLON.PostProcess = function (...args) { if (++made === 3) throw new Error('streak'); return new Real(...args); };
    } else {
      Object.defineProperty(BABYLON.PostProcess.prototype, 'samples', { configurable: true, get: samples.get,
        set(value) {
          if (++made !== 2) return samples.set.call(this, value);
          if (where === 'released') this.dispose = function (...args) { Real.prototype.dispose.apply(this, args); throw new Error('released'); };
          throw new Error('samples');
        } });
    }
    try {
      page.app.goSystem('p');
      await page.turns();
    } finally {
      BABYLON.PostProcess = Real;
      Object.defineProperty(BABYLON.PostProcess.prototype, 'samples', samples);
    }
    await atRest(page, where);
    const now = settledState(page);
    const failed = `camera travel failed: Error: ${where === 'streak' ? 'streak' : 'samples'}`;
    assert.deepEqual([now.view, now.cameras, now.effects, page.logged],
      ['system', ['system-camera'], 0, where === 'released' ? ['camera travel undo failed: Error: released', failed] : [failed]], where);
  }
});

test('travel: the streak kept goes when Settings turns travel off, at a test run\'s hold, and at a new graphics tier', async () => {
  for (const how of ['never', 'hold', 'tier']) {
    const page = await load({ settings: true });
    page.app.goSystem('p');
    await page.turns();
    await atRest(page, how);
    const kept = page.state.travel.streak.pass;
    if (how === 'never') page.document.getElementById('camera-travel').children[2].fire('click');
    else if (how === 'hold') page.app.holdTravel();
    else page.app.dropTravelStreak(); // what app/render-quality.js calls for a new tier
    assert.deepEqual([Boolean(page.state.travel.streak), page.engine.postProcesses.includes(kept), page.engine.postProcesses.length], [false, false, 0], how);
  }
});

test('travel: the view a travel left goes without taking the cursor the new view has set', async () => {
  const page = await load();
  page.app.goSystem('p');
  await page.turns();
  page.frame(50);
  assert.equal(page.state.travel.trip.phase, 'arrive');
  page.travelOut(); // the view left goes in the next task
  // A planet hovered in the new view since the swap; the canvas only for that task, as a NullEngine has none.
  const canvas = { style: { cursor: 'pointer' }, addEventListener() {}, removeEventListener() {} };
  const own = page.engine.getRenderingCanvas;
  page.engine.getRenderingCanvas = () => canvas;
  try {
    await page.turns();
  } finally {
    page.engine.getRenderingCanvas = own;
  }
  await atRest(page);
  assert.deepEqual([Boolean(page.views[0].left), canvas.style.cursor], [true, 'pointer']);
});

// Babylon resets the canvas cursor as a scene lets the pointer go (its detachControl), which a
// NullEngine, with no canvas to attach to, never does: the shown view's scene lets it go at booking.
test('travel: booking a travel lets the pointer of the view shown go, before the swap', async () => {
  const page = await load();
  const scene = page.state.activeScene;
  let letGo = 0;
  const detach = scene.detachControl;
  scene.detachControl = function () { letGo++; return detach.call(this); };
  page.app.goSystem('p');
  await page.turns();
  assert.deepEqual([Boolean(page.state.travel.trip && page.state.travel.trip.leg), page.state.travel.trip.phase, letGo], [true, 'wait', 1]);
  page.app.endTravel();
  await atRest(page);
});
