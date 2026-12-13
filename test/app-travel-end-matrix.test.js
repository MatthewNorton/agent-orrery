'use strict';

// Every way a camera travel ends (src/renderer/app/travel.js over test/support/travel-app.js), on
// each of its four routes and in each phase it can end in, leaves the view shown at rest: one scene,
// its own camera with the pointer, nothing of the travel left on it, its overlays back, the planet
// card up on a planet and only there, and its readiness waiting for no detail map once a travel's
// camera has drawn it. So does a new graphics tier, which leaves the travel to run to its end.

const assert = require('node:assert/strict');
const test = require('node:test');
const { FRAME, load, atRest, settledState } = require('./support/travel-app');
const M = require('../src/renderer/travel-math.js');

// The frames that end one frame short of the wait, and the few more that pass it.
const UNDER_WAIT = Math.floor(M.WAIT * 1000 / FRAME) - 1;
const PAST_WAIT = 3;

const STEP = { system: (page) => page.app.goSystem('p'), planet: (page) => page.app.goPlanet('p', 'src') };
// Each route: the views it starts from, how it is asked for and the view it goes to.
const ROUTES = {
  'universe to system': { path: [], go: STEP.system, to: 'system' },
  'system to universe': { path: ['system'], go: (page) => page.app.goUniverse(), to: 'universe' },
  'system to planet': { path: ['system'], go: STEP.planet, to: 'planet' },
  'planet to system': { path: ['system', 'planet'], go: (page) => page.document.getElementById('back-btn').fire('click'), to: 'system' },
};
const PHASES = ['wait', 'depart', 'arrive'];
const back = (page) => page.document.getElementById('back-btn').fire('click');
// Each way to end a travel under way: in which phases, and the view it leaves shown, given the route,
// the phase and the page as it ends, when that is not the route's. `runs`: the travel goes on to its
// own end.
const ENDS = {
  over: { phases: ['arrive'], runs: true, end: () => {} },
  esc: { end: (page) => page.window.fire('keydown', { key: 'Escape' }) },
  // Settings, open over the view, takes the first Esc and leaves the travel going; the next ends it.
  'esc after Settings': {
    end: (page, label) => {
      const trip = page.state.travel.trip;
      page.state.projectSettings.open = true;
      page.window.fire('keydown', { key: 'Escape' });
      assert.equal(page.state.travel.trip === trip, true, label);
      page.state.projectSettings.open = false;
      page.window.fire('keydown', { key: 'Escape' });
    },
  },
  'context lost': { end: (page) => page.engine.onContextLostObservable.notifyObservers(page.engine) },
  'settings to never': { end: (page) => page.document.getElementById('camera-travel').children[2].fire('click') },
  // A hidden window draws no frame: the travel holds through a wait short of WAIT, and ends past it.
  'no frames for the wait': {
    end: (page, label) => {
      page.idle(M.WAIT * 1000 - FRAME);
      page.waitDue();
      assert.equal(Boolean(page.state.travel.trip), true, label);
      page.idle(2 * FRAME);
      page.waitDue();
    },
  },
  // The streak kept goes at once (app/render-quality.js), and the travel keeps its own.
  'a new graphics tier': {
    runs: true,
    end: (page, label) => {
      const kept = page.state.travel.streak && page.state.travel.streak.pass;
      page.state.renderQuality = { key: 'low' };
      page.app.dropTravelStreak();
      assert.deepEqual([Boolean(page.state.travel.streak), Boolean(kept) && page.engine.postProcesses.includes(kept)], [false, false], label);
    },
  },
  'a frame that throws': {
    phases: ['depart', 'arrive'],
    end: (page) => {
      const anchor = page.state.travel.trip.leg.anchor;
      const where = anchor.getAbsolutePosition;
      anchor.getAbsolutePosition = () => { throw new Error('gone'); };
      page.frame();
      anchor.getAbsolutePosition = where;
    },
  },
  'a second navigation': { end: (page) => page.app.goUniverse(), to: () => 'universe' },
  // Back from the route's view once it is built, else from the view shown: from a planet to its
  // system, from a system to the universe.
  back: { end: back, to: (route, phase, page) => (page.state.current.view === 'planet' ? 'system' : 'universe') },
  // Focus takes the view to ship s's system; a planet asked for before it still opens once its data comes.
  'agent focus': { end: (page) => page.app.enterAgentFocus('s'), to: (route, phase) => (phase === 'wait' && route.to === 'planet' ? 'planet' : 'system') },
  'the scene left disposed': { phases: ['depart'], end: (page) => page.shown().dispose() },
  // The route's view built again, as a cut.
  'a rebuilt route': {
    rebuilt: true,
    end: (page) => {
      page.state.routeRequestGeneration++;
      page.state.streamEpoch = 2;
      page.app.rebuildRoute({ ...page.state.travel.trip.route });
    },
  },
};

