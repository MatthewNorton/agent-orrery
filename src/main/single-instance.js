// @ts-check
'use strict';

// One app per user-data folder: a copy started beside an open one (its window perhaps hidden to the
// tray) would run a second Tracker on the same state files. Electron scopes the lock to the
// user-data folder, so a run on another --user-data-dir still starts on its own. Test modes never
// ask, so a gate starts while the owner's own copy is open.

/**
 * Whether this process goes on starting.
 * @param {{ testMode: boolean }} flags
 * @param {Pick<Electron.App, 'requestSingleInstanceLock'>} app
 */
function claimSingleInstance(flags, app) {
  return flags.testMode || app.requestSingleInstanceLock();
}

module.exports = { claimSingleInstance };
