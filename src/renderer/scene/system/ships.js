// Ships in a solar system: build and remove, patrol orbits, fly-to-planet builds with a beam,
// attention suffixes, and the view's live update handler. Their plumes are the exhaust part.
'use strict';

(function () {
  const AUR = window.AUR;
  const { disposeMeshAndMaterial } = AUR;

  AUR.sceneParts.system.ships = function (view) {
    const { scene, gui, ships, planets, projectId, outer, beltR, beltWidth } = view;
    const SIZE = AUR.SHIP_SIZE.system;
    const STANDOFF = 0.9;        // clear water between a planet's surface and a ship at work
    const BELT_CLEARANCE = 0.9;  // and between the belt's outer edge and the patrol ring
    const shipLookTarget = new BABYLON.Vector3();
    const standoff = new BABYLON.Vector3();
    let refetching = false, refetchAgain = false;
    let marked = null; // { id, dispose }: the ship a Fleet row showed on the map (AUR.shipMark)

    function attentionSuffix(attention) {
      if (AUR.needsYou(attention)) return '· needs you';
      if (attention === 'done') return '· done';
      return '';
    }

    function applyShipAttention(rec, ship) {
      const text = attentionSuffix(ship.attention);
      rec.suffix.text = text;
      rec.suffix.isVisible = text !== '' && !view.shipFocus;
      if (!text) return;
      rec.suffix.color = AUR.attentionColor(ship.attention);
      // Both controls are linked to the ship. Offset the suffix beyond the
      // centered name label while keeping their vertical baselines aligned.
      rec.suffix.linkOffsetX = Math.round(((String(ship.name).length * 7) + (text.length * 6)) / 2 + 4);
    }

    function buildShip(s) {
      const { mesh, tint, providerKey, scale } = AUR.shipMesh(scene, s, 's', SIZE);
      const rand = AUR.mulberry32(AUR.fnv1a(s.id));
      // Outside the last orbit and the belt (one-planet systems put the belt out here).
      const r = Math.max(outer + 3, beltR + beltWidth / 2 + BELT_CLEARANCE) + rand() * 4;
      const a0 = rand() * Math.PI * 2;
      AUR.orbitPoint(a0, r, (rand() - 0.5) * 2, mesh.position);
      const label = AUR.label(gui, s.name, { fontSize: 12, mono: true, mesh, offsetY: -22 });
      const suffix = AUR.label(gui, attentionSuffix(s.attention), {
        fontSize: 12, mono: true, color: AUR.attentionColor(s.attention), mesh, offsetY: -22,
      });
      const rec = {
        id: s.id, mesh, label, suffix, tint, providerKey, scale, hull: null, plumes: [],
        r, a: a0, speed: (AUR.MOTION.systemShipOrbitMin +
          rand() * AUR.MOTION.systemShipOrbitRange) * (rand() > 0.5 ? 1 : -1),
        bob: rand() * 6.28, mode: 'patrol', fly: null, born: performance.now(),
      };
      applyShipAttention(rec, s);
      ships.set(s.id, rec);
      view.attachExhaust(rec);
      view.applyShipFocusVisual(rec);
      return rec;
    }
    function removeShip(id) {
      const r = ships.get(id);
      if (!r) return;
      if (marked && marked.id === id) markShip(null);
      if (view.shipFocus && view.shipFocus.shipId === id) view.clearShipFocus();
      else if (view.shipFocus) view.shipFocus.saved.delete(id);
      if (r.fly && r.fly.beam) disposeMeshAndMaterial(r.fly.beam);
      view.detachExhaust(r);
      r.label.dispose();
      r.suffix.dispose();
      disposeMeshAndMaterial(r.mesh);
      ships.delete(id);
    }

    // Marks ship `id` with its name on the mark's plate, taking the mark off the one before; null only
    // takes it off. A ship out of view turns the opening framing to face it (frameHomeIf), kept only
    // if that puts it in view; one in view leaves the camera where it is. True once marked, false for
    // a ship the system does not draw, null for one no framing puts in view.
    function markShip(id) {
      if (marked) marked.dispose();
      marked = null;
      const r = id == null ? null : ships.get(id);
      if (!r) return false;
      const inView = () => AUR.meshInView(view.camera, view.canvas, r.mesh);
      if (!inView() && !view.frameHomeIf(r.mesh.getAbsolutePosition(), inView)) return null;
      // The ship's own small label and suffix step aside while the pill names it.
      const onUp = (up) => { r.label.alpha = r.suffix.alpha = up ? 0 : 1; };
      marked = { id, dispose: AUR.shipMark(scene, gui, r.mesh, { name: r.label.text, tint: r.tint, onUp }) };
      return true;
    }

    // Thin beside its ship from any camera: a fifth of a Scout's length across, at the ship's full
    // scale when the beam is made (the pixel floor's from afar, its own in the chase camera).
    function beamTo(shipRec, planetRec, fit) {
      const beam = BABYLON.MeshBuilder.CreateTube('beam', {
        path: [shipRec.mesh.position.clone(), planetRec.mesh.position.clone()],
        radius: AUR.shipScale(fit, shipRec, shipRec.mesh.position) * AUR.SCOUT_LENGTH / 10, tessellation: 6, updatable: false,
      }, scene);
      beam.material = AUR.unlitMaterial(scene, 'beamm', AUR.color3(shipRec.tint), 0.7);
      beam.isPickable = false;
      return beam;
    }

    function ease(x) { return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; }

    // Where a ship works on a planet: on the line it approached along, a standoff above the surface.
    function standoffPoint(fly) {
      fly.dir.scaleToRef(fly.planet.dia / 2 + STANDOFF, standoff);
      return standoff.addInPlace(fly.planet.mesh.position);
    }

    // How high a flight climbs over the ecliptic: above the belt and the largest planet it may cross.
    function flightArc() {
      let radius = 0;
      for (const p of planets.values()) radius = Math.max(radius, p.dia / 2);
      return Math.max(1.4, 0.6 + radius);
    }

    // One leg of a flight: an eased lerp from `f.from` to `target` over `seconds`, arcing `f.arc`
    // over the ecliptic, nose on `lookAt`. True once it has arrived.
    function flight(r, f, dt, seconds, target, lookAt) {
      f.t = Math.min(1, f.t + dt / seconds);
      BABYLON.Vector3.LerpToRef(f.from, target, ease(f.t), r.mesh.position);
      r.mesh.position.y += Math.sin(f.t * Math.PI) * f.arc;
      r.mesh.lookAt(lookAt);
      return f.t >= 1;
    }

    function animateShips(dt, now, t) {
      const fit = AUR.shipFit(scene, SIZE.minPx);
      for (const r of ships.values()) {
        // The plumes follow the hull (its arrival, a promotion); focus mode's fade covers the new meshes.
        if (view.refreshExhaust(r)) view.applyShipFocusVisual(r);
        const f = r.fly;
        if (r.mode === 'patrol') {
          r.a += r.speed * dt;
          AUR.orbitPoint(r.a, r.r, Math.sin(r.bob + t * AUR.MOTION.systemShipBobRate) * AUR.MOTION.systemShipBobAmount, r.mesh.position);
          r.mesh.lookAt(AUR.orbitPoint(r.a + Math.sign(r.speed) * 0.025, r.r, 0, shipLookTarget));
        } else if (r.mode === 'flyto') {
          if (flight(r, f, dt, AUR.MOTION.flyToSeconds, standoffPoint(f), f.planet.mesh.position)) {
            f.beam = beamTo(r, f.planet, fit);
            f.planet.pulseUntil = now + AUR.MOTION.planetPulseMs;
            r.mode = 'hold'; f.hold = now + 2400;
          }
        } else if (r.mode === 'hold') {
          r.mesh.position.copyFrom(standoffPoint(f)); // the planet keeps orbiting; stay above it
          r.mesh.lookAt(f.planet.mesh.position);
          if (now >= f.hold) {
            if (f.beam) disposeMeshAndMaterial(f.beam);
            f.beam = null;
            // Back to the patrol ring at this bearing, on a flight, not a snap.
            r.a = Math.atan2(r.mesh.position.z, r.mesh.position.x);
            r.mode = 'return'; f.t = 0; f.from = r.mesh.position.clone();
            f.to = AUR.orbitPoint(r.a, r.r, 0, new BABYLON.Vector3());
          }
        } else if (r.mode === 'return') {
          if (flight(r, f, dt, AUR.MOTION.returnSeconds, f.to, f.to)) { r.mode = 'patrol'; r.fly = null; }
        }
        AUR.fitShip(fit, r, r.mesh.position, now);
      }
    }

    function update(batch) {
      for (const ev of batch) {
        if (ev.type === 'ship-spawned' && ev.ship.project === projectId) {
          if (!ships.has(ev.ship.id)) buildShip(ev.ship);
        } else if (ev.type === 'ship-updated' && ev.ship.project === projectId) {
          const sh = ships.get(ev.ship.id);
          if (sh) applyShipAttention(sh, ev.ship);
        } else if (ev.type === 'ship-departed') {
          removeShip(ev.shipId);
        } else if (ev.type === 'build' && ev.project === projectId) {
          const pr = AUR.planetOfBuild(planets.values(), ev);
          const sh = ships.get(ev.shipId);
          if (ev.isNew && !pr) refetchPlanets().catch((e) => AUR.log('planets not fetched again', e && e.message));
          if (pr) {
            pr.pulseUntil = performance.now() + AUR.MOTION.planetPulseMs;
            if (sh && sh.mode === 'patrol') {
              sh.mode = 'flyto';
              const dir = sh.mesh.position.subtract(pr.mesh.position);
              dir.y = 0;
              sh.fly = { planet: pr, t: 0, from: sh.mesh.position.clone(), beam: null, arc: flightArc(),
                dir: dir.lengthSquared() > 0.001 ? dir.normalize() : new BABYLON.Vector3(1, 0, 0) };
            }
          }
        } else if (ev.type === 'activity' && ev.project === projectId) {
          const sh = ships.get(ev.shipId);
          if (sh) sh.born = performance.now() - 120; // brief thruster re-flash
        }
      }
    }

    // A build started a planet this view does not draw: the system is fetched again, one request at
    // a time, and once more for a planet that started meanwhile. A fetch that fails is not tried
    // again: the loop ends there, unless a planet started while it was out, which is a new reason to
    // ask. Either way the view stays behind (view.sysBehind) until the answer to a request made after
    // the last planet started comes back while it is shown in the stream it was asked in, or the view
    // is rebuilt.
    async function refetchPlanets() {
      view.sysBehind = refetchAgain = true;
      if (refetching) return;
      refetching = true;
      try {
        // An answer is drawn only while the app still shows this view, in the stream it was asked in.
        const stream = view.shown();
        const shown = () => stream !== null && view.shown() === stream;
        while (refetchAgain && shown()) {
          refetchAgain = false;
          const ns = await AUR.fetchSystem(projectId);
          if (!shown()) break;
          if (!ns) continue;
          view.sys = ns;
          view.sysBehind = refetchAgain;
          drawNewPlanets(ns.planets);
        }
      } finally {
        refetching = false;
      }
    }

    // Draws the planets of `listed` the view lacks. A folder renamed in case only is the globe already
    // drawn (one key); a key listed more often than it is drawn (case-twin folders) gets another globe.
    function drawNewPlanets(listed) {
      const count = (counts, key) => counts.set(key, (counts.get(key) || 0) + 1);
      const drawn = new Map(), wanted = new Map();
      for (const planet of planets.values()) count(drawn, planet.key);
      for (const pd of listed) count(wanted, pd.key);
      listed.forEach((pd, i) => {
        if (planets.has(pd.name) || (drawn.get(pd.key) || 0) >= wanted.get(pd.key)) return;
        const built = view.buildPlanet(pd, i);
        if (!built) return; // it could not be built, which does not stop the others
        built.appear = 0.01;
        count(drawn, pd.key);
      });
    }

    return { buildShip, animateShips, update, markShip };
  };
})();
