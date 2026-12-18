// @ts-check
'use strict';

// The ship's log on disk: <state folder>/trail/, one file per UTC day (trail/format.js). Read when
// the Tracker starts, newest day first; a day is written again only once its crumbs or a title in
// it changed, after a forget, when its watched span ended (trail/watched.js) and when the log
// stops, so a save with nothing changed writes no day file. A day the store drops goes from disk,
// with every older day file, as does a day with only spans once older than the days the log keeps.
// A forget is kept in trail/cutoffs.js; the run that uses the folder holds trail/lock.js.
// Security: the folder, and the names the log deletes or sets aside, are as trail/folder.js says;
// the files are read as trail/versioned.js says. Nothing in the folder is read, written or deleted
// before the folder is checked and the lock read back with this run's token, at each load or save
// that goes to the folder.

const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic, tempTarget } = require('../shared/atomic-write');
const { MIN_TIMESTAMP_MS, MAX_CLOCK_SKEW_MS, codeOf } = require('../shared/values');
const { DAY_MS, dayOf, dayStart } = require('./crumbs');
const { FORMAT, VERSION, readDay, fitDay, sessionsByDay } = require('./format');
const { MAX_FILE_BYTES, megabytes, readVersionedJson } = require('./versioned');
const { createWatched } = require('./watched');
const { CUTOFFS_FILE, createCutoffs } = require('./cutoffs');
const { createTrailFolder, dayName } = require('./folder');
const { LOCK_NOTICES, REFRESH_MS, createTrailLock } = require('./lock');

/**
 * @import { TrailSession, WaitCrumb } from '../../types/trail'
 * @import { ForgottenProject } from '../../types/live-model'
 * @import { TrailStore } from './store'
 */

// What the load reads at most, newest day first; older day files are left as they are. The log's
// 40,000 crumbs take about a quarter of it.
const LOAD_BYTES = 16 * 1024 * 1024;
const KEPT = {
  'too-big': `a day file over ${megabytes(MAX_FILE_BYTES)} is kept as it is`,
  'not-file': 'something other than a file in a day file\'s place is left as it is',
  newer: 'a day file from a later version is kept as it is',
};

/**
 * @param {string} dir
 * @param {{ forgotten: () => Record<string, ForgottenProject>, log: (message: string) => void,
 *   notice?: (message: string) => void, fsImpl?: typeof fs, loadBytes?: number,
 *   pid?: number, alive?: (pid: number) => boolean, uptime?: () => number }} options
 *   `notice`: what the viewer should see, where `log` is the console's; `pid`, `alive`, `uptime`: trail/lock.js's.
 */
