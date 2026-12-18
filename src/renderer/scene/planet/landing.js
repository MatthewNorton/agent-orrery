// @ts-check
// The two scales meet over the point inside the clicked brackets. The outward
// journey uses the same path in reverse and returns to the saved orbit.
'use strict';

(function () {
  window.AUR.sceneParts.planet.landing = function landing(from, to, point) {
    const M = window.AUR_TRAVEL, V = BABYLON.Vector3;
    const inward = Boolean(to.closeUp);
    const timing = inward ? { swap: 1.08, total: 2.36 } : { swap: 1.02, total: 1.89 };
    const orbit = inward ? from : to;
    const camera = orbit.camera;
    const start = M.heading(camera.alpha, camera.beta, new V());
    const normal = point ? point.clone().normalize() : start;
    const seat = normal.scale(orbit.radius);
    const target = new V(), eye = new V();

    // Interpolate the eye on a sphere, then ease the altitude separately. A straight
    // chord to an off-centre marker can pass through the globe near the horizon.
    function approachPlanet(leg, u) {
      const pan = M.smooth(u / .92);
      const altitude = camera.radius - leg.radius;
      const distance = leg.radius + altitude * Math.pow(.065 * leg.radius / altitude, u * u);
      V.SlerpToRef(start, normal, pan, eye);
      eye.scaleInPlace(distance);
      V.LerpToRef(camera.target, seat, pan, target);
      eye.subtractInPlace(target);
      const radius = eye.length();
      leg.rig.place(Math.atan2(eye.z, eye.x), Math.acos(Math.min(1, Math.max(-1, eye.y / radius))), radius, target);
    }

    function approachSite(leg, u) {
      const { camera, rig } = leg;
      const aspect = leg.scene.getEngine().getAspectRatio(camera);
      const altitude = Math.max(camera.radius, Math.min(315, 710 / aspect));
      const arc = M.smooth(u);
      V.LerpToRef(camera.target, leg.anchor.position, arc, target);
      rig.place(camera.alpha - .17 * arc, camera.beta + (.16 - camera.beta) * arc,
        camera.radius * Math.pow(altitude / camera.radius, u * u), target);
    }

    return {
      timing,
      draw(leg, t, swapped, end) {
        const departing = swapped === null;
        const elapsed = departing ? 0 : t - swapped;
        const u = departing ? Math.min(1, t / timing.swap) : Math.max(0, 1 - elapsed / (end - swapped));
        if (leg.closeUp) approachSite(leg, u);
        else approachPlanet(leg, u);
        const streak = M.smooth(u / .86);
        leg.rig.streak(streak, inward, target, -3.1, 0);
        leg.view.setTravelFade(M.smooth(u / .45));
        if (!departing) {
          const across = Math.min(1, elapsed / (inward ? .34 : .26));
          leg.rig.blend(1 - M.smooth(across), inward ? Math.exp(-.72 * across) : 1 + .19 * across);
        }
      },
    };
  };
})();
