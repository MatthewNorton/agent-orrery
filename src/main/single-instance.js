// @ts-check
'use strict';

// One app per user-data folder: a copy started beside an open one (its window perhaps hidden to the
// tray) would run a second Tracker on the same state files. Electron scopes the lock to the
// user-data folder, so a run on another --user-data-dir still starts on its own. Test modes never
// ask, so a gate starts while the owner's own copy is open.

const { APP_NAME } = require('./shared/app-name');

const ALREADY_RUNNING = `${APP_NAME} is already running; its window was brought forward. `
  + 'To run another copy, start it with --user-data-dir=<folder>.';

/**
 * Starts the app, or, when a copy already runs on this user-data folder, says why and quits.
 * @param {{ testMode: boolean }} flags
 * @param {Pick<Electron.App, 'requestSingleInstanceLock' | 'quit'>} app
 * @param {() => void} start
 * @param {(line: string) => void} [say]
 */
function launch(flags, app, start, say = (line) => console.log(line)) {
  if (flags.testMode || app.requestSingleInstanceLock()) {
    start();
    return;
  }
  say(ALREADY_RUNNING);
  app.quit();
}

module.exports = { launch, ALREADY_RUNNING };
