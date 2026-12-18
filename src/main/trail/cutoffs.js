// @ts-check
'use strict';

// The ship's log's own record of forgets, <trail folder>/forgotten.json: the id of each forgotten
// project that could have crumbs on disk (trail/disk.js says when), and when it was forgotten. The
// state file's record is lifted once the project comes back; this one is not, so a day file a
// forget could not rewrite never reads the project's older crumbs back. A cutoff goes once no day
// file kept is as old as it.
// Security: read as trail/versioned.js says; one that is a link, over the cap or from a later
// version is left as it is (an unreadable one is set aside by trail/disk.js). Written by temp file
// and rename, synced to disk before the rename (shared/atomic-write.js), and never over the cap.

const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../shared/atomic-write');
const { validProjectId } = require('../shared/ids');
const { MIN_TIMESTAMP_MS } = require('../shared/values');
const { plainObject } = require('../transcripts/fields');
const { time } = require('./crumbs');
const { MAX_FILE_BYTES, megabytes, readVersionedJson } = require('./versioned');

const CUTOFFS_FILE = 'forgotten.json';
const FORMAT = 'agent-orrery-trail-forgotten';
const VERSION = 1;

/**
 * @typedef {{ state: 'ready' } | { state: 'pending', code: string } | { state: 'refused', why: string }} CutoffsRead
 */

/**
 * @param {string} dir the trail folder
 * @param {{ fsImpl?: typeof fs }} [options]
 */
function createCutoffs(dir, { fsImpl = fs } = {}) {
  /** @type {Map<string, number>} project id -> forgotten at */
  const cutoffs = new Map();
  /** @type {Set<string>} the ids this run keeps only in case a day file holds them, not yet in the file */
  const unsure = new Set();
  // The cutoffs differ from the file; a forget of this run is not in it yet.
  let changed = false;
  let unsaved = false;

  /** @param {string} id @param {number} at */
  const raise = (id, at) => { if (!(cutoffs.get(id) >= at)) cutoffs.set(id, at); };

  /**
   * Reads the file into the cutoffs this run holds. Pending: it could not be read now. Refused:
   * not a plain file, over 4 MB, from a later version, or not one the log wrote.
   * @returns {CutoffsRead}
   */
  function read() {
    const result = readVersionedJson(path.join(dir, CUTOFFS_FILE), FORMAT, VERSION, fsImpl);
    switch (result.state) {
      case 'failed': return { state: 'pending', code: result.code };
      case 'absent': return { state: 'ready' };
      case 'not-file': return { state: 'refused', why: 'not a plain file' };
      case 'too-big': return { state: 'refused', why: `over ${megabytes(MAX_FILE_BYTES)}` };
      case 'newer': return { state: 'refused', why: 'from a later version' };
      case 'unreadable': return { state: 'refused', why: 'unreadable' };
      default: break;
    }
    const { projects } = result.value;
    const entries = plainObject(projects) ? Object.entries(projects) : null;
    if (!entries || !entries.every(([id, at]) => validProjectId(id) && time(at, MIN_TIMESTAMP_MS, Number.MAX_SAFE_INTEGER) === at)) {
      return { state: 'refused', why: 'unreadable' };
    }
    for (const [id, at] of entries) {
      unsure.delete(id);
      raise(id, /** @type {number} */ (at));
    }
    return { state: 'ready' };
  }

  return {
    read,
    /**
     * Security: only an id and a time read() takes back: a clock before 2000 forgets from 2000.
     * @param {string} id @param {number} at
     * @param {boolean} [sure] false: the project is kept only in case a day file holds it (trail/disk.js)
     */
    forget(id, at, sure = true) {
      if (!validProjectId(id)) return;
      if (sure) unsure.delete(id);
      else if (!cutoffs.has(id)) unsure.add(id);
      raise(id, Math.min(Math.max(Math.round(at), MIN_TIMESTAMP_MS), Number.MAX_SAFE_INTEGER));
      changed = true;
      unsaved = true;
    },
    /** @param {string} id @returns {number} */
    of: (id) => cutoffs.get(id) ?? -Infinity,
    /** Drops the cutoffs older than `before`, the first moment of the oldest day file kept. @param {number} before */
    prune(before) {
      for (const [id, at] of cutoffs) {
        if (at >= before) continue;
        cutoffs.delete(id);
        unsure.delete(id);
        changed = true;
      }
    },
    /**
     * Writes the file once it changed; throws what the write throws, and EFBIG when the record would
     * be over the cap.
     */
    save() {
      if (!changed) return;
      const textOf = (entries) => JSON.stringify({ format: FORMAT, version: VERSION, projects: Object.fromEntries(entries) });
      const efbig = () => Object.assign(new Error('the forget record is over its cap'), { code: 'EFBIG' });
      // Security: never a record read() refuses, which would keep the log off from the next run on. Past
      // the cap, only the cutoffs the log is sure of are written; the unsure ones stay unsaved, as when the
      // write fails (trail/disk.js), and the record is not tried again until it changes.
      let text = textOf(cutoffs);
      const whole = Buffer.byteLength(text) <= MAX_FILE_BYTES;
      if (!whole) text = textOf([...cutoffs].filter(([id]) => !unsure.has(id)));
      if (Buffer.byteLength(text) > MAX_FILE_BYTES) {
        changed = false;
        throw efbig();
      }
      writeFileAtomic(path.join(dir, CUTOFFS_FILE), text, { fsImpl, sync: true });
      changed = false;
      unsaved = !whole;
      if (!whole) throw efbig();
      unsure.clear();
    },
    get changed() { return changed; },
    /** A forget of this run is not in the file yet. */
    get unsaved() { return unsaved; },
  };
}

module.exports = { CUTOFFS_FILE, FORMAT, VERSION, createCutoffs };
