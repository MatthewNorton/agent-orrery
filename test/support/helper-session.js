'use strict';

// A live Tracker over a session and its helper (subagent), for the tests of
// src/main/live/claude-source.js and claude-records.js on helpers' transcripts.

const fs = require('node:fs');
const { T0, SHIP_ID, appendJsonl, claude } = require('./transcripts');
const { startClaude } = require('./live-session');

/** A helper's Edit record. */
const edit = (dir, ts, id, file) => claude.helper(claude.tool(dir, ts, id, 'Edit', { file_path: file }));

/** The project's builds and the session ship's, as [project, ship]. */
const buildsOf = (tracker) => [tracker.snapshot().projects[0].totalBuilds, tracker.ships.get(SHIP_ID)?.builds];

// Claude Code writes a helper's transcript again after it makes it. A file whose change time is
// still its birth time reads as made before startup, so the test moves its change time on.
function writtenSince(file) {
  for (let st = fs.statSync(file); st.ctimeMs === st.birthtimeMs; st = fs.statSync(file)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    fs.utimesSync(file, st.atime, st.mtime);
  }
}

// A session docked at startup whose helper begins while the app runs, read up to its end.
function withHelper(t, options) {
  const session = startClaude(t, options);
  const helper = { ...session, file: session.world.helperFile() };
  appendJsonl(helper.file, [claude.helper(claude.prompt(session.dir, T0, 'private brief'))], T0);
  writtenSince(helper.file);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  session.take();
  return helper;
}

// A link to a file needs a privilege on Windows that a test run may not have; false when it cannot be made.
function fileLink(target, link) {
  try {
    fs.symlinkSync(target, link, 'file');
    return true;
  } catch (error) {
    if (error && error.code === 'EPERM') return false;
    throw error;
  }
}

module.exports = { edit, buildsOf, writtenSince, withHelper, fileLink };
