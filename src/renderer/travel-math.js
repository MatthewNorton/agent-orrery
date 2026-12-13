// @ts-check
// The choreography of a camera travel between views (app/travel.js), pure for the Node tests. The
// camera's distance to the sphere flown at is w = ln(distance / radius), and the sphere's size on screen is a
// function of w alone: a w that moves smoothly through the swap keeps that size and the camera's speed.
'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AUR_TRAVEL = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  // Seconds of a travel's clock, which starts once the next view is built and drawn once.
  const TIMING = Object.freeze({
    in: Object.freeze({ swap: 0.55, total: 1.3 }),
    out: Object.freeze({ swap: 0.4, total: 0.95 }),
    arrive: Object.freeze({ min: 0.35, max: 0.85 }),
    ready: 1, // how long past the swap a travel waits for the new scene to be ready to draw
    veil: Object.freeze({ ramp: 0.12, hold: 0.04 }),
  });
  // Wall-clock seconds a travel waits, still, for its next view; past that the route opens as a cut.
  const WAIT = 1.2;
  // Wall-clock seconds after its booking by which a travel starts once its view is drawn, ready or
  // not; the swap still waits for the view to be ready (TIMING.ready).
  const START_BY = 0.6;
  // The most one frame advances a travel's clock: a slower frame stretches the travel, not jumps it.
  const MAX_STEP = 0.1;
  // The streak: none below `calm` (w per second), full at `fast`; it follows within `lag` seconds, and
  // is gone over a travel's last `fade` seconds, slow as the camera already is (the arrival lasts at
  // least TIMING.arrive.min, so a frame of MAX_STEP after the swap still draws it whole).
  const STREAK = Object.freeze({ calm: 0.35, fast: 1.8, lag: 0.08, fade: 0.25 });
  // A glide starts at most STEEP times its mean speed. One whose end lies behind the camera's motion
  // (a new view framed farther out than it was flying in) runs on and turns, up to TURN times it.
  const STEEP = 6, TURN = -5;
  // Where the veil starts and is full, in radii of the object flown at: wide around a sun, whose corona
  // both views draw; close around a world, as its two views draw different things around it.
  const HALO = Object.freeze({ sun: Object.freeze([2, 5]), world: Object.freeze([1.15, 1.8]) });

  /** @typedef {{ x: number, y: number, z: number }} Point */

  const clamp01 = (u) => Math.min(1, Math.max(0, u));
  const smooth = (u) => { const v = clamp01(u); return v * v * (3 - 2 * v); };

  /**
   * From `a` to `b` in `d` seconds, starting at `m` times the mean rate and ending still: a cubic
   * Hermite up to m = 2, (1 − u)^m above.
   * @typedef {{ a: number, b: number, m: number, d: number }} Glide
   * @param {Glide} g @param {number} t
   */
  function glideAt(g, t) {
    const u = clamp01(t / g.d);
    if (g.m > 2) return g.b + (g.a - g.b) * Math.pow(1 - u, g.m);
    const u2 = u * u, u3 = u2 * u;
    return g.a + (g.b - g.a) * ((3 * u2 - 2 * u3) + g.m * (u3 - 2 * u2 + u));
  }
  /** Its rate per second. @param {Glide} g @param {number} t */
  function glideRate(g, t) {
    const u = clamp01(t / g.d);
    if (g.m > 2) return (g.b - g.a) * g.m * Math.pow(1 - u, g.m - 1) / g.d;
    return (g.b - g.a) * ((6 * u - 6 * u * u) + g.m * (3 * u * u - 4 * u + 1)) / g.d;
  }
  /** The glide from `a`, moving at `rate`, to `b` in `d` seconds. @returns {Glide} */
  function glide(a, rate, b, d) {
    const span = b - a;
    return { a, b, d, m: Math.abs(span) < 1e-6 ? 0 : Math.min(STEEP, Math.max(TURN, rate * d / span)) };
  }
  /** The glide from `a`, moving at `rate`, to `b`, as long as a parabolic stop takes, within the arrive's bounds. */
  function arrival(a, rate, b) {
    const { min, max } = TIMING.arrive;
    const span = b - a;
    return glide(a, rate, b, span * rate > 0 ? Math.min(max, Math.max(min, 2 * span / rate)) : (min + max) / 2);
  }

  /** How far a frame of `seconds` moves a travel's clock. */
  const advance = (seconds) => Math.min(MAX_STEP, Math.max(0, seconds));

  /** The streak `level` (0 to 1) moves to `dt` seconds on, at speed `rate` (w per second). */
  function streak(level, rate, dt) {
    const goal = smooth((Math.abs(rate) - STREAK.calm) / (STREAK.fast - STREAK.calm));
    return goal + (level - goal) * Math.exp(-dt / STREAK.lag);
  }
  /** The streak `level` as drawn with `left` seconds of the travel to go: none on its last frame. */
  const ending = (level, left) => level * smooth(left / STREAK.fade);

  /**
   * How dark the frame around the object is, for a swap planned at `swap` and made at `swapped`
   * (null before): fully across the swap, so the two scenes never show side by side.
   * @param {number} t @param {number} swap @param {number | null} swapped
   */
  function veil(t, swap, swapped) {
    const { ramp, hold } = TIMING.veil;
    return swapped === null ? smooth(1 - (swap - hold - t) / ramp) : 1 - smooth((t - swapped - hold) / ramp);
  }

  /** The apparent size of a sphere at `w`: the tangent of its angular radius, in natural log. */
  const sizeAt = (w) => -0.5 * Math.log(Math.max(Math.exp(2 * w) - 1, 1e-12));
  /** w for a sphere of radius `radius` at `distance`. */
  const wOf = (radius, distance) => Math.log(distance / radius);

  /** `to` moved by whole turns to within half a turn of `from`, so an angle eases the short way. */
  const nearestAngle = (from, to) => to - 2 * Math.PI * Math.round((to - from) / (2 * Math.PI));
  /** The heading, as an ArcRotateCamera's alpha, from `at` toward `to`. @param {Point} at @param {Point} to */
  const sunward = (at, to) => Math.atan2(to.z - at.z, to.x - at.x);
  /**
   * The direction from an ArcRotateCamera's target to the camera at `alpha` and `beta`, a unit vector written into `out`.
   * @template {Point} T @param {number} alpha @param {number} beta @param {T} out @returns {T}
   */
  function heading(alpha, beta, out) {
    out.x = Math.cos(alpha) * Math.sin(beta);
    out.y = Math.cos(beta);
    out.z = Math.sin(alpha) * Math.sin(beta);
    return out;
  }
  /**
   * `v` turned about the vertical so its heading grows by `angle`, written into `out` (which may be `v`).
   * @template {Point} T @param {Point} v @param {number} angle @param {T} out @returns {T}
   */
  function turn(v, angle, out) {
    const c = Math.cos(angle), s = Math.sin(angle), x = v.x, z = v.z;
    out.x = x * c - z * s;
    out.y = v.y;
    out.z = x * s + z * c;
    return out;
  }

  return { TIMING, WAIT, START_BY, MAX_STEP, STREAK, HALO, smooth, glide, glideAt, glideRate, arrival, advance, streak, ending, veil, sizeAt, wOf, nearestAngle, sunward, heading, turn };
});
