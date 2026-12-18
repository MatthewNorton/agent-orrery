// @ts-check
// The model is the verified edit history. Keep the visible counts separate so a
// later edit can never finish an in-flight lift or expose a queued building.
'use strict';
(function (L) {
  L.liveConstruction = function liveConstruction(model, city, follow, illuminate) {
    const visits = new Map(), pending = new Map();
    // Bound heavy geometry to two simultaneous crews even in a very busy folder.
    const slots = [{}, {}];
    let initialized = false;

    function renderLots() {
      // Preserve the outgoing lot's fittings while the camera flies to the next one.
      const detailed = new Set(slots.flatMap(slot => [slot.path, slot.previous]));
      city.sync({ visits }, { detailed });
    }

    function schedule(arriving, restore = false) {
      const starting = [];
      for (const slot of slots) {
        if (slot.job) {
          if (restore) starting.push(slot);
          continue;
        }
        let next;
        for (const entry of pending.values()) {
          if (slots.some(s => s.job && s.path === entry.path)) continue;
          if (entry.focus && slots.some(s => s.job?.focus)) continue;
          if (!next || entry.focus) next = entry;
          if (entry.focus) break;
        }
        if (!next) break;
        const { path, count } = next;
        const before = L.deckCount(visits.get(path) || 0);
        visits.set(path, count);
        pending.delete(path);
        if (slot.path !== path) slot.previous = slot.path;
        slot.path = path;
        slot.job = { ...next, before, elapsed: 0 };
        starting.push(slot);
      }
      if (!starting.length && !arriving) return;
      renderLots();
      for (const slot of starting) {
        const job = slot.job;
        const plot = city.plots[model.files.get(job.path).plot];
        job.plan ||= L.sequence.assemblyPlan(plot.decks, plot.kind, job.before);
        const index = slots.indexOf(slot);
        job.site = city.site(index);
        job.site.start(plot, false, index * .89);
        job.phase ||= L.sequence.phaseAt(job.plan, 0);
        job.site.paint(job.phase);
        if (job.focus) job.delay = follow(plot, arriving) || 0;
      }
      illuminate();
    }

    function sync(activeFiles, selected, animate, reset = false) {
      const arriving = !initialized;
      if (arriving) {
        // Only the active writes are new to this visit. Retain older decks and
        // completed neighbours, even when two ships edited the same file.
        for (const [path, count] of model.visits) {
          const prior = animate && activeFiles.has(path) ? count - 1 : count;
          if (prior > 0) visits.set(path, prior);
        }
        initialized = true;
      }
      if (!animate) {
        stop();
        for (const [path, count] of model.visits) visits.set(path, count);
        renderLots();
        illuminate();
        return;
      }
      for (const [path, count] of model.visits) {
        if (visits.get(path) === count) continue;
        const focus = selected === path || pending.get(path)?.focus;
        pending.set(path, { path, count, focus });
      }
      schedule(arriving || reset, reset);
    }

    function advance(seconds) {
      let moving = false, finished = false;
      for (const slot of slots) {
        const job = slot.job;
        if (!job) continue;
        if (job.delay > 0) {
          job.delay -= seconds;
          continue;
        }
        moving = true;
        // Speed up a backlog without jumping to the completed mesh on a burst.
        job.elapsed += seconds * (1 + Math.min(2, pending.size * .16));
        const progress = Math.min(1, job.elapsed / (job.plan.duration * .66));
        job.phase = L.sequence.phaseAt(job.plan, progress);
        job.site.paint(job.phase);
        if (progress < 1) continue;
        job.site.stop();
        slot.job = null;
        finished = true;
      }
      if (finished) schedule(false);
      return moving;
    }

    // The inspection borrows the crane and hides the lots. Leave the queue and
    // elapsed times intact so overview can reattach each crew at the same lift.
    function suspend() {
      for (const slot of slots) slot.job?.site.stop();
    }

    function stop() {
      suspend();
      pending.clear();
      for (const slot of slots) {
        slot.job = slot.path = slot.previous = null;
      }
    }
    return { sync, advance, suspend, current: () => slots.find(slot => slot.job?.focus)?.job };
  };
})(window.AUR.living);
