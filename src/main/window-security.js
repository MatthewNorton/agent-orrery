// @ts-check
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

function rendererUrl(entryPath) {
  return typeof entryPath === 'string' && path.isAbsolute(entryPath)
    ? pathToFileURL(path.normalize(entryPath)).href
    : null;
}

function trustedMainFrame(event, browserWindow, expectedUrl) {
  return Boolean(
    browserWindow && !browserWindow.isDestroyed() && event &&
    event.sender === browserWindow.webContents && event.senderFrame &&
    event.senderFrame === browserWindow.webContents.mainFrame &&
    event.senderFrame.url === expectedUrl
  );
}

function hardenWebContents(webContents, expectedUrl) {
  if (!webContents || typeof webContents.on !== 'function' ||
      typeof webContents.setWindowOpenHandler !== 'function' || !expectedUrl) {
    throw new TypeError('window security requires web contents and an expected URL');
  }
  webContents.on('will-navigate', (event, navigationUrl) => {
    if (navigationUrl !== expectedUrl && event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
  });
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Security: the renderer is fully offline and uses no device or web-platform
  // permission. Desktop notifications are raised by the main process
  // (attention-notifier.js), so the page is denied `notifications` too, like
  // everything else, instead of relying on Electron's permissive default.
  const session = webContents.session;
  if (session && typeof session.setPermissionRequestHandler === 'function') {
    session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  }
  if (session && typeof session.setPermissionCheckHandler === 'function') {
    session.setPermissionCheckHandler(() => false);
  }
}

module.exports = { rendererUrl, trustedMainFrame, hardenWebContents };
