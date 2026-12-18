'use strict';

// Shared pieces of the ship's log tests (test/trail-*.test.js).

const fs = require('node:fs');
const { SEC, MIN, T0 } = require('./transcripts');
const { createTrailStore } = require('../../src/main/trail/store');
const { createTrailDisk } = require('../../src/main/trail/disk');
const { FORMAT, VERSION } = require('../../src/main/trail/format');
const cutoffs = require('../../src/main/trail/cutoffs');
const { LOCK_FILE } = require('../../src/main/trail/lock');

const DAY = 24 * 60 * MIN;
const TODAY = '2026-07-21'; // T0's UTC day

const ref = (session = 's-1', project = 'orion-api', provider = 'claude') => ({ provider, project, session, kind: 'main', parent: null });
const sessionOf = (crumbs, session = 's-1', project = 'orion-api') => ({
  ...ref(session, project), model: null, alias: 'Claude-1', dropped: 0, crumbs,
});
// A crumb as kind, time from T0, and what sets it apart.
const brief = (crumb) => [crumb.kind, crumb.ts - T0, crumb.file ?? crumb.outcome ?? crumb.reason ?? crumb.state ?? crumb.resumed ?? null];
const edit = (ts, file, isNew = false) => ({ ts, file, bucket: file.split('/')[0], key: file.split('/')[0], isNew });
const dayOfTs = (ts) => new Date(ts).toISOString().slice(0, 10);

// Day files (src/main/trail/disk.js and format.js).
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const at = (day, hour, minute = 0) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`);
const end = (ts, outcome = 'done') => ({ ts, kind: 'end', outcome });
const dayFile = (day, sessions, watched = [], extra = {}) => JSON.stringify({ format: FORMAT, version: VERSION, day, watched, sessions, ...extra });
// The log's forget record (src/main/trail/cutoffs.js): project id -> forgotten at.
const cutoffsFile = (projects, extra = {}) => JSON.stringify({ format: cutoffs.FORMAT, version: cutoffs.VERSION, projects, ...extra });
const spansOf = (file) => JSON.stringify(read(file).watched);
const busy = (code) => Object.assign(new Error(code), { code });

// A store and its disk over `dir`, on a clock the test moves; `tick` saves every 30 s up to `to`,
// as the Tracker's save tick does, and `save` saves once at `to`. A log opened again on the same
// folder stands for the next run, a process of its own (`pid`): the lock of one before it is taken
// over as a killed app's, unless the test says which processes are `alive` (trail-lock.test.js).
// The system started long before T0, unless the test says how long ago (`uptime`, in seconds).
// `keepsTitles`: whether the log records words (trail/settings.js level 2).
let pids = 1000;
function open(dir, {
  now = T0, forgotten = {}, fsImpl, limits, loadBytes, pid = ++pids, alive = () => false, uptime = () => 10 * 365 * 86400,
  keepsTitles,
} = {}) {
  const clock = { now };
  const warnings = [];
  const notices = [];
  // Each message once, as the log passes them on.
  const log = (message) => { if (!warnings.includes(message)) warnings.push(message); };
  const notice = (message) => notices.push(message);
  const disk = createTrailDisk(dir, { forgotten: () => forgotten, log, notice, fsImpl, loadBytes, pid, alive, uptime });
  const store = createTrailStore({ onChange: disk.touch, limits, now: () => clock.now, keepsTitles });
  disk.load(store, clock.now);
  const save = (to = clock.now, final = false) => {
    clock.now = to;
    disk.save(store, to, final);
  };
  const tick = (to, final = false) => {
    while (clock.now + 30 * SEC < to) save(clock.now + 30 * SEC);
    save(to, final);
  };
  return { store, disk, warnings, notices, clock, save, tick, forget: (id) => disk.forgetProjects(store, [id], clock.now) };
}

// Crumbs and a session as the log's words read them (trail/words.js, trail/markdown.js), at local
// times on Dec 16, 2026 unless `day` says, so the words read the same in every time zone.
const local = (hour, minute, day = 16) => new Date(2026, 11, day, hour, minute).getTime();
const crumb = {
  enter: (ts, resumed = false) => ({ ts, kind: 'enter', resumed }),
  work: (ts, counts, until = ts) => ({ ts, kind: 'work', until, counts }),
  build: (ts, file, { bucket = file.split('/')[0], isNew = false, count = 1, until = ts } = {}) => ({
    ts, kind: 'build', file, bucket, key: bucket, isNew, count, until,
  }),
  drone: (ts, state, name = 'Claude-2') => ({ ts, kind: 'drone', state, name }),
  wait: (ts, reason, until = null) => ({ ts, kind: 'wait', reason, until }),
  end,
};
const trailOf = (crumbs, fields = {}) => ({
  provider: 'claude', project: 'orion-api', session: 's-1', kind: 'main', parent: null, model: null, alias: 'Claude-1',
  dropped: 0, crumbs, ...fields,
});

// The folder's files but the run's lock (src/main/trail/lock.js), sorted.
const listed = (dir) => fs.readdirSync(dir).filter((name) => name !== LOCK_FILE).sort();

// The Tracker's save tick every 30 s up to `to`.
function tickTracker(session, to) {
  for (let now = Date.now() + 30 * SEC; now < to; now += 30 * SEC) {
    session.world.clock.set(now);
    session.tracker.trail.save();
  }
  session.world.clock.set(to);
  session.tracker.trail.save();
}

module.exports = {
  SEC, MIN, DAY, T0, TODAY, ref, sessionOf, brief, edit, dayOfTs,
  read, at, end, dayFile, cutoffsFile, spansOf, busy, open, listed, tickTracker, local, crumb, trailOf,
};
