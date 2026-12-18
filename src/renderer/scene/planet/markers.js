// @ts-check
// Planet HUD. Brackets share a bounded area on the projected disk. The actual hit on
// the globe (not the center of the planet) is the destination of a marker's flight.
'use strict';
(function () {
  const AUR = window.AUR;
  AUR.sceneParts.planet.markers = function markers(scene, ctx, pd, radius, snapshot) {
    const canvas = scene.getEngine().getRenderingCanvas();
    const camera = scene.activeCamera;
    const layer = AUR.el('div', 'build-markers');
    const group = AUR.el('div', 'build-sites');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Agents building in ' + pd.name);
    layer.append(group);
    document.body.appendChild(layer);
    const buttons = new Map();
    let previous = 0;
    function layout() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const room = AUR.chromeBounds(canvas);
      const title = document.getElementById('view-title')?.getBoundingClientRect();
      const r = h * radius / (2 * Math.tan(camera.fov / 2) * Math.sqrt(camera.radius ** 2 - radius ** 2));
      const span = Math.max(59, .69 * r);
      const left = Math.max(room.x, w / 2 - span), right = Math.min(room.x + room.width, w / 2 + span);
      const top = Math.max(room.y, h / 2 - span, (title?.bottom || 0) + 8);
      const bottom = Math.min(room.y + room.height - 20, h / 2 + span);
      Object.assign(layer.style, {
        left: left + 'px', top: top + 'px',
        width: Math.max(100, right - left) + 'px', height: Math.max(86, bottom - top) + 'px',
      });
      group.classList.toggle('scrolling', group.scrollHeight > layer.clientHeight);
      previous = camera.radius;
    }

    function land(id, frame) {
      if (AUR.travelDraws(scene) || !buttons.has(id)) return;
      const rect = frame.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      const ray = scene.createPickingRay(rect.left + rect.width / 2 - box.left,
        rect.top + rect.height / 2 - box.top, BABYLON.Matrix.IdentityReadOnly, camera);
      const near = -BABYLON.Vector3.Dot(ray.origin, ray.direction);
      const offset = Math.sqrt(Math.max(0, near * near - ray.origin.lengthSquared() + radius ** 2));
      const point = ray.origin.add(ray.direction.scale(near - offset)).normalize().scaleInPlace(radius);
      ctx.landOnBuild(pd, id, { ...snapshot(), point });
    }

    function update() {
      let changed = false;
      const present = new Set();
      for (const { ship, file } of ctx.folderBuilds(pd.project.id, pd.key)) {
        if (!pd.settlement.overflow && !pd.settlement.plots.some(([path]) => path === file)) continue;
        const id = ship.id;
        present.add(id);
        let b = buttons.get(id);
        if (!b) {
          const frame = AUR.el('span', 'build-brackets');
          b = AUR.button('build-marker', null, () => land(id, frame));
          b.append(frame, AUR.el('span', 'build-agent'));
          buttons.set(id, b);
          group.append(b);
        }
        const name = AUR.living.displayName(ship.name);
        const label = file ? AUR.living.displayName(file) : 'Shared workshop';
        const tip = name + ' · ' + label;
        if (b.title === tip) continue;
        changed = true;
        b.title = tip;
        b.setAttribute('aria-label', 'Watch ' + name + ' build ' + label);
        b.lastElementChild.textContent = name;
      }
      for (const [id, button] of buttons) if (!present.has(id)) {
        changed = true;
        button.remove();
        buttons.delete(id);
      }
      if (!changed && layer.hidden === !buttons.size) return;
      layer.hidden = !buttons.size;
      if (buttons.size) layout();
    }
    scene.onDisposeObservable.addOnce(() => layer.remove());
    scene.onBeforeRenderObservable.add(() => {
      if (buttons.size && camera.radius !== previous) layout();
    });
    update();
    scene.onAfterRenderObservable.addOnce(() => { if (buttons.size) layout(); });
    return {
      update, resize: layout,
      fade(level) {
        layer.style.opacity = String(1 - level);
        layer.inert = level > 0;
      },
    };
  };
})();
