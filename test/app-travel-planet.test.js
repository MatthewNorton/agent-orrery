'use strict';

// src/renderer/app/travel.js (test/support/travel-app.js) between a system and one of its planets,
// the planet view being scene/planet/view.js itself: the camera flies at the planet on its orbit and
// at the globe, its turn and its timing, the planet's readiness and card, and the routes that share
// no object cut. test/app-travel-end-matrix.test.js has every way such a travel ends.

const assert = require('node:assert/strict');
const test = require('node:test');
const { load, atRest, settledState } = require('./support/travel-app');
const M = require('../src/renderer/travel-math.js');

// A page showing system p at rest, and with `planet`, then planet src.
async function inSystem(options, planet = false) {
  const page = await load(options);
  await page.walk(planet ? ['system', 'planet'] : ['system']);
  return page;
}

test('travel: a planet and back again end where the cuts end, with one scene, the view camera and its pointer; travel off or reduced motion cuts', async () => {
  // The planet, then Back; each step's view at rest, and whether a travel was booked for it.
  const steps = async (page) => {
    const [seen, flew] = [[], []];
    for (const go of [() => page.app.goPlanet('p', 'src'), () => page.back()]) {
      go();
      await page.turns();
      flew.push(Boolean(page.state.travel.trip && page.state.travel.trip.leg));
      await atRest(page);
      seen.push(settledState(page));
    }
    return [...seen, flew];
  };
  const [there, from, flew] = await steps(await inSystem());
  const [cutThere, cutFrom, cut] = await steps(await inSystem({ stored: 'never' }));
  // Following the system, which asks for reduced motion: cuts as well.
  const [reducedThere, reducedFrom, reduced] = await steps(await inSystem({ reduced: true }));
  // A planet a travel's camera drew waits for no detail map; one opened as a cut waits for it.
  assert.deepEqual([there.pending, cutThere.pending], [0, 1]);
  assert.deepEqual([{ ...there, pending: 1 }, from, cut, reducedThere, reducedFrom, reduced], [cutThere, cutFrom, [false, false], cutThere, cutFrom, [false, false]]);
  assert.deepEqual([flew, there.view, there.camera, there.pointer, there.effects, there.card, from.view, from.camera, from.cameras, from.card],
    [[true, true], 'planet', 'pcam', true, 0, true, 'system', 'system-camera', ['system-camera'], false]);
});

// Each rig made from now on reports the point it aims at, and the halo its pass gives the shader.
function watchStreak(page) {
  const seen = { aimed: null, halos: new Set() };
  const effect = { setFloat() {}, setFloat2(name, near, far) { if (name === 'halo') seen.halos.add(`${near},${far}`); } };
  page.onStreak((strength, inward, point, z, veil, rig) => {
    seen.aimed = point.clone();
    const pass = rig.camera._postProcesses.find(Boolean);
    if (pass) pass.onApplyObservable.notifyObservers(effect);
  });
  return seen;
}

test('travel: the streak aims at the planet every frame as it moves on its orbit, and its veil closes nearer a world than a sun', async () => {
  const page = await inSystem();
  const seen = watchStreak(page);
  page.app.goPlanet('p', 'src');
  await page.turns();
  const anchor = page.state.travel.trip.leg.anchor;
  const start = anchor.getAbsolutePosition().clone();
  let [frames, off] = [0, 0];
  seen.aimed = null;
  page.framesWhile(() => page.state.travel.trip && page.state.travel.trip.leg.anchor === anchor, () => {
    if (seen.aimed) off = Math.max(off, seen.aimed.subtract(anchor.getAbsolutePosition()).length());
    frames += seen.aimed ? 1 : 0;
    seen.aimed = null;
  });
  const moved = anchor.getAbsolutePosition().subtract(start).length();
  // Within the planet's own move in one frame of where it is, though it moved most of its radius (0.8).
  assert.ok(frames > 20 && moved > 0.5 && off < 0.03, `${frames} frames, moved ${moved}, off by ${off}`);
  await atRest(page);
  const halos = [];
  for (const go of [() => page.back(), () => page.app.goUniverse()]) {
    halos.push([...seen.halos]);
    seen.halos.clear();
    go();
    await page.turns();
    await atRest(page);
  }
  halos.push([...seen.halos]);
  assert.deepEqual(halos, [[String(M.HALO.world)], [String(M.HALO.world)], [String(M.HALO.sun)]]);
  assert.deepEqual([M.HALO.world[0] < M.HALO.sun[0], M.HALO.world[1] < M.HALO.sun[1]], [true, true], 'nearer a world');
});

