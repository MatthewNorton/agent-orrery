// @ts-check
'use strict';

// The ship's log's hold on its folder, trail/trail.lock: the one run that reads and writes the day
// files. Two copies of the app on one userData folder would otherwise write over each other's days
// and forget record, and one's load would delete the temp files the other is writing. The lock
// holds the run's process id, a token of its own and when the run's watched span began; its change
// time is when the run last went to its folder (trail/disk.js), so a run that takes over the lock
// of a run that was killed can end that run's span where it last saved.
// A run holds the lock only while the lock holds its token: each load and save reads it first, and
// one that held it and finds another's token there stops saving. A run that finds a lock held
// before it ever held one waits: it looks again at each save, and takes the lock over only if it
// is still as first found (its text and its change time) once it is abandoned; a lock that moved
// on, was given up or was replaced meanwhile is a running copy's, and the run stops looking, so it
// never reads the days a running copy wrote while both ran. A lock is abandoned, and taken over, when its
// process is gone, when its process id is this process's own (an id the system gave again: this
// run does not hold it), when it last changed before the system started or over 15 minutes ago (a
// run moves it on every 5: a process with its id now is another program), or when it has no owner
// in it a minute after it was made (a power loss between making it and writing it).
// Security: it is read as trail/folder.js and shared/plain-file.js say, made exclusively and never
// through a link in its place, and deleted through folder.js.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { readPlainFile } = require('../shared/plain-file');
const { codeOf } = require('../shared/values');

/** @import { TrailFolder } from './folder' */

const LOCK_FILE = 'trail.lock';
const MAX_BYTES = 256;
const UNWRITTEN_MS = 60 * 1000;
// The run that holds the lock moves its change time on at least this often (trail/disk.js); a lock
// left three times as long has no run behind it, whatever process has its id now.
const REFRESH_MS = 5 * 60 * 1000;
const QUIET_MS = 3 * REFRESH_MS;
// A lock that last changed this long before the system started is the last boot's.
const BOOT_MARGIN_MS = 60 * 1000;
// The process id, the run's own token, and when its watched span began.
const OWNER = /^([1-9]\d{0,9}) ([0-9a-f]{32}) (\d{1,16})$/;

// What the viewer is told when the lock is not this run's, by what `take` answered (trail/disk.js passes it on).
const NOT_SAVED = 'The ship\'s log is not saved in this run: another copy of the app used its lock while this one ran, or ' +
  'something else is in the lock\'s place. This run\'s log stays in memory until the app closes.';
const LOCK_NOTICES = {
  waiting: 'The ship\'s log found its lock held: another copy of the app is running, or one left the lock behind. This run\'s ' +
    'log is not saved while that is unknown; a lock left behind is taken over within 15 minutes, and the log is saved from then.',
  busy: NOT_SAVED,
  other: NOT_SAVED,
};

/** Whether a process runs: signal 0 tests for it, and EPERM is a process of another user. @param {number} pid */
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === 'EPERM';
  }
}

/**
 * @param {string} dir the trail folder
 * @param {{ folder: TrailFolder, fsImpl?: typeof fs, pid?: number, alive?: (pid: number) => boolean,
 *   uptime?: () => number }} options `uptime`: the system's, in seconds
 */
function createTrailLock(dir, { folder, fsImpl = fs, pid = process.pid, alive = processAlive, uptime = os.uptime }) {
  const file = path.join(dir, LOCK_FILE);
  const token = crypto.randomBytes(16).toString('hex');
  let everHeld = false;
  /** @type {{ text: string | null, changed: number } | null} the lock found held before this run ever held one */
  let met = null;
  /** @type {[number, number] | null} the span of the abandoned lock this run took over, till read */
  let left = null;

  /**
   * Whether a lock another run left may be taken over.
   * @param {RegExpExecArray | null} owner @param {number} changed its change time @param {number} now
   */
  function abandoned(owner, changed, now) {
    if (changed < now - uptime() * 1000 - BOOT_MARGIN_MS) return true;
    if (owner) return Number(owner[1]) === pid || changed < now - QUIET_MS || !alive(Number(owner[1]));
    return Math.abs(now - changed) > UNWRITTEN_MS;
  }

  /**
   * Makes the lock, exclusively; a write that fails takes the file it made with it.
   * @param {number} start @returns {boolean} false when a file is already in its place
   */
  function make(start) {
    let fd;
    try {
      fd = fsImpl.openSync(file, 'wx');
    } catch (error) {
      if (codeOf(error) === 'EEXIST') return false;
      throw error;
    }
    try {
      // All of it or a throw: one write call may stop short on a full disk with no error.
      fsImpl.writeFileSync(fd, `${pid} ${token} ${start}`, 'utf8');
    } catch (error) {
      fsImpl.closeSync(fd);
      folder.unlinkPlain(LOCK_FILE);
      throw error;
    }
    fsImpl.closeSync(fd);
    return true;
  }

  /**
   * Holds the lock for this run at `now`, for its span from `start`: 'busy' when a running copy
   * holds it, or this run held it and another's token is there now; 'waiting' when it was found held
   * and may yet prove left behind (ask again at the next save); 'other' when something but a file
   * is in its place; a code when it could not be read or made now.
   * @param {number} now @param {number} start
   * @returns {'held' | 'busy' | 'waiting' | 'other' | { code: string }}
   */
  function take(now, start) {
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const found = readPlainFile(file, MAX_BYTES, fsImpl);
        if ('code' in found) return { code: found.code };
        if (!('text' in found) && found.reason === 'not-file') return 'other';
        if (!('text' in found) && found.reason === 'absent') {
          // The lock this run waited on was given up: a running copy held it.
          if (met) return 'busy';
          make(start);
          continue;
        }
        const text = 'text' in found ? found.text : null;
        const owner = text === null ? null : OWNER.exec(text);
        if (owner && owner[2] === token) {
          if (Number(owner[3]) === start) {
            // Its change time is when this run last went to its folder.
            fsImpl.lutimesSync(file, now / 1000, now / 1000);
            everHeld = true;
            return 'held';
          }
          // A new span: made again with its start.
          folder.unlinkPlain(LOCK_FILE);
          continue;
        }
        const changed = Math.round(fsImpl.lstatSync(file).mtimeMs);
        if (everHeld || (met && (met.text !== text || met.changed !== changed))) return 'busy';
        if (!abandoned(owner, changed, now)) {
          met = { text, changed };
          return 'waiting';
        }
        met = null;
        left = owner ? [Number(owner[3]), changed] : null;
        folder.unlinkPlain(LOCK_FILE);
      }
      return 'busy';
    } catch (error) {
      return { code: codeOf(error) };
    }
  }

  /** Gives the lock up when it still holds this run's token. */
  function release() {
    const found = readPlainFile(file, MAX_BYTES, fsImpl);
    if (!('text' in found) || OWNER.exec(found.text)?.[2] !== token) return;
    try {
      folder.unlinkPlain(LOCK_FILE);
    } catch { /* a lock left behind is the next run's to take over */ }
  }

  return {
    take,
    release,
    /** The span the abandoned lock this run took over held, [start, last change], once. */
    left() {
      const span = left;
      left = null;
      return span;
    },
  };
}

module.exports = { LOCK_FILE, LOCK_NOTICES, REFRESH_MS, createTrailLock };
