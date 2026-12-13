'use strict';

// src/renderer/travel-math.js: the choreography of a travel between views. A travel moves one
// value, w = ln(distance / radius) of the object it flies at, through both scenes: across the swap
// that object keeps its size on screen, and the camera its speed.

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/renderer/travel-math.js');

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not within ${tolerance} of ${expected}`);
// The size on screen of a sphere of radius `radius` at `distance`, as the tangent of its angular radius.
const screenSize = (radius, distance) => radius / Math.sqrt(distance * distance - radius * radius);

// One-level travels in the scale of the views. The universe draws a system's sun 0.6 to 2.25 across,
// its camera 60 to 330 from what it looks at; the system view draws its own 2.5 to 4.5 across, its
// camera 39 to 136 away. Back is the same the other way round.
const TRAVELS = [];
for (const [universeRadius, universeDistance, systemRadius, systemDistance] of [
  [1.65, 175, 4.5, 94.5], [0.6, 330, 2.5, 39.3], [2.25, 330, 4.5, 135.9], [1.2, 120, 3.5, 66.9], [2.25, 60, 2.5, 135.9], [0.6, 330, 4.5, 39.3],
]) {
  TRAVELS.push({ timing: M.TIMING.in, from: [universeRadius, universeDistance], to: [systemRadius, systemDistance] });
  TRAVELS.push({ timing: M.TIMING.out, from: [systemRadius, systemDistance], to: [universeRadius, universeDistance] });
}

test('w and distance convert both ways, and the size on screen is a function of w alone', () => {
  for (const radius of [0.6, 1.65, 4.5, 12]) {
    for (const distance of [radius * 1.01, radius * 3, 50, 400]) {
      const w = M.wOf(radius, distance);
      near(radius * Math.exp(w), distance, distance * 1e-12, `r ${radius} d ${distance}`);
      near(Math.exp(M.sizeAt(w)), screenSize(radius, distance), screenSize(radius, distance) * 1e-9, `r ${radius} d ${distance}: size`);
    }
  }
});

test('a travel starts still at the view\'s framing and ends still at the new view\'s, inside 1.4 s; back is quicker', () => {
  for (const trip of TRAVELS) {
    const label = `${JSON.stringify(trip.from)} to ${JSON.stringify(trip.to)}`;
    const w0 = M.wOf(trip.from[0], trip.from[1]), w1 = M.wOf(trip.to[0], trip.to[1]);
    const course = M.glide(w0, 0, w1, trip.timing.total);
    near(M.glideAt(course, 0), w0, 1e-12, `${label}: the start`);
    near(M.glideRate(course, 0), 0, 1e-12, `${label}: still at the start`);
    near(M.glideAt(course, trip.timing.total), w1, 1e-9, `${label}: the end`);
    near(M.glideRate(course, trip.timing.total), 0, 1e-9, `${label}: still at the end`);
    // Moving at the swap, so the hand-off is mid-flight.
    assert.ok(Math.abs(M.glideRate(course, trip.timing.swap)) > M.STREAK.calm, `${label}: moving at the swap`);
  }
  assert.ok(M.TIMING.in.total <= 1.4 && M.TIMING.out.total < M.TIMING.in.total && M.TIMING.out.swap < M.TIMING.in.swap,
    'one level takes at most 1.4 s, and back is quicker');
});

test('a glide starts at its rate, ends still at its end, and never passes it', () => {
  for (const m of [0, 0.5, 1, 2, 3, 6]) {
    const g = { a: 4, b: 2.5, m, d: 0.6 };
    near(M.glideRate(g, 0), m * (g.b - g.a) / g.d, 1e-9, `m ${m}: start rate`);
    near(M.glideAt(g, g.d), g.b, 1e-12, `m ${m}: end`);
    near(M.glideRate(g, g.d), 0, 1e-9, `m ${m}: end rate`);
    let last = g.a;
    for (let t = 0; t <= g.d + 1e-9; t += g.d / 200) {
      const value = M.glideAt(g, t);
      assert.ok(value <= last + 1e-12 && value >= g.b - 1e-12, `m ${m}: at ${t}, ${value} after ${last}`);
      // The rate is the slope of the value.
      if (t > 0.001 && t < g.d - 0.001) near(M.glideRate(g, t), (M.glideAt(g, t + 1e-6) - M.glideAt(g, t - 1e-6)) / 2e-6, 1e-4, `m ${m} slope`);
      last = value;
    }
  }
  near(M.glideRate({ a: 0, b: 1, m: 2.5, d: 1 }, 0), 2.5, 1e-12, 'a steep start');
  // A start that runs the wrong way turns back within a fraction of the span, then glides on to the end.
  for (const [m, most] of [[-1, 0.06], [-2, 0.16], [-5, 0.6]]) {
    const g = { a: 4, b: 2.5, m, d: 0.6 };
    let farthest = 4;
    for (let t = 0; t <= 0.6; t += 0.003) farthest = Math.max(farthest, M.glideAt(g, t));
    assert.ok(farthest - 4 < most * 1.5, `m ${m}: ${farthest}`);
    near(M.glideAt(g, 0.6), 2.5, 1e-12, `m ${m}: the end`);
  }
});

test('a glide keeps its start speed within its limits, and those limits bound the rest', () => {
  assert.equal(M.glide(0, -1, -1, 0.6).m, 0.6, 'a gentle start');
  assert.equal(M.glide(0, -20, -0.05, 0.4).m, 6, 'too steep: limited');
  near(M.glide(0, -4, 0.5, 0.6).m, -4.8, 1e-12, 'a camera that must turn back');
  assert.equal(M.glide(0, -8, 0.5, 0.6).m, -5, 'faster than that: limited');
  assert.equal(M.glide(1, 3, 1, 0.6).m, 0, 'nowhere to go');
  // A late arrive (after a wait) takes as long as a parabolic stop, within its bounds.
  const late = M.arrival(3, -1, 2.5);
  assert.equal(late.d, M.TIMING.arrive.max, 'a stop in 1 s, within the longest arrive');
  assert.equal(M.arrival(3, -4, 2.5).d, M.TIMING.arrive.min, 'a stop in 0.25 s, within the shortest');
  near(M.glideRate(late, 0), -1, 1e-9, 'it keeps the speed of the wait');
});

test('a slow frame moves a travel\'s clock at most MAX_STEP, so it stretches the travel instead of jumping it', () => {
  assert.equal(M.advance(0.5), M.MAX_STEP, 'a 500 ms frame');
  assert.equal(M.advance(1 / 60), 1 / 60, 'a frame at 60 a second');
  assert.equal(M.advance(-1), 0, 'a clock that went back');
  assert.ok(M.MAX_STEP <= 0.1 && M.WAIT >= 1 && M.WAIT <= 1.5, 'the wait for a view is about 1.2 s');
  assert.ok(M.START_BY > 0 && M.START_BY < M.WAIT, 'a drawn view starts the travel before the wait for a view runs out');
});

test('the streak shows only while the camera moves fast, and follows it without a jump', () => {
  assert.equal(M.streak(0, M.STREAK.calm * 0.9, 1), 0, 'none when slow');
  near(M.streak(0, M.STREAK.fast * 2, 10), 1, 1e-12, 'full when fast');
  near(M.streak(0.5, 0, 0), 0.5, 1e-12, 'no time, no change');
  const step = M.streak(0, -M.STREAK.fast, 1 / 60);
  assert.ok(step > 0 && step < 0.25, `a frame moves it part of the way: ${step}`);
});

test('the streak drawn is whole until a travel\'s last fade seconds, none at its end, and whole a frame of MAX_STEP after the shortest arrival starts', () => {
  const { fade } = M.STREAK;
  assert.deepEqual([M.ending(0.8, fade + 0.5), M.ending(0.8, fade), M.ending(0.8, 0), M.ending(0.8, -0.1)], [0.8, 0.8, 0, 0]);
  near(M.ending(0.8, fade / 2), 0.4, 1e-12, 'half way');
  assert.equal(M.ending(0.8, M.TIMING.arrive.min - M.MAX_STEP), 0.8);
});

test('the scene around the object goes dark across the swap, without a jump, and only there', () => {
  const { swap } = M.TIMING.in, { ramp, hold } = M.TIMING.veil;
  assert.equal(M.veil(swap - hold - ramp - 0.01, swap, null), 0, 'none well before the swap');
  assert.equal(M.veil(swap - hold, swap, null), 1, 'all of it a little before the swap');
  assert.equal(M.veil(swap + 0.7, swap, null), 1, 'and while the new view is not ready');
  // The last two frames of the old scene and the first two of the new at 60 frames a second, at any swap time.
  for (const at of [swap, swap + 0.3]) {
    for (let k = 0; k < 2; k++) assert.deepEqual([M.veil(at - k / 60, swap, null), M.veil(at + (k + 1) / 60, swap, at)], [1, 1], `${at} ${k}`);
  }
  assert.ok(M.veil(swap + hold + ramp / 2, swap, swap) > 0 && M.veil(swap + hold + ramp, swap, swap) === 0, 'gone soon after');
});

test('an angle eases the short way round', () => {
  near(M.nearestAngle(-Math.PI / 2, 3 * Math.PI / 2 + 0.1), -Math.PI / 2 + 0.1, 1e-12, 'a turn ahead');
  near(M.nearestAngle(3, -3), 2 * Math.PI - 3, 1e-12, 'across ±π');
  assert.equal(M.smooth(-1), 0);
  assert.equal(M.smooth(2), 1);
});

test('a heading is an ArcRotateCamera\'s: from a point to another, and the unit way from its target to a camera at alpha and beta', () => {
  near(M.sunward({ x: 2, y: 9, z: 1 }, { x: 2, y: -4, z: 5 }), Math.PI / 2, 1e-12, 'toward +z, whatever the height');
  near(M.sunward({ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }), Math.PI, 1e-12, 'toward -x');
  const out = { x: 0, y: 0, z: 0 };
  assert.equal(M.heading(0.7, 1.1, out), out, 'written into out');
  near(Math.hypot(out.x, out.y, out.z), 1, 1e-12, 'a unit vector');
  near(M.sunward({ x: 0, y: 0, z: 0 }, out), 0.7, 1e-12, 'at alpha');
  near(Math.acos(out.y), 1.1, 1e-12, 'beta from the vertical');
});

test('a direction turned about the vertical keeps its height and length, and gains the angle in heading', () => {
  const v = { x: 0.6, y: 0.48, z: -0.64 };
  const out = M.turn(v, 1.2, { x: 0, y: 0, z: 0 });
  near(M.sunward({ x: 0, y: 0, z: 0 }, out), M.nearestAngle(0, Math.atan2(v.z, v.x) + 1.2), 1e-12, 'its heading');
  assert.deepEqual([out.y, Math.round(Math.hypot(out.x, out.y, out.z) * 1e12) / 1e12], [0.48, 1]);
  assert.equal(M.turn(v, 0.3, v), v, 'in place');
});