test('travel: flying in to a planet, a turn near half a circle stays the short way it started, though the planet moves on past it', async () => {
  const page = await inSystem();
  page.app.goPlanet('p', 'src');
  await page.turns();
  const { leg, next } = page.state.travel.trip;
  // The system's camera set so that the planet view's heading, as its world is lit there, is a hair
  // short of half a turn away; the planet's orbit then carries it past half a turn.
  const turn = M.sunward(next.anchor.getAbsolutePosition(), next.light) - M.sunward(leg.anchor.getAbsolutePosition(), leg.light);
  leg.camera.alpha = next.camera.alpha - turn - (Math.PI - 0.02);
  const alphas = [];
  page.framesWhile(() => page.state.travel.trip && page.state.travel.trip.phase !== 'arrive', () => {
    if (page.state.travel.trip.pose) alphas.push(page.state.travel.trip.pose.alpha);
  });
  const steps = alphas.slice(1).map((alpha, i) => Math.abs(alpha - alphas[i]));
  // Half a turn in the swap's 0.55 s peaks near 0.14 rad a frame; the long way round would jump by radians.
  assert.ok(Math.max(...steps) < 0.2 && Math.abs(alphas.at(-1) - alphas[0]) > 3, `steps up to ${Math.max(...steps)}, turned ${alphas.at(-1) - alphas[0]}`);
  await atRest(page);
});

test('travel: the planet takes the system\'s pose over the departure and its own back over the arrival, a little each frame', async () => {
  // The planet view's tilt each frame the planet's scene is drawn, from the click to rest.
  const tilts = async (page, go) => {
    const seen = [];
    const tilt = () => {
      const scene = page.state.travel.trip ? page.state.travel.trip.leg.scene : page.state.activeScene;
      const node = scene.getTransformNodeByName('planet-tilt');
      if (node) seen.push(node.rotation.z);
    };
    go(page);
    await page.turns();
    page.framesWhile(() => page.state.travel.trip, tilt);
    tilt();
    await atRest(page);
    return seen;
  };
  const arriving = await tilts(await inSystem(), (page) => page.app.goPlanet('p', 'src'));
  const leaving = await tilts(await inSystem(undefined, true), (page) => page.back());
  const steps = (seen) => Math.max(...seen.slice(1).map((tilt, i) => Math.abs(tilt - seen[i])));
  const ends = (seen) => [seen[0], seen.at(-1)].map((tilt) => Math.round(tilt * 1e6) / 1e6);
  assert.deepEqual([ends(arriving), ends(leaving)], [[0, 0.35], [0.35, 0]], 'untilted at the swap, its own tilt at rest');
  assert.ok(steps(arriving) < 0.05 && steps(leaving) < 0.05 && arriving.length > 15 && leaving.length > 8,
    `${arriving.length} and ${leaving.length} frames, steps up to ${steps(arriving)} and ${steps(leaving)}`);
});

test('travel: toward the close-up is the timing in and away from it the timing out, at either end of each camera\'s zoom', async () => {
  // Each view camera's radius limits (a system of eight planets), and each route: from, to and its timing.
  const LIMITS = { universe: [60, 320], system: [18, 220], planet: [13.8, 48] };
  const routes = [['universe', 'system', 'in'], ['system', 'universe', 'out'], ['system', 'planet', 'in'], ['planet', 'system', 'out']];
  const go = { universe: (page) => page.app.goUniverse(), system: (page) => page.app.goSystem('p'), planet: (page) => page.app.goPlanet('p', 'src') };
  for (const [from, to, timing] of routes) {
    for (const radius of LIMITS[from]) {
      for (const nextRadius of LIMITS[to]) {
        const label = `${from} at ${radius} to ${to} at ${nextRadius}`;
        const page = from === 'universe' ? await load() : await inSystem(undefined, from === 'planet');
        page.state.activeScene.activeCamera.radius = radius;
        (to === 'system' && from === 'planet' ? (p) => p.back() : go[to])(page);
        await page.turns();
        const trip = page.state.travel.trip;
        trip.next.camera.radius = nextRadius;
        page.framesWhile(() => trip.phase === 'wait');
        assert.equal(trip.timing.total === M.TIMING.in.total ? 'in' : 'out', timing, label);
        await atRest(page, label);
      }
    }
  }
});

