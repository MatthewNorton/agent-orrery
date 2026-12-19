// @ts-check
// One clock for all folders of a session, including those on other pages.
'use strict';

/** @import { OrbitalEdit } from '../types/contract' */
(function (root) {
  const SPACING = 28; // center to center, in CSS pixels, including the pointer targets
  const INNER = 56; // keep the innermost track clear of the sun

  // Compare chords: an arc of SPACING pixels would still overlap on the inner rings.
  const clearance = (radius) => 2 * Math.asin(SPACING / (2 * radius));

  /** @param {OrbitalEdit[]} edits */
  function markersFor(edits, radius, start, scale) {
    const gap = clearance(radius);
    const markers = [];
    for (const edit of edits) {
      const angle = (edit.ts - start) * scale;
      const last = markers.at(-1);
      if (!last || angle - last.angle >= gap) {
        markers.push({ angle, from: edit.ts, to: edit.until, count: edit.count, edits: [edit] });
      } else {
        // A group moves only clockwise as it grows. Its earlier neighbor stays clear
        // and only the last group ever needs a distance check.
        last.angle = (last.from - start + (edit.ts - last.from) / 2) * scale;
        last.to = Math.max(last.to, edit.until);
        last.count += edit.count;
        last.edits.push(edit);
      }
    }
    return markers;
  }

  /**
   * Noon is zero. Reserve a gap at the seam so the last edit stays distinguishable
   * from the first even when they share the smallest ring.
   * @param {OrbitalEdit[]} edits
   * @param {number} radius Outer track radius in CSS pixels.
   */
  function layout(edits, radius, page = 0) {
    /** @type {Map<string, {id: string, key: string | null, bucket: string, count: number, edits: OrbitalEdit[]}>} */
    const folders = new Map();
    let from = Infinity, to = -Infinity;
    for (const edit of edits) {
      from = Math.min(from, edit.ts);
      to = Math.max(to, edit.until);
      // Match Ship's Log. Case-sensitive folders under a Windows path can share a key.
      const id = JSON.stringify([edit.key, edit.bucket]);
      if (!folders.has(id)) folders.set(id, { id, key: edit.key, bucket: edit.bucket, count: 0, edits: [] });
      const folder = folders.get(id);
      folder.count += edit.count;
      folder.edits.push(edit);
    }
    if (!folders.size) from = to = 0;

    // Give the busiest folders the most circumference. Sort only visible records.
    const ordered = [...folders.values()].sort((a, b) => b.count - a.count);
    const capacity = Math.max(1, 1 + Math.floor((radius - INNER) / SPACING));
    const pages = Math.max(1, Math.ceil(ordered.length / capacity));
    page = Math.max(0, Math.min(pages - 1, Math.trunc(page)));
    const rings = Math.min(ordered.length, capacity);
    const inner = Math.min(radius, Math.max(INNER, radius / Math.max(1, rings)));
    const step = (radius - inner) / Math.max(1, rings - 1);
    const sweep = 2 * Math.PI - clearance(inner);
    const scale = sweep / Math.max(1, to - from);
    const tracks = ordered.slice(page * capacity, (page + 1) * capacity).map((folder, i) => {
      const r = radius - i * step;
      const sorted = folder.edits.sort((a, b) => a.ts - b.ts);
      return { id: folder.id, key: folder.key, bucket: folder.bucket, radius: r, markers: markersFor(sorted, r, from, scale) };
    });
    const folderCount = ordered.filter(folder => folder.key !== null).length;
    return { from, to, sweep, pages, page, tracks, folderCount };
  }

  if (typeof module === 'object' && module.exports) module.exports = { layout };
  else root.AUR.orbitLayout = { layout };
})(globalThis);
