// @ts-check
// SVG for the clock and its tracks, native buttons for the edits. All coordinates are in
// viewport pixels so the Babylon globes, the clock and its pointer targets agree at every zoom.
'use strict';

/** @import { OrbitalEdit } from '../../../types/contract' */
(function () {
  const AUR = window.AUR, A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/orbit/chart.js');
  const TAU = 2 * Math.PI;
  const at = (cx, cy, r, a) => ({ x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) });

  function svg(parent, name, attrs, text = '') {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    node.textContent = text;
    parent.append(node);
    return node;
  }

  // Prefer a free stretch of the orbit. A name may move above or below its globe, but never
  // over a marker. In a packed ring the marker itself still supplies the full folder name.
  function labelPosition(track, index, point, blocked) {
    const { radius, bucket } = track;
    const half = Math.min(76, 5 + bucket.length * 3.7);
    const free = (x, y, w, h) => !blocked.some(b => Math.abs(x - b.x) < w + b.w && Math.abs(y - b.y) < h + b.h);
    let fallback = null;
    for (let step = 0; step < 72; step++) {
      const p = point(radius, 0.57 + index * 2.4 + step * TAU / 72);
      if (!free(p.x, p.y, 10, 10)) continue;
      fallback ??= p;
      for (const offset of [-20, 20]) {
        const y = p.y + offset;
        if (!free(p.x, y, half, 9)) continue;
        blocked.push({ ...p, w: 10, h: 10 }, { x: p.x, y, w: half, h: 9 });
        return { ...p, labelY: y };
      }
    }
    if (fallback) blocked.push({ ...fallback, w: 10, h: 10 });
    return fallback;
  }

  // Relative labels make midnight and multi-day sessions unambiguous. The inspector gives
  // the exact local timestamps, including the span covered by a folded edit.
  function clock(face, point, radius, range, sweep) {
    const units = [[86400000, 'd'], [3600000, 'h'], [60000, 'm'], [1000, 's'], [1, 'ms']];
    const [unit, suffix] = units.find(([u]) => range >= Number(u) * 4) || units.at(-1);
    const stride = Math.max(1, Math.ceil(range / Number(unit) / 4)) * Number(unit);
    for (let i = 0; i < 16; i++) {
      const a = i * stride * sweep / (4 * Math.max(1, range));
      if (a > sweep || (!range && i)) break;
      const start = point(radius + 14, a), end = point(radius + (i % 4 ? 18 : 22), a);
      svg(face, 'line', { x1: start.x, y1: start.y, x2: end.x, y2: end.y });
      if (i % 4) continue;
      const p = point(radius + 36, a);
      const text = i ? '+' + i * stride / (4 * Number(unit)) + suffix : 'Start';
      svg(face, 'text', { x: p.x, y: p.y + 4 }, text);
    }
  }

  /**
   * @param {HTMLElement} host @param {any} sky @param {OrbitalEdit[]} edits
   * @param {number} page @param {OrbitalEdit | null} picked @param {Function} inspect
   */
  A.drawOrbit = function drawOrbit(host, sky, edits, page, picked, inspect) {
    const rect = host.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const radius = Math.max(60, Math.floor(Math.min(rect.width, rect.height) / 2) - 52);
    const point = (r, a) => at(cx, cy, r, a);
    const model = AUR.orbitLayout.layout(edits, radius, page);
    const { from, to, tracks, sweep } = model;
    const surface = document.createDocumentFragment();
    const face = svg(surface, 'svg', { 'aria-hidden': true, width: innerWidth, height: innerHeight });
    clock(face, point, radius, to - from, sweep);
    const dots = [];
    for (const track of tracks) {
      track.ring = svg(face, 'circle', { cx, cy, r: track.radius });
      for (const marker of track.markers) {
        dots.push({ ...point(track.radius, marker.angle), track, marker });
      }
    }
    const blocked = dots.map(p => ({ x: p.x, y: p.y, w: 14, h: 14 }));
    blocked.push({ x: cx, y: cy, w: 30, h: 30 });
    const planets = [];
    tracks.forEach((track, i) => {
      const p = labelPosition(track, i, point, blocked);
      if (!p) return;
      planets.push({ id: track.id, key: track.key, bucket: track.bucket, x: p.x, y: p.y });
      if (p.labelY == null) return;
      const label = AUR.el('span', 'orbit-folder', track.bucket);
      label.style.left = p.x + 'px';
      label.style.top = p.labelY + 'px';
      label.title = track.bucket;
      surface.append(label);
    });
    sky.place(cx, cy, planets);
    const leader = svg(face, 'path', { class: 'orbit-leader' });
    dots.sort((a, b) => a.marker.from - b.marker.from);
    let active = null;
    function select(dot) {
      if (active) {
        active.button.setAttribute('aria-pressed', 'false');
        active.track.ring.classList.remove('selected');
      }
      active = dot;
      dot.button.setAttribute('aria-pressed', 'true');
      dot.track.ring.classList.add('selected');
      const side = inspect(dot.marker);
      const room = innerHeight - document.querySelector('.orbit-info').getBoundingClientRect().bottom;
      const left = dot.x < cx && room >= 348 * A.uiZoom();
      side.classList.toggle('on-left', left);
      const edge = side.getBoundingClientRect();
      const x = left ? edge.right + 8 : edge.left - 8;
      const elbow = x + (left ? 22 : -22);
      leader.setAttribute('d', 'M' + dot.x + ',' + dot.y + ' L' + elbow + ',' + (edge.top + 9) + ' H' + x);
    }
    function focus(dot) {
      if (!dot) return;
      const last = host.querySelector('button[tabindex="0"]');
      if (last) last.setAttribute('tabindex', '-1');
      dot.button.tabIndex = 0;
      dot.button.focus({ preventScroll: true });
    }
    dots.forEach((dot, i) => {
      const { marker: m, track } = dot;
      const title = track.bucket + ' · ' + AUR.counted(m.count, 'edit') + ' · ' + A.formatHistoryTime(m.from);
      const button = dot.button = AUR.button('orbit-mark', '', () => { focus(dot); select(dot); });
      button.title = title;
      button.setAttribute('aria-label', title);
      button.setAttribute('aria-pressed', 'false');
      button.tabIndex = i ? -1 : 0;
      button.style.left = dot.x + 'px';
      button.style.top = dot.y + 'px';
      button.append(AUR.el('span', m.count > 99 ? 'dense' : '', m.count > 1 ? (m.count > 999 ? '999+' : String(m.count)) : ''));
      button.onkeydown = event => {
        const next = AUR.stepIndex(event.key, i, dots.length, 'both');
        if (next === null) return;
        event.preventDefault();
        const target = dots[next];
        focus(target);
        select(target);
      };
      surface.append(button);
    });
    const wasFocused = host.contains(document.activeElement);
    host.replaceChildren(surface);
    const selected = picked && dots.find(d => d.marker.edits.includes(picked));
    if (selected) {
      select(selected);
      dots[0].button.tabIndex = -1;
      selected.button.tabIndex = 0;
    }
    if (wasFocused) focus(selected || dots[0]);
    return { from, to, folderCount: model.folderCount, page: model.page, pages: model.pages,
      markers: dots.length, selected: Boolean(selected) };
  };
})();
