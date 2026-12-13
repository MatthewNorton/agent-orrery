// @ts-check
// Camera travel between the views (kit/SPEC.md, view contract). The route's next view is built, drawn
// and made ready while the picture stays still; then the camera flies, and the new scene goes on at the swap.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/travel.js');
  const S = A.state, C = A.const;
  const M = window.AUR_TRAVEL;
  /**
   * @typedef {{ mesh: BABYLON.AbstractMesh, light?: BABYLON.Vector3, kind: 'sun' | 'world', closeUp?: boolean }} Anchor a travelAnchor answer
   * @typedef {object} Leg a view under the travel's camera, from booking to the end
   * @property {any} view @property {BABYLON.Scene} scene @property {BABYLON.ArcRotateCamera} camera its own, kept at its pose
   * @property {BABYLON.AbstractMesh} anchor @property {BABYLON.Vector3 | null} light @property {boolean} closeUp
   * @property {number} radius @property {boolean} input whether its camera had the pointer
   * @property {BABYLON.Observer<BABYLON.Scene>} gone @property {any} rig AUR.travelRig's
   * @property {boolean} [ready] @property {boolean} [drawn] @property {BABYLON.AbstractMesh[]} [pending]
   * @property {Set<BABYLON.AbstractMesh>} [seen] the booked view's readiness (prime)
   * @typedef {object} Trip S.travel.trip; the fields after `retire` are set when its clock starts (begin)
   * @property {object} route @property {object} origin the route it left @property {'wait' | 'depart' | 'arrive'} phase
   * @property {Leg | null} leg the view drawn @property {Leg | null} next the view booked, until the swap
   * @property {BABYLON.Observer<BABYLON.Scene>} observer @property {number} booked @property {number} [deadline] @property {() => void} [retire]
   * @property {number} [t] @property {boolean} [fresh] @property {number} [start] @property {number} [swapped]
   * @property {BABYLON.Vector3} [from] @property {number} [alpha0] @property {number} [beta0]
   * @property {{ swap: number, total: number }} [timing] @property {ReturnType<typeof AUR_TRAVEL.glide>} [course]
   * @property {boolean} [lit] @property {number} [turn] @property {BABYLON.Vector3} [match]
   * @property {{ alpha: number, beta: number } | null} [goal]
   * @property {{ w: number, rate: number, level: number, alpha: number, beta: number, target: BABYLON.Vector3 }} [pose]
   */

  const on = () => !S.travel.testHold && !S.agentFocus.shipId && !S.agentFocus.pendingShipId &&
    (S.travel.mode === 'always' || (S.travel.mode === 'system' && !AUR.reducedMotion()));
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
      if (on()) trip = depart(route);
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

  // At the object the view shown draws for `route`, which the route's view draws for the route left;
  // null when there is none. It waits, still, for A.setView to book the route's view (A.travelBook), WAIT seconds at most;
  // once its clock runs, it ends when none of its frames has run for WAIT seconds (tick re-arms `lapse`).
  function depart(route) {
    if (!S.activeView || !(S.activeScene.activeCamera instanceof BABYLON.ArcRotateCamera) || !S.activeView.travelAnchor(route)) return null;
    /** @type {Trip} */
    const trip = { route, origin: { ...S.current }, phase: 'wait', leg: null, next: null, observer: null, booked: 0 };
    S.travel.trip = trip;
    A.scheduleChrome(C.CHROME.PLANET); // the planet card hides while a travel has the planet's scene
    trip.deadline = setTimeout(lapse, M.WAIT * 1000, trip);
    return trip;
  }
  const lapse = (trip) => { if (S.travel.trip === trip) A.endTravel(); };

  // The view's camera keeps its pose and loses the pointer while the travel's draws the scene. The
  // leg goes on `made` as its rig is made, so a throw after leaves it to rest.
  /** @param {any} view @param {BABYLON.ArcRotateCamera} camera @param {Anchor} answer @param {Leg[]} made */
  function enter(view, camera, answer, made) {
    const scene = view.scene;
    const anchor = answer.mesh;
    /** @type {Leg} */
    const leg = { view, scene, camera, anchor, light: answer.light || null, closeUp: Boolean(answer.closeUp), radius: radiusOf(anchor),
      input: Boolean(camera.inputs && camera.inputs.attachedToElement), gone: null, rig: AUR.travelRig(scene, camera, S.renderQuality.key, M.HALO[answer.kind]) };
    made.push(leg);
    leg.rig.place(camera.alpha, camera.beta, camera.radius, camera.target);
    leg.gone = scene.onDisposeObservable.addOnce(() => {
      const trip = S.travel.trip;
      if (trip && ((trip.leg && trip.leg.scene === scene) || (trip.next && trip.next.scene === scene))) A.endTravel();
    });
    Object.assign(camera, { inertialAlphaOffset: 0, inertialBetaOffset: 0, inertialRadiusOffset: 0, inertialPanningX: 0, inertialPanningY: 0 });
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
   * @param {Trip} trip @param {any} next @param {() => void} retire
   */
  A.travelBook = function travelBook(trip, next, retire) {
    if (S.travel.trip !== trip || trip.phase !== 'wait' || trip.leg) return false;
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
      enter(next, nextCamera, nextAnchor, made);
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
    const timing = next.closeUp ? M.TIMING.in : M.TIMING.out;
    const lit = Boolean(leg.light && next.light);
    const turn = lit ? sunward(next) - sunward(leg) : 0;
    Object.assign(trip, {
      phase: 'depart', t: 0, fresh: true, start: 0, swapped: 0, from: camera.target.clone(), alpha0: camera.alpha, beta0: camera.beta,
      timing, course: M.glide(w, 0, M.wOf(next.radius, next.camera.radius), timing.total), lit, turn, match: new BABYLON.Vector3(),
      goal: lit && next.closeUp ? { alpha: next.camera.alpha - turn, beta: next.camera.beta } : null,
      pose: { w, rate: 0, level: 0, alpha: camera.alpha, beta: camera.beta, target: camera.target.clone() },
    });
  }
  /** @param {Leg} leg */
  const sunward = (leg) => M.sunward(leg.anchor.getAbsolutePosition(), leg.light);

  /**
   * The light of `far`'s world as the close-up's scene sees it, `turn` added to its heading: the
   * pose a close-up takes at the swap (setTravelPose), so its world is lit from the same direction.
   * @param {Trip} trip @param {Leg} far @param {number} turn
   */
  function matched(trip, far, turn) {
    trip.match.copyFrom(far.light).subtractInPlace(far.anchor.getAbsolutePosition()).normalize();
    return M.turn(trip.match, turn, trip.match);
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
      if (next.closeUp) next.view.setTravelPose(matched(trip, leg, turn), 1);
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
    const pose = trip.pose;
    const dt = trip.fresh ? 0 : M.advance(leg.scene.getEngine().getDeltaTime() / 1000);
    trip.fresh = false;
    const t = (trip.t += dt);
    const point = leg.anchor.getAbsolutePosition();
    const camera = leg.camera;
    const before = trip.phase === 'depart'; // before the swap
    if (!before) trip.course.b = M.wOf(leg.radius, camera.radius); // a resize moves the framing
    pose.w = M.glideAt(trip.course, t - trip.start);
    pose.rate = M.glideRate(trip.course, t - trip.start);
    pose.level = M.streak(pose.level, pose.rate, dt);
    if (before) {
      const s = M.smooth(t / trip.timing.swap);
      BABYLON.Vector3.LerpToRef(trip.from, point, s, pose.target);
      if (trip.goal) swing(trip, trip.goal.alpha, trip.goal.beta, s);
      if (trip.lit && leg.closeUp) leg.view.setTravelPose(matched(trip, next, -trip.turn), s);
    } else {
      const s = M.smooth((t - trip.swapped) / Math.max(1e-3, trip.start + trip.course.d - trip.swapped));
      BABYLON.Vector3.LerpToRef(point, camera.target, s, pose.target);
      swing(trip, camera.alpha, camera.beta, s);
      if (trip.lit && leg.closeUp) leg.view.setTravelPose(trip.match, 1 - s);
    }
    leg.rig.place(pose.alpha, pose.beta, leg.radius * Math.exp(pose.w), pose.target);
    leg.rig.streak(pose.level, pose.rate < 0, point, M.sizeAt(M.wOf(leg.radius, BABYLON.Vector3.Distance(leg.rig.camera.position, point))),
      M.veil(t, trip.timing.swap, before ? null : trip.swapped));
    leg.view.setTravelFade(pose.level);
    if (!before) {
      if (t - trip.start >= trip.course.d) A.endTravel();
    } else if (t >= trip.timing.swap && (next.ready || t - trip.timing.swap >= M.TIMING.ready)) swap(trip);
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

  /** For the harness's test runs (kit/SPEC.md §8): cuts for the page's life, whatever the setting. */
  A.holdTravel = function holdTravel() {
    S.travel.testHold = true;
    A.endTravel();
    A.dropTravelStreak();
  };

  /** Disposes the streak kept (keepStreak), which no travel uses once the graphics tier changes or travel is turned off. */
  A.dropTravelStreak = function dropTravelStreak() {
    const kept = S.travel.streak;
    S.travel.streak = null;
    if (kept) kept.pass.dispose();
  };

  /**
   * Whether Esc is for what is open over the view (Settings, the Go to palette, the panels menu, the
   * directory) or for a focused text field with text, which app/keys.js leaves Esc to as well.
   * @param {EventTarget | null} target
   */
  function escapeTaken(target) {
    if (S.projectSettings.open || S.projectSearch.els?.dialog?.open || S.projectDirectory.open) return true;
    if (document.getElementById('panels-menu')?.hidden === false) return true;
    return Boolean(window.AUR_SHORTCUTS.fieldText(target instanceof Element ? target : null));
  }

  A.wireTravel = function wireTravel() {
    const stored = AUR.storedJson(C.TRAVEL_STORAGE_KEY, null);
    if (C.TRAVEL_CHOICES.some((choice) => choice.key === stored)) S.travel.mode = stored;
    // Esc goes to what escapeTaken names first, then to a travel, and the Esc that ends one does
    // nothing else: this runs before every other key handler (the window, capturing) and stops it.
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !S.travel.trip || AUR.composing(event) || escapeTaken(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      A.endTravel();
    }, true);
    S.engine.onContextLostObservable.add(() => A.endTravel());
    const group = document.getElementById('camera-travel');
    const value = document.getElementById('camera-travel-value');
    if (!group || !value) return;
    const pairs = C.TRAVEL_CHOICES.map((choice) => [group.appendChild(AUR.button('settings-locate', choice.label)), choice.key]);
    const press = AUR.choiceButtons(pairs, (key) => {
      S.travel.mode = key;
      AUR.storeJson(C.TRAVEL_STORAGE_KEY, key);
      if (!on()) {
        A.endTravel();
        A.dropTravelStreak();
      }
      show();
    });
    const show = () => {
      press(S.travel.mode);
      value.textContent = C.TRAVEL_CHOICES.find((choice) => choice.key === S.travel.mode).label;
    };
    show();
  };
})();
