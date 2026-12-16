'use strict';

// Links the tests never make on disk: a link to a network path must never exist, and a file link
// needs a privilege on Windows. fakeLinks makes fs.lstatSync and fs.promises.lstat report each given
// path as a link and fs.readlinkSync answer its target; every other path reaches the real disk. A link is matched by
// its spelling, so it goes under a folder with no real link above it (tempDir gives a realpath).
// watchPaths records the paths a call was asked about, so a test can show it never reached one.
// virtualDisk is a disk of its own, for code that takes an fs to walk a root with.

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
  const lstatAsync = fs.promises.lstat;
  const readlink = fs.readlinkSync;
  const linked = (p) => Object.hasOwn(links, String(p));
  const link = () => ({ isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false });
  t.mock.method(fs, 'lstatSync', function (p, ...rest) {
    return linked(p) ? link() : lstat.call(this, p, ...rest);
  });
  t.mock.method(fs.promises, 'lstat', async function (p, ...rest) {
    return linked(p) ? link() : lstatAsync.call(this, p, ...rest);
  });
  t.mock.method(fs, 'readlinkSync', function (p, ...rest) {
    return linked(p) ? links[String(p)] : readlink.call(this, p, ...rest);
  });
}

/**
 * Makes a folder listing (fs.opendirSync and fs.promises.opendir, as the git status walks read
 * folders) report each of `links` as a link, as fakeLinks makes lstat and readlink do.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} links
 */
function listedAsLinks(t, links) {
  const mark = (folder, entry) => (entry && Object.hasOwn(links, path.join(String(folder), String(entry.name)))
    ? Object.assign(Object.create(entry), { isSymbolicLink: () => true, isDirectory: () => false }) : entry);
  const wrap = (folder, dir) => ({
    path: dir.path,
    readSync: () => mark(folder, dir.readSync()),
    read: async () => mark(folder, await dir.read()),
    closeSync: () => dir.closeSync(),
    close: () => dir.close(),
  });
  const opendirSync = fs.opendirSync;
  t.mock.method(fs, 'opendirSync', (folder, options) => wrap(folder, opendirSync.call(fs, folder, options)));
  const opendir = fs.promises.opendir;
  t.mock.method(fs.promises, 'opendir', async (folder, options) => wrap(folder, await opendir.call(fs.promises, folder, options)));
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

// Throws an error with this code, as a failing system call does.
const fail = (code) => { throw Object.assign(new Error(code), { code }); };

// `links` maps a path to the target its link holds, `errors` paths fail lstat with that code,
// `missing` and `files` are what they say, and every other path is a folder. realpath, native or
// promised, answers a folder's path from `real`, or the path itself. `seen` lists the paths each
// was asked about, in order (`realpath` the native one's, `promised` the promise's; `lstat` both
// lstats'). lstat's `dev`
// is the volume: the last of `volumes` (Windows mount folders) a path is or lies under, else none.
function virtualDisk(links = {}, { errors = {}, missing = [], files = [], real = {}, volumes = [] } = {}) {
  const seen = { lstat: [], readlink: [], realpath: [], promised: [] };
  const dev = (p) => volumes.reduce((on, mount, index) => (p === mount || p.startsWith(`${mount}\\`) ? index + 1 : on), 0);
  const fsImpl = {
    lstatSync(p, options) {
      seen.lstat.push(p);
      if (Object.hasOwn(errors, p)) fail(errors[p]);
      if (missing.includes(p)) return options && options.throwIfNoEntry === false ? undefined : fail('ENOENT');
      return { isSymbolicLink: () => Object.hasOwn(links, p), isDirectory: () => !files.includes(p), dev: dev(p) };
    },
    readlinkSync(p) {
      seen.readlink.push(p);
      return Object.hasOwn(links, p) ? links[p] : fail('EINVAL');
    },
    realpathSync: Object.assign(() => fail('only native'), {
      native(p) {
        seen.realpath.push(p);
        return Object.hasOwn(real, p) ? real[p] : p;
      },
    }),
    promises: {
      async realpath(p) {
        seen.promised.push(p);
        return Object.hasOwn(real, p) ? real[p] : p;
      },
      async lstat(p, options) {
        return fsImpl.lstatSync(p, options);
      },
    },
  };
  return { fsImpl, seen };
}

/**
 * Mounts `disk` (virtualDisk) at `/srv` on a host the test calls Linux: fs's lstat, readlink and
 * native realpath answer from it for `/` and every path under `/srv`, and from the real disk for
 * the rest, so the state file and the transcripts stay real.
 * @param {import('node:test').TestContext} t
 * @param {ReturnType<typeof virtualDisk>} disk
 */
function mountAtSrv(t, disk) {
  const onDisk = (p) => p === '/' || String(p).startsWith('/srv');
  for (const name of ['lstatSync', 'readlinkSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...rest) => (onDisk(p) ? disk.fsImpl[name](p, ...rest) : original.call(fs, p, ...rest)));
  }
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (onDisk(p) ? disk.fsImpl.realpathSync.native(p) : native(p, ...rest)));
}

/** The paths in `asked` that are `root` or lie under it. */
function under(asked, root) {
  return asked.filter((p) => p === root || p.startsWith(root + path.sep));
}

module.exports = { SHARE, fail, fakeLinks, listedAsLinks, watchPaths, under, virtualDisk, mountAtSrv };