test('travel: the planet view\'s readiness lifts once the travel\'s camera has its scene, so the camera starts at once', async () => {
  const page = await inSystem();
  page.app.goPlanet('p', 'src');
  await page.turns();
  const trip = page.state.travel.trip;
  const planet = page.views.at(-1);
  // Booked: the planet's detail map has not come, but the view no longer waits for it.
  const booked = [planet.name, planet.scene.activeCamera === trip.next.rig.camera, planet.scene.getWaitingItemsCount()];
  page.frame(2);
  assert.deepEqual([...booked, trip.phase], ['planet', true, 0, 'depart']);
  await atRest(page);
});

// Whether the planet card is up.
const card = (page) => !page.document.getElementById('planet-card').classList.contains('hidden');

test('travel: the planet card stays down while a booked travel has the planet\'s scene, and is up again once it is over on the planet', async () => {
  for (const leaving of [false, true]) {
    const page = await inSystem(undefined, leaving);
    const before = card(page);
    (leaving ? (p) => p.back() : (p) => p.app.goPlanet('p', 'src'))(page);
    const waiting = card(page); // waiting for the view: up on the planet left
    await page.turns();
    const up = [card(page)]; // booked
    page.framesWhile(() => page.state.travel.trip, () => {
      if (page.state.travel.trip) page.app.renderPlanetCard(); // the chrome drawn again meanwhile, as live events have it
      up.push(card(page));
    });
    await page.turns();
    const label = leaving ? 'leaving the planet' : 'flying to the planet';
    assert.deepEqual([before, waiting, up.slice(0, -1).some(Boolean), up.at(-1), card(page)], [leaving, leaving, false, !leaving, !leaving], label);
  }
  // The planet view left by a travel goes once that travel is over: a travel to a planet that starts
  // before it goes keeps the card down all the same.
  const page = await inSystem(undefined, true);
  page.back();
  await page.turns();
  page.travelOut();
  const left = page.views.find((record) => record.name === 'planet');
  page.app.goPlanet('p', 'src');
  await page.turns();
  page.frame(3);
  assert.deepEqual([left.scene.isDisposed, Boolean(page.state.travel.trip.leg), card(page)], [true, true, false]);
  await atRest(page);
  assert.equal(card(page), true);
});

test('travel: leaving a planet, the card stays up while the travel waits for the system and as the wait lapses, and goes down once, as the route cuts', async () => {
  const page = await inSystem(undefined, true);
  const release = page.holdAnswers();
  const up = [card(page)];
  page.back();
  up.push(card(page));
  page.frame(3);
  page.app.renderPlanetCard(); // the chrome drawn again meanwhile, as live events have it
  up.push(card(page));
  page.idle(M.WAIT * 1000);
  page.waitDue();
  up.push(Boolean(page.state.travel.trip), card(page)); // the wait lapsed
  release();
  await page.turns();
  up.push(card(page)); // the route cut
  assert.deepEqual(up, [true, true, true, false, true, false]);
  await atRest(page);
  assert.equal(settledState(page).view, 'system');
});

test('travel: a route that shares no object with the view shown is a cut', async () => {
  const cases = [
    ['the universe to a planet', [], (app) => app.goPlanet('p', 'src'), 'planet'],
    ['a planet to the universe', ['planet'], (app) => app.goUniverse(), 'universe'],
    ['a planet to another system', ['planet'], (app) => app.goSystem('q'), 'system'],
    ['a planet to another planet', ['planet'], (app) => app.goPlanet('p', 'docs'), 'planet'],
    ['a system to a planet it does not draw', ['system'], (app) => app.goPlanet('p', 'docs'), 'planet'],
    ['a system to another system', ['system'], (app) => app.goSystem('q'), 'system'],
  ];
  for (const [label, path, go, view] of cases) {
    const page = path.length ? await inSystem(undefined, path.includes('planet')) : await load();
    go(page.app);
    const trip = Boolean(page.state.travel.trip);
    await page.turns();
    await atRest(page, label);
    assert.deepEqual([trip, settledState(page).view, settledState(page).pointer], [false, view, true], label);
  }
});
