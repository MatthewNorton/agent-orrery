// @ts-check
// One absence. Count the tracker's verified edits, never the matching feed or log rows.
'use strict';

/** @import { AUEvent, Ship } from '../../../types/contract' */
(function () {
  const A = window.AUR.app;
  if (!A) throw new Error('app/state.js must load before app/away/activity.js');
  const S = A.state;
  const MAX_PROJECTS = 64, MAX_AGENTS = 256, MAX_FILES = 4096;
  /** @typedef {{id: string, last: number, edits: number, done: number, files: Set<string>, names: Map<string, string>}} Work */

  /** @param {number} from */
  A.beginAway = function beginAway(from) {
    /** @type {Map<string, Work>} */
    const work = new Map();
    const agents = new Set();
    let files = 0, limited = false;
    let firstEdit = Infinity;

    /** @param {string} id @param {number} ts @param {number} now */
    function rowFor(id, ts, now) {
      if (!Number.isFinite(ts) || ts <= from || ts > now || !S.store.projects.has(id)) return null;
      let row = work.get(id);
      if (!row) {
        if (work.size >= MAX_PROJECTS) {
          limited = true;
          return null;
        }
        row = { id, last: ts, edits: 0, done: 0, files: new Set(), names: new Map() };
        work.set(id, row);
      }
      row.last = Math.max(row.last, ts);
      return row;
    }

    /** @param {Work} row @param {string} id @param {Ship} [ship] */
    function agent(row, id, ship) {
      if (!agents.has(id) && agents.size >= MAX_AGENTS) {
        limited = true;
        return;
      }
      agents.add(id);
      if (ship?.project === row.id && row.names.size < 3) row.names.set(id, ship.name);
    }

    // Called once per accepted sequence number, before the store replaces the previous ship.
    /** @param {AUEvent} ev */
    function observe(ev) {
      if (ev.type === 'ship-updated') {
        const ship = ev.ship;
        if (ship.attention !== 'done' || ship.turnOutcome === 'aborted' ||
            S.store.ships.get(ship.id)?.attention === 'done') return;
        const row = rowFor(ship.project, ship.attentionSince, Date.now());
        if (!row) return;
        agent(row, ship.id, ship);
        row.done++;
        return;
      }
      if (ev.type !== 'build' && ev.type !== 'activity') return;
      const row = rowFor(ev.project, ev.ts, Date.now());
      if (!row) return;
      agent(row, ev.shipId, S.store.ships.get(ev.shipId));
      if (ev.type !== 'build') return;
      firstEdit = Math.min(firstEdit, ev.ts);
      row.edits++;
      // Keep only bounded project-relative identities until return. Match main's Windows folding.
      if (!ev.file || ev.file.length > 512) {
        limited = true;
        return;
      }
      const path = S.store.projects.get(ev.project).path;
      const file = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? ev.file.replaceAll('/', '\\').toLowerCase() : ev.file;
      if (!row.files.has(file)) {
        if (files >= MAX_FILES) limited = true;
        else {
          row.files.add(file);
          files++;
        }
      }
    }

    // With the renderer closed there was no event stream. Project times are evidence of
    // activity, but cumulative project totals cannot tell how many edits fell in the gap.
    /** @param {number} until @param {boolean} [reopened] */
    function finish(until, reopened = false) {
      if (reopened) {
        for (const p of S.store.projects.values()) rowFor(p.id, p.lastActivity, until);
      }
      const rows = [...work.values()].sort((a, b) => b.last - a.last).map((row) => ({
        id: row.id, last: row.last, edits: row.edits, files: row.files.size, done: row.done,
        names: [...row.names.values()],
      }));
      let edits = 0, done = 0;
      for (const row of rows) {
        edits += row.edits;
        done += row.done;
      }
      return { from, until, reopened, rows, edits, files, done, agents: agents.size, firstEdit, limited };
    }

    return { from, observe, finish };
  };
})();