function createTrailDisk(dir, { forgotten, log, notice = log, fsImpl = fs, loadBytes = LOAD_BYTES, pid, alive, uptime }) {
  /** @type {Set<string>} days to write */
  const dirty = new Set();
  /** @type {Set<string>} days whose file is never written over */
  const held = new Set();
  /** @type {Set<string>} the held days left unread past the load's budget */
  const overBudget = new Set();
  /** @type {Set<string>} days whose file is dated after tomorrow: read once their day comes, written after */
  const future = new Set();
  /** @type {Set<string>} days whose file could not be read yet: tried at each save, not written till then */
  const unread = new Set();
  /** @type {Set<string>} days a forget changed, or its save had to write or read in, not yet written */
  const forgetting = new Set();
  /** @type {Set<string>} days with only spans, older than the days the log keeps: deleted at the next save */
  const stale = new Set();
  const cutoffs = createCutoffs(dir, { fsImpl });
  const watched = createWatched();
  const folder = createTrailFolder(dir, { fsImpl, log, notice });
  const lock = createTrailLock(dir, { folder, fsImpl, pid, alive, uptime });
  /** @type {'pending' | 'ready' | 'off'} */
  let state = 'pending';
  // Day files up to this day go at the next write: the store dropped this day.
  let sweepThrough = '';
  // When this run last read its token in the lock.
  let touched = -Infinity;
  /** @type {string} what the lock last answered that the viewer was told */
  let told = '';
  /** @type {{ ids: Set<string>, now: number } | null} a forget that reads the folder first, while it does */
  let firstRead = null;

  /** @param {string} day YYYY-MM-DD, from dayOf or a name DAY_FILE matched; never an id */
  const fileOf = (day) => path.join(dir, `${day}.json`);
  /** @param {TrailStore} store @param {number} now */
  const firstKept = (store, now) => dayOf(now - (store.limits.days - 1) * DAY_MS);

  /** @param {string} why */
  function off(why) {
    state = 'off';
    log(`${why}; the log stays in memory`);
  }

  /**
   * Security: the folder checked (folder.js), made when there is none, and the lock read back with
   * this run's token; a run that took over a killed run's lock ends that run's span.
   * @param {TrailStore} store @param {number} now
   */
  function open(store, now) {
    const found = folder.check();
    if (found === 'other') off('the trail folder is not a plain folder');
    else if (typeof found === 'object') log(`the trail folder could not be checked (${found.code}); the log is not saved until it can`);
    if (found !== 'folder' && found !== 'absent') return false;
    if (found === 'absent') {
      try {
        fsImpl.mkdirSync(dir, { recursive: true });
      } catch (error) {
        log(`the trail folder could not be made (${codeOf(error)}); the log is not read or saved until it can be`);
        return false;
      }
    }
    const start = watched.start();
    if (start === null) return false;
    // 'waiting': the lock may yet prove left behind, so the next save asks again (trail/lock.js).
    const taken = lock.take(now, start);
    if (taken === 'busy' || taken === 'other') state = 'off';
    if (typeof taken === 'object') log(`the log's lock could not be taken (${taken.code}); the log is not read or saved until it can`);
    else if (taken !== 'held' && told !== taken) notice(LOCK_NOTICES[(told = taken)]);
    if (taken !== 'held') return false;
    touched = now;
    const span = lock.left();
    if (span && span[0] >= MIN_TIMESTAMP_MS && span[0] <= span[1] && span[1] <= now + MAX_CLOCK_SKEW_MS) {
      for (const day of watched.close(span[0], span[1], dayStart(firstKept(store, now)))) dirty.add(day);
    }
    return true;
  }

  /** A crumb at `ts` was added, changed or dropped. @param {number} ts */
  function touch(ts) {
    const day = dayOf(ts);
    if (day) dirty.add(day);
  }

  /** @param {string} project */
  function forgottenAt(project) {
    const record = forgotten()[project];
    return Math.max(record ? record.at : -Infinity, cutoffs.of(project));
  }

  /**
   * @param {TrailStore} store
   * @param {string} day
   * @param {number} latest
   * @param {WaitCrumb[]} open the waits a run left open, to close once every day is read
   * @returns {{ bytes: number, entries: number, ok?: true }}
   */
  function readFile(store, day, latest, open) {
    const read = readVersionedJson(fileOf(day), FORMAT, VERSION, fsImpl);
    if (read.state === 'failed') {
      unread.add(day);
      log(`a day file could not be read (${read.code}); its day is not written until it is`);
      return { bytes: 0, entries: 0 };
    }
    unread.delete(day);
    if (read.state === 'absent') return { bytes: 0, entries: 0 };
    if (read.state !== 'ok' && read.state !== 'unreadable') {
      held.add(day);
      log(KEPT[read.state]);
      return { bytes: 'bytes' in read ? read.bytes : 0, entries: 0 };
    }
    const result = read.state === 'ok' ? readDay(read.value, day, latest) : null;
    if (!result || result.state === 'unreadable') {
      if (folder.setAsideDay(day) === 'kept') held.add(day);
      return { bytes: read.bytes, entries: 0 };
    }
    watched.add(day, result.watched);
    // A title the read did not keep goes from the file at the next save, whatever the log records.
    if (result.refused) dirty.add(day);
    let entries = 0, clean = true;
    for (const saved of result.sessions) {
      const gone = forgottenAt(saved.project);
      const crumbs = saved.crumbs.filter((crumb) => crumb.ts > gone);
      if (crumbs.length < saved.crumbs.length) { dirty.add(day); clean = false; }
      // Security: a forget that reads the folder first took these, so its project has crumbs on disk; the
      // day is dirty, and the forget's if its write fails.
      if (crumbs.length < saved.crumbs.length && firstRead?.ids.has(saved.project)) cutoffs.forget(saved.project, firstRead.now);
      for (const crumb of crumbs) if (crumb.kind === 'wait' && crumb.until === null) open.push(crumb);
      // A session with a crumb left in the file: a title that is not its own now (none, at level 1) has
      // the day written again at the next save. With none left: only a title the log no longer keeps.
      if (store.restore({ ...saved, crumbs })) dirty.add(day);
      entries += crumbs.length;
    }
    if (clean) forgetting.delete(day); // read in with no forgotten crumb: not a forget's day (forgetProjects)
    return { bytes: read.bytes, entries, ok: true };
  }

  /**
   * Reads the days in order, then ends the waits they left open where their runs ended. With a
   * budget, the load's, it stops once the store holds as many days with crumbs as it keeps or the
   * budget is read.
   * @param {TrailStore} store @param {string[]} days @param {number} now @param {number | null} [budget]
   */
  function readDays(store, days, now, budget = null) {
    const kept = firstKept(store, now);
    /** @type {WaitCrumb[]} */
    const open = [];
    let bytes = 0;
    let withEntries = 0;
    for (const [i, day] of days.entries()) {
      if (budget !== null && withEntries >= store.limits.days) {
        dropped(day);
        break;
      }
      if (budget !== null && bytes >= budget) {
        for (const older of days.slice(i)) { held.add(older); overBudget.add(older); }
        log(`the log read its newest ${megabytes(LOAD_BYTES)} of day files; older ones are left as they are`);
        break;
      }
      const read = readFile(store, day, now + MAX_CLOCK_SKEW_MS, open);
      bytes += read.bytes;
      if (read.entries) withEntries++;
      else if (read.ok && day < kept) {
        stale.add(day);
        dirty.delete(day);
        forgetting.delete(day);
      }
    }
    for (const crumb of open) crumb.until = watched.closeAt(crumb.ts);
  }

  /** @param {string | null} day the newest day the store dropped */
  function dropped(day) {
    if (day && day > sweepThrough) sweepThrough = day;
  }

  /** A cutoff older than every day file kept filters nothing any more. @param {string[]} days @param {number} now */
  function prune(days, now) {
    cutoffs.prune(dayStart(days.sort()[0] ?? dayOf(now)));
  }

  /**
   * Reads the day files into the store, newest first, until it holds as many days as it keeps or
   * the load has read its budget; then the store's limits apply once.
   * @param {TrailStore} store
   * @param {number} now
   */
  function load(store, now) {
    watched.begin(now);
    // The folder is made now, so this run holds the lock from the start; failing that, the next save loads.
    if (!open(store, now)) return;
    // Security: no day is read before the forgets that filter it.
    const cutoffsRead = cutoffs.read();
    if (cutoffsRead.state === 'pending') {
      return log(`the log's forget record could not be read (${cutoffsRead.code}); the log is not read or saved until it can`);
    }
    if (cutoffsRead.state === 'refused' && cutoffsRead.why !== 'unreadable') {
      return off(`the log's forget record is ${cutoffsRead.why} and is left as it is`);
    }
    let names;
    try {
      names = fsImpl.readdirSync(dir);
    } catch (error) {
      return off(`the trail folder could not be listed (${codeOf(error)})`);
    }
    // Security: a forget record it cannot read: every day file is set aside, then the record (trail/folder.js).
    const startedOver = cutoffsRead.state === 'refused';
    const code = startedOver ? folder.startOver(names) : null;
    if (code) return off(`the log's forget record is unreadable and could not be set aside with its day files (${code})`);
    state = 'ready';
    /** @type {string[]} */
    const days = [];
    for (const name of names) {
      const target = tempTarget(name);
      const targetDay = target && dayName(target);
      if (target === CUTOFFS_FILE || (targetDay && !targetDay[2])) folder.remove(name);
      const match = dayName(name);
      if (!match || match[2] || startedOver) continue;
      // Security: a day after tomorrow is not read now, so its file is not written over before its day comes.
      if (dayStart(match[1]) <= now + MAX_CLOCK_SKEW_MS) days.push(match[1]);
      else future.add(match[1]);
    }
    readDays(store, days.sort().reverse(), now, loadBytes);
    dropped(store.retain());
    // Security: against every day file found; the sweep prunes again once the days it drops are gone.
    prune(days, now);
  }

  /** @param {number} now */
  function sweep(now) {
    let names;
    try { names = fsImpl.readdirSync(dir); } catch (error) {
      return log(`the trail folder could not be listed (${codeOf(error)}); dropped days go at a later save`);
    }
    let failed = false;
    /** @type {string[]} */
    const left = [];
    for (const name of names) {
      const match = dayName(name);
      // A set-aside copy is never read: one that stays holds no cutoff back.
      if (match && match[1] <= sweepThrough) failed = (!folder.remove(name) && !match[2]) || failed;
      else if (match && !match[2]) left.push(match[1]);
    }
    for (const set of [dirty, unread, forgetting]) for (const day of [...set]) if (day <= sweepThrough) set.delete(day);
    // Security: a file a delete left keeps the cutoffs that filter it, and is tried again at the next save.
    if (failed) return;
    sweepThrough = '';
    prune(left, now);
  }

  /**
   * Writes the days that changed. `final`: the run stops, and its span ends now.
   * @param {TrailStore} store
   * @param {number} now
   * @param {boolean} [final]
   */
  function save(store, now, final = false) {
    try {
      write(store, now, final);
    } finally {
      if (final) lock.release();
    }
  }

  /** @param {TrailStore} store @param {number} now @param {boolean} final */
  function write(store, now, final) {
    if (state === 'pending') load(store, now);
    for (const day of watched.tick(now, final)) dirty.add(day);
    for (const day of [...future]) {
      if (day > dayOf(now)) continue;
      future.delete(day);
      unread.add(day);
      log('a day file dated ahead of the clock is read now that its day has come');
    }
    /** @type {boolean | undefined} once a save */
    let answer;
    const ready = () => (answer ??= state === 'ready' && open(store, now));
    if (unread.size && ready()) readDays(store, [...unread], now);
    dropped(store.retain());
    if (state !== 'ready') return;
    const due = final || sweepThrough || stale.size || cutoffs.changed || [...dirty].some((day) => !future.has(day)) ||
      Math.abs(now - touched) >= REFRESH_MS; // a run killed ends its span no further back
    if (!due || !ready()) return;
    if (sweepThrough) sweep(now);
    for (const day of [...stale]) if (folder.remove(`${day}.json`)) stale.delete(day);
    // Security: the forget record first, so a day the forget changed that fails to write reads back without the project.
    let capped = false;
    try { cutoffs.save(); } catch (error) {
      log(`the log's forget record could not be saved (${codeOf(error)})`);
      capped = codeOf(error) === 'EFBIG';
    }
    const byDay = sessionsByDay(store, dirty);
    for (const day of [...dirty]) {
      if (unread.has(day) || future.has(day)) continue;
      if (held.has(day)) {
        dirty.delete(day);
        forgetting.delete(day);
        continue;
      }
      const { spans, end } = watched.of(day);
      const { text, empty } = fitDay(store, day, spans, byDay.get(day) || [], log);
      try {
        if (empty) folder.unlinkPlain(`${day}.json`);
        else writeFileAtomic(fileOf(day), text, { fsImpl });
        dirty.delete(day);
        forgetting.delete(day);
        watched.wrote(day, end);
      } catch (error) {
        log(`a day of the log could not be saved (${codeOf(error)})`);
      }
    }
    // Security: past the cap, a day the log could not read, left past the load's budget, or the forget's and not written
    // is set aside now, not left to a stop a kill skips; one that cannot be goes at the stop, but for one past the budget.
    // With no forget record saved, a forgotten project's crumbs must not outlive the run in a day the log could not read
    // (deleted) or the forget's and still not written (set aside, or deleted if that fails).
    const unwritten = [...forgetting].filter((day) => dirty.has(day) && !future.has(day));
    const gone = capped ? folder.setAsideCapped([...unread, ...overBudget, ...unwritten]) : [];
    for (const day of gone) for (const set of [held, overBudget, unread]) set.delete(day);
    if (final && cutoffs.unsaved) for (const day of unread) folder.remove(`${day}.json`);
    if (final && cutoffs.unsaved) for (const day of unwritten) if (folder.setAsideDay(day) === 'kept') folder.remove(`${day}.json`);
  }

  /**
   * Forgets the projects in one save: each day they have crumbs in, and the forget record, written once.
   * @param {TrailStore} store @param {Iterable<string>} projectIds @param {number} now
   */
  function forgetProjects(store, projectIds, now) {
    const ids = new Set(projectIds);
    if (state === 'pending') firstRead = { ids, now };
    // Security: a load that throws still leaves the projects out of the store, with a cutoff for the days it did not reach.
    try { if (firstRead) load(store, now); } catch (error) { for (const id of ids) { store.forgetProject(id); cutoffs.forget(id, now, false); } throw error; } finally { firstRead = null; }
    // Security: a cutoff only for a project that can have crumbs on disk, so ids no day file holds (a
    // backup's, say) never fill the record: one with crumbs in the store or the read took, or any while a
    // day the store lacks is left (unread, held, dropped not deleted) or none is read yet, or once the save
    // could not write a day, which may hold crumbs the store dropped. A day dated ahead needs none.
    const anyOnDisk = state !== 'ready' || unread.size + held.size > 0 || sweepThrough !== '';
    for (const trail of store.list()) {
      if (!ids.has(trail.project)) continue;
      cutoffs.forget(trail.project, now);
      for (const day of trail.crumbs.map((crumb) => dayOf(crumb.ts))) if (day) forgetting.add(day);
    }
    for (const projectId of ids) { store.forgetProject(projectId); if (anyOnDisk) cutoffs.forget(projectId, now, false); }
    // Security: a day to write or read in is the forget's, whatever else is on disk, so the save past the cap
    // sets it aside should its write fail (write); the store keeps its crumbs.
    for (const day of [...dirty, ...unread]) if (!future.has(day)) forgetting.add(day);
    save(store, now);
    const left = [...dirty].filter((day) => !future.has(day));
    if (!anyOnDisk && left.length) { for (const projectId of ids) cutoffs.forget(projectId, now, false); save(store, now); }
  }

  return { touch, load, save, forgetProjects };
}

module.exports = { MAX_FILE_BYTES, createTrailDisk };
