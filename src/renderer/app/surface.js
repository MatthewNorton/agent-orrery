// @ts-check
// The settlement is a second camera destination within the current planet route.
// The same PlanetData follows the viewer between orbit and the ground.
'use strict';

(function () {
  const AUR = window.AUR, L = AUR.living;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/surface.js');
  const S = A.state;
  const { el, button, counted: count } = AUR;

  function switchAltitude(planet, surface) {
    if (planet !== A.activePlanetData() || S.current.view !== 'planet' || S.playback.mode !== 'live') return;
    A.beginRoute();
    A.setView('planet', { planet, surface, name: planet.name, projectId: planet.project.id, store: S.store });
    const target = document.querySelector(surface ? '.surface-back' : '.surface-enter');
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }
  A.visitSurface = (planet) => switchAltitude(planet, true);

  // A local construction replay has its own clock. The tracker keeps receiving verified edits
  // while the viewer inspects one build, and the overview catches up when they return.
  A.surfaceView = function surfaceView(engine, data, ctx) {
    const pd = data.planet;
    const model = L.surfaceModel(pd);
    const surface = AUR.sceneParts.planet.surface(engine, ctx, model, inspect);
    const root = el('section', 'surface-view');
    root.setAttribute('aria-label', 'Living Planets');
    const header = el('header', 'surface-head');
    const exit = button('btn btn--line surface-back', '← Orbit', leave);
    const title = el('div', 'surface-title');
    const scope = el('span', 't-mod-title', 'Lunar settlement');
    const place = el('strong', '', L.displayName(pd.project.name) + ' / ' + L.displayName(pd.name));
    place.title = place.textContent;
    title.append(scope, place);
    const stats = el('div', 'surface-stats');
    const pick = document.createElement('select');
    pick.setAttribute('aria-label', 'Building by edited file');
    const watch = button('btn surface-watch', 'Watch construction', () => inspect(pick.value));
    header.append(exit, title, stats, pick, watch);

    const info = el('div', 'surface-info panel');
    const summary = el('strong');
    const note = el('span');
    info.append(summary, note);
    const controls = el('div', 'surface-controls panel');
    const stage = el('div', 'surface-stage');
    const progress = el('span', 't-mod-title');
    const phase = el('strong');
    stage.append(progress, phase);
    const play = button('btn surface-play', 'Pause', toggle);
    const range = document.createElement('input');
    range.className = 'range';
    range.type = 'range';
    range.max = '1000';
    range.setAttribute('aria-label', 'Construction progress');
    const speed = button('btn btn--line surface-speed', '1×', () => {
      rate = rate === 1 ? 2 : 1;
      speed.textContent = rate + '×';
    });
    speed.title = 'Change construction speed';
    controls.append(play, stage, range, speed);
    controls.hidden = true;
    root.append(header, info, controls);

    let plan = null, time = 0, playing = false, rate = 1;
    let observed = pd.settlement.through;
    function describe() {
      const size = model.files.size;
      stats.textContent = (pd.settlement.overflow ? 'First ' : '') + count(size, 'building');
      if (plan) return;
      const path = pick.value;
      const file = model.files.get(path);
      if (file) {
        const visits = model.visits.get(path);
        const kind = L.types[model.sites[file.plot].kind];
        summary.textContent = kind + ' · ' + count(visits, 'logged edit') + ' · ' + count(L.deckCount(visits), 'deck');
        note.textContent = 'Each edited file gets a building. Its height grows at 2, 4, 8 edits and beyond.';
      } else {
        summary.textContent = 'Landing site ready';
        note.textContent = 'The first file edit logged here will start a building. You can orbit the landing site while you wait.';
      }
    }

    function sync(animate) {
      surface.sync(animate);
      // New controls only for new plots. Keep the chosen file through a live batch.
      const start = pick.options.length;
      for (let i = start; i < model.files.size; i++) {
        const site = model.sites[i];
        pick.add(new Option(L.displayName(site.path), site.path));
      }
      if (!start && model.files.size) pick.value = model.sites[0].path;
      pick.hidden = !model.files.size;
      pick.title = pick.selectedOptions[0]?.text || '';
      watch.hidden = Boolean(plan) || pick.hidden;
      describe();
    }

    function paint() {
      if (!plan) return;
      const step = surface.paint(time);
      const done = time >= 1;
      if (done) playing = false;
      range.value = String(Math.round(time * 1000));
      const label = done ? 'Construction complete' : step.label;
      const text = 'Stage ' + (step.index + 1) + ' / ' + plan.steps.length;
      if (phase.textContent !== label || progress.textContent !== text) {
        progress.textContent = text;
        phase.textContent = label;
        range.setAttribute('aria-valuetext', text + ' · ' + label);
      }
      const action = playing ? 'Pause' : done ? 'Replay' : 'Play';
      if (play.textContent !== action) play.textContent = action;
    }

    function toggle() {
      if (time >= 1) time = 0;
      playing = !playing;
      paint();
    }
    function inspect(path) {
      const next = surface.focus(path);
      if (!next) return;
      plan = next;
      time = 0;
      playing = !AUR.reducedMotion();
      pick.value = path;
      pick.title = pick.selectedOptions[0].text;
      scope.textContent = L.types[model.sites[model.files.get(path).plot].kind] + ' · Build replay';
      exit.textContent = '← Settlement';
      watch.hidden = info.hidden = true;
      controls.hidden = false;
      paint();
      play.focus({ preventScroll: true });
    }
    function leave() {
      if (!plan) return switchAltitude(pd, false);
      plan = null;
      playing = false;
      surface.overview();
      scope.textContent = 'Lunar settlement';
      exit.textContent = '← Orbit';
      controls.hidden = true;
      watch.hidden = info.hidden = false;
      describe();
      watch.focus({ preventScroll: true });
    }

    pick.onchange = () => {
      pick.title = pick.selectedOptions[0]?.text || '';
      if (plan) inspect(pick.value);
      else describe();
    };
    range.oninput = () => {
      playing = false;
      time = Number(range.value) / 1000;
      paint();
    };
    surface.scene.onBeforeRenderObservable.add(() => {
      if (!playing) return;
      time = Math.min(1, time + Math.min(100, engine.getDeltaTime()) * rate / (1000 * plan.duration));
      paint();
    });
    sync(false);
    surface.scene.onDisposeObservable.addOnce(() => root.remove());
    document.body.appendChild(root);
    return {
      scene: surface.scene, planetData: pd, leaveSurface: leave,
      resize: surface.resize, setQuality: surface.setQuality, setSkyLook: surface.setSkyLook,
      update() {
        if (pd.settlement.through === observed) return;
        observed = pd.settlement.through;
        model.refresh();
        sync(true);
      },
      dispose: surface.dispose,
    };
  };
})();
