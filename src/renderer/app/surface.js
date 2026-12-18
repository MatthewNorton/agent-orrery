// @ts-check
// Active folders show construction inside the planet view. Clicking an individual building
// inspects its assembly without pausing the real project stream.
'use strict';

(function () {
  const AUR = window.AUR, L = AUR.living;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/surface.js');
  const { el, button, counted: count } = AUR;

  // A local construction replay has its own clock. The tracker keeps receiving verified edits
  // while the viewer inspects one build, and the overview catches up when they return.
  A.surfaceView = function surfaceView(engine, data, ctx) {
    const pd = data.planet;
    const model = L.surfaceModel(pd);
    const selected = () => A.folderBuild(pd.project.id, pd.key, data.shipId);
    const surface = AUR.sceneParts.planet.surface(engine, ctx, model, inspect, data.shipId);
    const root = el('section', 'surface-view');
    root.setAttribute('aria-label', 'Folder activity');
    const header = el('header', 'surface-head');
    header.hidden = true;
    const exit = button('btn btn--line surface-back', '← Live view', leave);
    const title = el('div', 'surface-title');
    const scope = el('span', 't-mod-title');
    const place = el('strong', '', L.displayName(pd.project.name) + ' / ' + L.displayName(pd.name));
    place.title = place.textContent;
    title.append(scope, place);
    const stats = el('div', 'surface-stats');
    const pick = document.createElement('select');
    pick.setAttribute('aria-label', 'Building by edited file');
    header.append(exit, title, stats, pick);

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
    let currentFile = null, lastPhase = null;
    function describe() {
      const size = model.files.size;
      stats.textContent = count(size, 'building');
      if (plan) return;
      const build = selected();
      currentFile = build ? model.plotPath(build.file) : null;
      summary.textContent = build ? L.displayName(build.ship.name) : 'Waiting for edits';
      lastPhase = null;
      describePhase();
    }

    function describePhase() {
      const work = surface.currentWork();
      const file = work?.path ?? currentFile;
      const phase = work?.phase.label || '';
      const key = file + ':' + phase;
      if (lastPhase === key) return;
      lastPhase = key;
      const detail = file === '' ? 'Shared workshop' : file && L.displayName(file);
      note.textContent = detail ? detail + ' · ' + (phase || count(model.visits.get(file), 'edit')) : stats.textContent;
      note.title = note.textContent;
    }

    function sync() {
      surface.sync();
      if (pick.options.length < model.files.size) {
        for (const path of [...model.files.keys()].slice(pick.options.length)) {
          pick.add(new Option(path === '' ? 'Shared workshop' : L.displayName(path), path));
        }
      }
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
      header.hidden = false;
      root.classList.add('inspecting');
      info.hidden = true;
      controls.hidden = false;
      paint();
      play.focus({ preventScroll: true });
    }
    function leave() {
      if (!plan) return A.returnToOrbit(pd, data.orbit);
      plan = null;
      playing = false;
      surface.overview();
      root.classList.remove('inspecting');
      controls.hidden = header.hidden = true;
      info.hidden = false;
      describe();
      document.getElementById('back-btn')?.focus({ preventScroll: true });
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
      if (!plan) return describePhase();
      if (!playing) return;
      time = Math.min(1, time + Math.min(100, engine.getDeltaTime()) * rate / (1000 * plan.duration));
      paint();
    });
    // Keep the cranes parked at the start of the first job throughout the descent.
    sync();
    surface.scene.onDisposeObservable.addOnce(() => root.remove());
    document.body.appendChild(root);
    return {
      scene: surface.scene, planetData: pd, leaveSurface: leave,
      get inspectingBuild() { return Boolean(plan); },
      travelAnchor: surface.travelAnchor,
      setTravelFade(level) {
        root.style.opacity = String(1 - level);
        root.inert = level > 0;
      },
      resize: surface.resize, setQuality: surface.setQuality, setSkyLook: surface.setSkyLook,
      update(batch) {
        if (pd.settlement.through === observed) {
          if (batch.some(ev => ev.type === 'build' || ev.type === 'ship-departed' || ev.type === 'ship-updated')) describe();
          return;
        }
        observed = pd.settlement.through;
        model.refresh();
        sync();
      },
      dispose: surface.dispose,
    };
  };
})();
