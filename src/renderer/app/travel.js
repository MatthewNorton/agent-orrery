// @ts-check
// Camera travel between the views (kit/SPEC.md, view contract). The route's next view is built, drawn
// and made ready while the picture stays still; then the camera flies, and the new scene goes on at the swap.
// The setting, Esc and the test runs' hold are in app/travel-controls.js.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/travel.js');
  const S = A.state, C = A.const;
  const M = window.AUR_TRAVEL;
  /**
   * @typedef {{ mesh: BABYLON.AbstractMesh, light?: BABYLON.Vector3, closeUp?: boolean }} Anchor a travelAnchor answer
   * @typedef {object} TravelView what a travel asks of a view (kit/SPEC.md §2; app/boot.js fills in what a view leaves out)
   * @property {BABYLON.Scene} scene @property {(route: object) => Anchor | null} travelAnchor
   * @property {(level: number) => void} setTravelFade @property {(light: BABYLON.Vector3 | null, level: number) => void} setTravelPose
   * @typedef {object} TravelRig what AUR.travelRig adds to a scene (scene/travel.js)
   * @property {BABYLON.TargetCamera} camera @property {() => boolean} prepare
   * @property {(alpha: number, beta: number, radius: number, target: BABYLON.Vector3) => void} place
   * @property {(strength: number, inward: boolean, point: BABYLON.Vector3, z: number, veil: number) => void} streak
   * @property {BABYLON.PostProcess} pass @property {(amount: number, zoom: number) => void} blend
   * @property {() => void} dispose
   * @typedef {object} Leg a view under the travel's camera, from booking to the end
   * @property {TravelView} view @property {BABYLON.Scene} scene @property {BABYLON.ArcRotateCamera} camera its own, kept at its pose
   * @property {BABYLON.AbstractMesh} anchor @property {BABYLON.Vector3 | null} light @property {boolean} closeUp
   * @property {number} radius @property {boolean} input whether its camera had the pointer
   * @property {BABYLON.Observer<BABYLON.Scene>} gone @property {TravelRig} rig AUR.travelRig's
   * @property {boolean} [ready] @property {boolean} [drawn] @property {BABYLON.AbstractMesh[]} [pending]
   * @property {Set<BABYLON.AbstractMesh>} [seen] the booked view's readiness (prime)
   * @typedef {object} Trip S.travel.trip; the fields after `retire` are set when its clock starts (begin)
   * @property {{ landing?: boolean, aim?: BABYLON.Vector3 }} route @property {object} origin the route it left @property {'wait' | 'depart' | 'arrive'} phase
   * @property {Leg | null} leg the view drawn @property {Leg | null} next the view booked, until the swap
   * @property {BABYLON.Observer<BABYLON.Scene>} observer @property {number} booked @property {number} [deadline] @property {() => void} [retire]
   * @property {number} [t] @property {boolean} [fresh] @property {number} [start] @property {number} [swapped]
   * @property {BABYLON.Vector3} [from] @property {number} [alpha0] @property {number} [beta0]
   * @property {{ swap: number, total: number }} [timing] @property {ReturnType<typeof AUR_TRAVEL.glide>} [course]
   * @property {boolean} [lit] @property {Leg | null} [posed] the close-up a lit travel poses (setTravelPose), if either is one
   * @property {ReturnType<typeof AUR.sceneParts.planet.landing>} [landing]
   * @property {number} [turn] @property {BABYLON.Vector3} [match]
   * @property {{ alpha: number, beta: number } | null} [goal]
   * @property {{ w: number, rate: number, level: number, alpha: number, beta: number, target: BABYLON.Vector3 }} [pose]
   */

  // The bounding sphere's world radius grows as a mesh turns, so the scale is read from the world matrix.
  /** @param {BABYLON.AbstractMesh} mesh a sphere */
  function radiusOf(mesh) {
    mesh.computeWorldMatrix(true);
    const [half, scale] = [mesh.getBoundingInfo().boundingBox.extendSize, mesh.absoluteScaling];
    return Math.max(half.x, half.y, half.z) * Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
  }

  function go(route, open) {
    A.endTravel(true);
    let trip = null;
    try {
      if (A.travelOn()) trip = depart(route);
    } catch (error) {
      AUR.log('camera travel failed:', AUR.errorText(error)); // the route opens as a cut
    }
    return open(trip);
  }
  A.goUniverse = () => go({ view: 'universe', projectId: null, planetName: null }, (trip) => A.showUniverse(trip));
  /** @param {string} projectId */
  A.goSystem = (projectId) => go({ view: 'system', projectId, planetName: null }, (trip) => A.openSystem(projectId, trip));
  /** @param {string} projectId @param {string} name @param {object} [system] */
  A.goPlanet = (projectId, name, system) =>
    go({ view: 'planet', projectId, planetName: name }, (trip) => A.openPlanet(projectId, name, system, trip));

  // Only a live marker can request a landing. Keep the folder and its camera for the return.
  A.landOnBuild = function landOnBuild(planet, shipId, orbit) {
    if (S.travel.trip || S.activeView?.leaveSurface ||
        A.viewOverlayOpen() || !A.folderBuild(planet.project.id, planet.key, shipId)) return;
    changeAltitude(planet, shipId, orbit);
  };
  A.returnToOrbit = (planet, orbit) => changeAltitude(planet, null, orbit);

  function changeAltitude(planet, shipId, orbit) {
    // Security: never let a stale marker or Back cancel a snapshot replacement.
    if (S.playback.mode !== 'live' || S.replayTransitionPending || A.rebuildOnItsWay() ||
        A.activePlanetData() !== planet) return;
    return go({ ...S.current, landing: true, aim: orbit.point }, trip => {
      A.beginRoute(trip);
      A.setView('planet', { planet, surface: shipId != null, shipId, orbit, name: planet.name,
        projectId: planet.project.id, store: S.store }, trip);
    });
  }

  // At the object the view shown draws for `route`, which the route's view draws for the route left;
  // null when there is none. It waits, still, for A.setView to book the route's view (A.travelBook), WAIT seconds at most;
  // once its clock runs, it ends when none of its frames has run for WAIT seconds (tick re-arms `lapse`).
  function depart(route) {
    if (!S.activeView || !(S.activeScene.activeCamera instanceof BABYLON.ArcRotateCamera) || !S.activeView.travelAnchor(route)) return null;
    /** @type {Trip} */
    const trip = { route, origin: route.landing ? { ...S.current, landing: true } : { ...S.current }, phase: 'wait', leg: null, next: null, observer: null, booked: 0 };
    S.travel.trip = trip;
    trip.deadline = setTimeout(lapse, (route.landing ? 8 : M.WAIT) * 1000, trip);
    return trip;
  }
  const lapse = (trip) => { if (S.travel.trip === trip) A.endTravel(); };

  // The view's camera keeps its pose and loses the pointer while the travel's draws the scene. The
  // leg goes on `made` as its rig is made, so a throw after leaves it to rest.
  /** @param {TravelView} view @param {BABYLON.ArcRotateCamera} camera @param {Anchor} answer @param {Leg[]} made */
  function enter(view, camera, answer, made, crossing = null) {
    const scene = view.scene;
    const anchor = answer.mesh;
    /** @type {Leg} */
    const leg = { view, scene, camera, anchor, light: answer.light || null, closeUp: Boolean(answer.closeUp), radius: radiusOf(anchor),
      input: Boolean(camera.inputs && camera.inputs.attachedToElement), gone: null,
      rig: AUR.travelRig(scene, camera, S.renderQuality.key, M.HALO[answer.light ? 'world' : 'sun'], crossing) };
    made.push(leg);
    leg.rig.place(camera.alpha, camera.beta, camera.radius, camera.target);
    leg.gone = scene.onDisposeObservable.addOnce(() => {
      const trip = S.travel.trip;
      if (trip && ((trip.leg && trip.leg.scene === scene) || (trip.next && trip.next.scene === scene))) A.endTravel();
    });
    AUR.stillCamera(camera);
    scene.activeCamera = leg.rig.camera;
    camera.detachControl();
  }

  // First in the scene's frame, so the view reads this frame's camera. The render loop drops a frame
  // that throws, so an error here ends the travel rather than leave the view without its pointer.
  /** @param {Trip} trip @param {BABYLON.Scene} scene */
  function watch(trip, scene) {
    trip.observer = scene.onBeforeRenderObservable.add(() => {
      try { tick(trip); } catch (error) { AUR.log('camera travel stopped:', AUR.errorText(error)); A.endTravel(); }
    }, undefined, true);
  }

  /**
   * From A.setView: `next`, built for `trip`'s route, takes over at the swap, and `retire` disposes
   * the view shown once the travel is over. False if the travel is over or either view has nothing to fly at.
   * @param {Trip} trip @param {TravelView} next @param {() => void} retire
   */
  A.travelBook = function travelBook(trip, next, retire) {
    if (S.travel.trip !== trip || trip.phase !== 'wait' || trip.leg) return false;
    /** @type {TravelView} */
    const view = S.activeView;
    const [anchor, nextAnchor] = [view.travelAnchor(trip.route), next.travelAnchor(trip.origin)];
    const [camera, nextCamera] = [view.scene.activeCamera, next.scene.activeCamera];
    if (!anchor || !nextAnchor || !(camera instanceof BABYLON.ArcRotateCamera) || !(nextCamera instanceof BABYLON.ArcRotateCamera)) return false;
    /** @type {Leg[]} */
    const made = [];
    let primed;
    try {
      keepStreak();
      enter(view, camera, anchor, made);
      enter(next, nextCamera, nextAnchor, made, trip.route.landing ? made[0].rig.pass : null);
      primed = prime({ ...made[1] });
      next.setTravelFade(1); // its overlays wait for the swap
      view.scene.detachControl();
      next.scene.detachControl();
      watch(trip, view.scene);
    } catch (error) {
      // Both views as they were, so A.setView opens the new one as a cut and disposes the old once.
      for (const leg of made) undo(() => rest(leg));
      undo(() => next.scene.attachControl());
      throw error;
    }
    Object.assign(trip, { booked: performance.now(), leg: made[0], next: primed, retire });
    return true;
  };

  // The streak kept for the graphics tier, its shader compiled from the first travel on.
  function keepStreak() {
    const tier = S.renderQuality.key;
    if (S.travel.streak && S.travel.streak.tier === tier) return;
    if (S.travel.streak) S.travel.streak.pass.dispose();
    S.travel.streak = { tier, pass: AUR.keepTravelStreak(S.engine, tier) };
  }
  /** Disposes the streak kept, which no travel uses once the graphics tier changes or travel is turned off. */
  A.dropTravelStreak = function dropTravelStreak() {
    const kept = S.travel.streak;
    S.travel.streak = null;
    if (kept) kept.pass.dispose();
  };

  // One step of putting a view back or ending a travel; a throw in it is logged, and the next step still runs.
  function undo(step) {
    try { step(); } catch (error) { AUR.log('camera travel undo failed:', AUR.errorText(error)); }
  }

  // The booked view is drawn under the one shown (A.drawFrame) until it is drawn once and ready.
  /** @param {Leg} booked */
  function prime(booked) {
    Object.assign(booked, { ready: false, drawn: false, pending: null });
    booked.scene.onAfterRenderObservable.addOnce(() => { booked.drawn = true; });
    return booked;
  }

  /** @param {BABYLON.AbstractMesh} mesh */
  const shown = (mesh) => mesh.isVisible && mesh.isEnabled() && Boolean(mesh.subMeshes);

  // Its textures loaded (the sky among them), its streak compiled and every mesh shown compiled;
  // asking a mesh still pending compiles it.
  /** @param {Leg} leg */
  function ready(leg) {
    if (!leg.pending) {
      leg.pending = leg.scene.meshes.filter(shown);
      leg.seen = new Set(leg.scene.meshes);
    }
    let kept = 0;
    for (const mesh of leg.pending) if (!mesh.isDisposed() && !mesh.isReady(true)) leg.pending[kept++] = mesh;
    leg.pending.length = kept;
    return leg.rig.prepare() && kept === 0 && leg.scene.getWaitingItemsCount() === 0;
  }

  // The clock starts at the view's own framing, toward the new view's: in, if the new view is the
  // object's close-up. A world lit in both views is seen at the same heading from its light in each:
  // the camera's heading in the new scene is `turn` more than in the old.
  /** @param {Trip} trip */
  function begin(trip) {
    const { leg, next } = trip;
    const camera = leg.camera;
    const w = M.wOf(leg.radius, camera.radius);
    if (trip.route.landing) trip.landing = AUR.sceneParts.planet.landing(leg, next, trip.route.aim);
    const timing = trip.landing?.timing || (next.closeUp ? M.TIMING.in : M.TIMING.out);
    const lit = Boolean(leg.light && next.light);
    const turn = lit ? sunward(next) - sunward(leg) : 0;
    const posed = !lit ? null : next.closeUp ? next : leg.closeUp ? leg : null;
    Object.assign(trip, {
      phase: 'depart', t: 0, fresh: true, start: 0, swapped: 0, from: camera.target.clone(), alpha0: camera.alpha, beta0: camera.beta,
      timing, course: M.glide(w, 0, M.wOf(next.radius, next.camera.radius), timing.total), lit, posed, turn, match: new BABYLON.Vector3(),
      goal: posed === next ? { alpha: next.camera.alpha - turn, beta: next.camera.beta } : null,
      pose: { w, rate: 0, level: 0, alpha: camera.alpha, beta: camera.beta, target: camera.target.clone() },
    });
  }
  /** @param {Leg} leg */
  const sunward = (leg) => M.sunward(leg.anchor.getAbsolutePosition(), leg.light);

  /**
   * The light of `far`'s world as the close-up's scene sees it, `turn` added to its heading, written
   * into `out`: the pose a close-up takes at the swap (setTravelPose), so its world is lit from the same direction.
   * @param {BABYLON.Vector3} out @param {Leg} far @param {number} turn
   */
  function matched(out, far, turn) {
    out.copyFrom(far.light).subtractInPlace(far.anchor.getAbsolutePosition()).normalize();
    return M.turn(out, turn, out);
  }

  // This frame is the old scene's last.
  /** @param {Trip} trip */
  function swap(trip) {
    const { leg, next, pose, t, turn } = trip;
    leg.scene.onBeforeRenderObservable.remove(trip.observer);
    leg.scene.onDisposeObservable.remove(leg.gone);
    if (trip.start + trip.course.d - t < M.TIMING.arrive.min) {
      trip.course = M.arrival(pose.w, pose.rate, M.wOf(next.radius, next.camera.radius));
      trip.start = t;
    }
    if (trip.lit) {
      if (trip.posed === next) next.view.setTravelPose(matched(trip.match, leg, turn), 1);
      // The new globe shows the camera the face the old one showed: both are untilted at the swap,
      // and the camera's heading about them grows by `turn`.
      next.anchor.rotation.y = leg.anchor.rotation.y - turn;
    }
    Object.assign(trip, { leg: next, next: null, phase: 'arrive', swapped: t, alpha0: pose.alpha + turn, beta0: pose.beta });
    next.scene.attachControl();
    watch(trip, next.scene);
  }

  // The pose `s` of the way from the heading and pitch the leg started at to `alpha` and `beta`, the short way round.
  /** @param {Trip} trip @param {number} alpha @param {number} beta @param {number} s */
  function swing(trip, alpha, beta, s) {
    trip.pose.alpha = trip.alpha0 + (M.nearestAngle(trip.alpha0, alpha) - trip.alpha0) * s;
    trip.pose.beta = trip.beta0 + (beta - trip.beta0) * s;
  }

  /** @param {Trip} trip */
  function tick(trip) {
    const { leg, next } = trip;
    // A guard: the routes and agent focus end a travel before they take a scene's camera.
    if (leg.scene.activeCamera !== leg.rig.camera || (next && next.scene.activeCamera !== next.rig.camera)) return A.endTravel();
    leg.rig.prepare();
    if (next) {
      // A mesh added since the first check (a ship built) is drawn under and checked too, before the
      // clock starts or, once it runs, before the swap. The meshes checked before are not asked again,
      // and each frame looks at every mesh: one can come in the frame another goes.
      const meshes = next.scene.meshes;
      if (next.pending) {
        for (let i = 0; i < meshes.length; i++) {
          if (next.seen.has(meshes[i])) continue;
          next.seen.add(meshes[i]);
          if (shown(meshes[i])) {
            next.pending.push(meshes[i]);
            next.ready = false;
          }
        }
      }
      if (!next.ready) next.ready = ready(next) && next.drawn;
    }
    if (trip.phase === 'wait') {
      // Still until the new view is ready to draw, or drawn and booked START_BY seconds ago.
      if (!next.ready && !(next.drawn && performance.now() - trip.booked >= M.START_BY * 1000)) return;
      begin(trip);
    }
    clearTimeout(trip.deadline);
    trip.deadline = setTimeout(lapse, M.WAIT * 1000, trip);
    const dt = trip.fresh ? 0 : M.advance(leg.scene.getEngine().getDeltaTime() / 1000);
    trip.fresh = false;
    const t = (trip.t += dt);
    const end = trip.start + trip.course.d;
    if (trip.landing) trip.landing.draw(leg, t, next ? null : trip.swapped, end);
    else fly(trip, dt);
    if (!next) {
      if (t >= end) A.endTravel();
    } else if (t >= trip.timing.swap && (next.ready || t - trip.timing.swap >= M.TIMING.ready)) swap(trip);
  }

  /** @param {Trip} trip @param {number} dt */
  function fly(trip, dt) {
    const { leg, next, pose, t } = trip;
    const point = leg.anchor.getAbsolutePosition();
    const camera = leg.camera;
    const before = trip.phase === 'depart'; // before the swap
    if (!before) trip.course.b = M.wOf(leg.radius, camera.radius); // a resize moves the framing
    pose.w = M.glideAt(trip.course, t - trip.start);
    pose.rate = M.glideRate(trip.course, t - trip.start);
    pose.level = M.streak(pose.level, pose.rate, dt);
    // What is drawn: after the swap the streak, and the overlays' fade with it, are gone by the last frame.
    const level = before ? pose.level : M.ending(pose.level, trip.start + trip.course.d - t);
    if (before) {
      const s = M.smooth(t / trip.timing.swap);
      BABYLON.Vector3.LerpToRef(trip.from, point, s, pose.target);
      if (trip.goal) swing(trip, trip.goal.alpha, trip.goal.beta, s);
      if (trip.posed === leg) leg.view.setTravelPose(matched(trip.match, next, -trip.turn), s);
    } else {
      const s = M.smooth((t - trip.swapped) / Math.max(1e-3, trip.start + trip.course.d - trip.swapped));
      BABYLON.Vector3.LerpToRef(point, camera.target, s, pose.target);
      swing(trip, camera.alpha, camera.beta, s);
      if (trip.posed === leg) leg.view.setTravelPose(trip.match, 1 - s);
    }
    leg.rig.place(pose.alpha, pose.beta, leg.radius * Math.exp(pose.w), pose.target);
    leg.rig.streak(level, pose.rate < 0, point, M.sizeAt(M.wOf(leg.radius, BABYLON.Vector3.Distance(leg.rig.camera.position, point))),
      M.veil(t, trip.timing.swap, before ? null : trip.swapped));
    leg.view.setTravelFade(level);
  }

  // A leg's view, at its own framing again: its camera and pointer, its overlays, and no travel left on it.
  /** @param {Leg} leg */
  function rest(leg) {
    const { scene, rig } = leg;
    undo(() => scene.onDisposeObservable.remove(leg.gone));
    if (scene.isDisposed) return;
    const flown = scene.activeCamera === rig.camera;
    undo(() => { if (flown) scene.activeCamera = leg.camera; });
    undo(() => { if (flown && leg.input) leg.camera.attachControl(scene.getEngine().getRenderingCanvas(), true); });
    undo(() => rig.dispose());
    undo(() => leg.view.setTravelFade(0));
    undo(() => leg.view.setTravelPose(null, 0));
  }

  /**
   * Ends the travel at once: the view it was going to, or else the one it left, shows at its own
   * framing with the pointer. The view left is retired in the next task, or at once if `now`, for a
   * route that builds its own view next (kit/SPEC.md §2 says when its scene then goes).
   * @param {boolean} [now]
   */
  A.endTravel = function endTravel(now = false) {
    /** @type {Trip | null} */
    const trip = S.travel.trip;
    if (!trip) return;
    S.travel.trip = null;
    clearTimeout(trip.deadline);
    A.scheduleChrome(C.CHROME.PLANET);
    const { leg, next } = trip;
    if (leg) undo(() => leg.scene.onBeforeRenderObservable.remove(trip.observer));
    if (next) {
      undo(() => leg.scene.onDisposeObservable.remove(leg.gone));
      undo(() => next.scene.attachControl());
      rest(next);
    } else if (leg) rest(leg);
    if (trip.retire) {
      if (now) undo(trip.retire);
      else setTimeout(trip.retire);
    }
  };
})();