// The page at rest at the start of `route`, with Settings' Camera travel row.
async function start(route) {
  const page = await load({ settings: true });
  for (const step of route.path) {
    STEP[step](page);
    await page.turns();
    await atRest(page);
  }
  return page;
}

// Where it stands at rest, against where it should: on `view`, a planet waiting for its detail map
// unless a travel's camera drew it (`drawn`), tilted and lit from above as it rests.
function assertAtRest(page, view, drawn, label) {
  const now = settledState(page);
  assert.deepEqual([now.view, now.trip, now.scenes, now.pointer, now.effects, now.cameras.length, now.fade, now.card, now.pending, now.planet],
    [view, false, 1, true, 0, 1, 0, view === 'planet', view === 'planet' && !drawn ? 1 : 0, view === 'planet' ? REST : null], label);
}
const REST = [0.35, 0.352208]; // the planet view's tilt, and the height of its light

test('travel: each way a travel ends, on each route and in each phase, leaves the view shown at rest', async () => {
  for (const [name, route] of Object.entries(ROUTES)) {
    for (const [how, { phases = PHASES, end, to, rebuilt, runs }] of Object.entries(ENDS)) {
      for (const phase of phases) {
        const label = `${name}, ${how}, ${phase}`;
        const page = await start(route);
        route.go(page);
        if (phase !== 'wait') await page.turns();
        page.frame({ wait: 0, depart: 3, arrive: 50 }[phase]);
        const trip = page.state.travel.trip;
        assert.equal(Boolean(trip), true, label);
        const drawn = runs || (Boolean(trip.leg) && !rebuilt);
        const view = to ? to(route, phase, page) : route.to;
        end(page, label);
        if (!runs) assert.equal(page.state.travel.trip === trip, false, label); // a second navigation may start a travel of its own
        await page.turns();
        await atRest(page, label);
        assertAtRest(page, view, drawn, label);
      }
    }
  }
});

