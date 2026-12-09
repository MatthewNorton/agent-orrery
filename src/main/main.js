// @ts-check
'use strict';

// Security: Electron's fs treats a file named *.asar as an archive: stat and lstat open it, parse
// it and keep it open. Every read the main process makes of a user's folder must see plain files,
// so asar handling is off before any module is loaded. The app runs from source and never loads
// from an asar; packaging it into one would need this changed.
process.noAsar = true;

const { app } = require('electron');
const { readFlags } = require('./flags');
const fixtures = require('./harness/fixtures');
const { createDriver } = require('./harness/driver');
const { createMetrics } = require('./harness/metrics');
const shots = require('./harness/modes/shots');
const control = require('./harness/modes/control');
const history = require('./harness/modes/history');
const provider = require('./harness/modes/provider');
const polish = require('./harness/modes/polish');
const { claimSingleInstance } = require('./single-instance');
const { createAppContext } = require('./app-context');
const { createWindow, showWindow } = require('./window');
const { installAppMenu } = require('./menu');
const { createReplayControl } = require('./replay-control');
const { createTerminalIpc } = require('./ipc/terminal');
const { createTasksIpc } = require('./ipc/tasks');
const { createRootTasksIpc } = require('./ipc/root-tasks');
const { createProjectPathsIpc } = require('./ipc/project-paths');
const { createBackupIpc } = require('./ipc/backup');
const { registerIpc } = require('./ipc/register');
const { createTrayController } = require('./tray/controller');

const flags = readFlags(process.argv);
// A copy started beside an open one brings that window forward and leaves (single-instance.js).
if (claimSingleInstance(flags, app)) startApp();
else app.quit();

function startApp() {
  const ctx = createAppContext({ flags, fixtures });
  ctx.replay = createReplayControl(ctx);
  ctx.ipc = {
    terminal: createTerminalIpc(ctx),
    tasks: createTasksIpc(ctx),
    rootTasks: createRootTasksIpc(ctx),
    projectPaths: createProjectPathsIpc(ctx),
    backup: createBackupIpc(ctx),
  };
  registerIpc(ctx, { replay: ctx.replay, ...ctx.ipc });
  const driver = createDriver(ctx);
  const metrics = createMetrics(ctx, driver);
  ctx.harness.runTestMode = async () => {
    await driver.prepare();
    if (flags.controlTest) control.run(ctx, driver, metrics);
    else if (flags.historyTest) history.run(ctx, driver, metrics);
    else if (flags.providerTest) provider.run(ctx, driver);
    else if (flags.polishTest) polish.run(ctx, driver);
    else shots.run(ctx, driver);
  };

  app.whenReady().then(() => {
    installAppMenu();
    ctx.win = createWindow(ctx);
    ctx.start();
    // Test modes stay without a tray so the gates see the same app every run.
    if (!flags.testMode) ctx.tray = createTrayController(ctx);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    ctx.quitting = true;
    ctx.cleanup();
  });
  app.on('second-instance', () => showWindow(ctx.win));
}
