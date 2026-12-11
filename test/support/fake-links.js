'use strict';

// Links the tests never make on disk: a link to a network path must never exist, and a file link
// needs a privilege on Windows. fakeLinks makes fs.lstatSync report each given path as a link and
// fs.readlinkSync answer its target; every other path reaches the real disk. A link is matched by
// its spelling, so it goes under a folder with no real link above it (tempDir gives a realpath).
// watchPaths records the paths a call was asked about, so a test can show it never reached one.

const fs = require('node:fs');
const path = require('node:path');

// A link target no rule takes for a local path, in this host's spelling.
const SHARE = process.platform === 'win32' ? '\\\\host\\share' : '//host/share';

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} links each link's path and the target it holds
 */
function fakeLinks(t, links) {
  const lstat = fs.lstatSync;
  const readlink = fs.readlinkSync;
  const linked = (p) => Object.hasOwn(links, String(p));
  t.mock.method(fs, 'lstatSync', function (p, ...rest) {
    if (!linked(p)) return lstat.call(this, p, ...rest);
    return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
  });
  t.mock.method(fs, 'readlinkSync', function (p, ...rest) {
    return linked(p) ? links[String(p)] : readlink.call(this, p, ...rest);
  });
}

/**
 * Every path `owner[name]` is called with from here on, and its `.native` too (realpathSync's);
 * the call goes through.
 * @param {import('node:test').TestContext} t
 * @param {any} owner
 * @param {string} name
 * @returns {string[]}
 */
function watchPaths(t, owner, name) {
  const asked = [];
  const original = owner[name];
  const watched = (/** @type {Function} */ call) => function (p, ...rest) {
    asked.push(String(p));
    return call.call(this, p, ...rest);
  };
  t.mock.method(owner, name, watched(original));
  if (typeof original.native === 'function') owner[name].native = watched(original.native);
  return asked;
}

/** The paths in `asked` that are `root` or lie under it. */
function under(asked, root) {
  return asked.filter((p) => p === root || p.startsWith(root + path.sep));
}

module.exports = { SHARE, fakeLinks, watchPaths, under };