test('travel: a view slower than the wait, an anchor gone at booking, a booking that throws or a view that cannot be built ends the travel as a cut, on each route', async () => {
  const ways = {
    // The route's data comes after the wait: the view opens as a cut once it does.
    'the wait out': async (page, route) => {
      let release;
      const late = new Promise((resolve) => { release = resolve; });
      const answer = route.to === 'planet' ? 'answerPlanetWith' : 'answerWith';
      const slow = (id, name) => late.then(() => (route.to === 'planet' ? { name, project: { id, seed: 1 }, builds: 0, resources: [] }
        : { project: { id }, planets: [{ name: 'src' }] }));
      page[answer](slow);
      route.go(page);
      page.frame(UNDER_WAIT);
      page.waitDue();
      const held = Boolean(page.state.travel.trip);
      page.frame(PAST_WAIT);
      page.waitDue();
      const over = held && !page.state.travel.trip;
      release();
      return over;
    },
    // The object flown at is gone from the view shown by the time the new view is built: no travel is booked.
    'no anchor at booking': async (page, route) => {
      const book = page.app.travelBook;
      page.app.travelBook = (...args) => {
        page.state.activeView.travelAnchor = () => null;
        return book(...args);
      };
      route.go(page);
      await page.turns();
      return !page.state.travel.trip;
    },
    // The new view throws as it is built: a system or a planet falls back to the universe, and the
    // universe leaves the view shown.
    'a build that throws': async (page, route) => {
      page.failBuilding(route.to);
      route.go(page);
      await page.turns();
      return !page.state.travel.trip;
    },
    // The booking is undone and the route opens as a cut: the new view's rig cannot be made, or its
    // own camera cannot let go of the pointer once the travel's has its scene.
    'a booking that throws at the rig': (page, route) => failBooking(page, route, () => { throw new Error('rig'); }),
    'a booking that throws at the pointer': (page, route) => failBooking(page, route, (from) => {
      const detach = from.detachControl;
      from.detachControl = () => {
        from.detachControl = detach;
        throw new Error('pointer');
      };
    }),
  };
  for (const [name, route] of Object.entries(ROUTES)) {
    for (const [how, run] of Object.entries(ways)) {
      if (how === 'the wait out' && route.to === 'universe') continue; // the universe has no data to wait for
      const label = `${name}, ${how}`;
      const page = await start(route);
      const from = page.state.current.view;
      assert.equal(await run(page, route), true, label);
      await page.turns();
      await atRest(page, label);
      const fallback = how !== 'a build that throws' ? route.to : route.to === 'universe' ? from : 'universe';
      // A planet whose own camera let go of its scene to the travel's, if only for a moment, waits for
      // no detail map (scene/planet/view.js): as a cut, it shows the maps at hand as a travel would.
      assertAtRest(page, fallback, how === 'a booking that throws at the pointer', label);
    }
  }
});

test('travel: on each route the streak and the overlays\' fade are gone by the travel\'s last frame, and near full at the swap', async () => {
  for (const [name, route] of Object.entries(ROUTES)) {
    const page = await start(route);
    const real = page.rig();
    const streaks = [];
    page.rig((...args) => {
      const rig = real(...args);
      const streak = rig.streak;
      rig.streak = (level, ...rest) => { streaks.push(level); return streak(level, ...rest); };
      return rig;
    });
    route.go(page);
    await page.turns();
    let swap = null;
    while (page.state.travel.trip) {
      const phase = page.state.travel.trip.phase;
      page.frame();
      if (phase === 'depart' && page.state.travel.trip?.phase === 'arrive') swap = streaks.at(-1);
    }
    page.rig(real);
    const fades = page.views.at(-1).fades;
    const lastFade = fades.filter(([, own]) => !own).at(-1)[0];
    assert.deepEqual([page.views.at(-1).name, swap > 0.9, streaks.at(-1) <= 0.02, lastFade <= 0.02, fades.at(-1)],
      [route.to, true, true, true, [0, true]], `${name}: swap ${swap}, last ${streaks.at(-1)}, fade ${lastFade}`);
  }
});

test('travel: a swap held by a view not ready draws the streak at its speed\'s level until the swap, past the travel\'s planned end', async () => {
  const page = await start(ROUTES['universe to system']);
  const real = page.rig();
  const drawn = [];
  page.rig((...args) => {
    const rig = real(...args);
    const streak = rig.streak;
    rig.streak = (level, ...rest) => {
      const trip = page.state.travel.trip;
      if (trip.phase === 'depart') drawn.push([level, trip.pose.level, trip.t >= trip.timing.total]);
      return streak(level, ...rest);
    };
    return rig;
  });
  ROUTES['universe to system'].go(page);
  await page.turns();
  page.views.at(-1).ready = false;
  page.travelOut();
  page.rig(real);
  assert.deepEqual([drawn.some(([, , late]) => late), drawn.every(([level, kept]) => level === kept)], [true, true]);
});

// Goes `route`, with `fail` given the new view's own camera as its rig is asked for; true if the
// booking failed with that error logged and the travel is over.
async function failBooking(page, route, fail) {
  const real = page.rig();
  let rigs = 0;
  page.rig((scene, from, ...rest) => {
    if (++rigs === 2) fail(from);
    return real(scene, from, ...rest);
  });
  route.go(page);
  await page.turns();
  page.rig(real);
  return !page.state.travel.trip && /^camera travel failed: Error: (rig|pointer)$/.test(page.logged.at(-1));
}
