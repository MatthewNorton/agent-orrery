'use strict';

// signal-sources.js: which folders a providers.json watch entry has listed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { watchedFiles } = require('../src/main/signal-sources');
const { virtualDisk } = require('./support/fake-links');
const { setPlatform } = require('./support/main-wiring');

/** Mounts `disk` (virtualDisk) at `root`: fs's lstat and readlink answer from it there. Returns the folders readdir is asked to list. */
function mountAt(t, disk, root) {
  const onDisk = (p) => String(p).startsWith(root);
  for (const name of ['lstatSync', 'readlinkSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...rest) => (onDisk(p) ? disk.fsImpl[name](p, ...rest) : original.call(fs, p, ...rest)));
  }
  const listed = [];
  t.mock.method(fs, 'readdirSync', (p) => { listed.push(p); return []; });
  return listed;
}

test('a watch folder that is, or passes through, a link to a share is never listed, and an ordinary one is', async (t) => {
  for (const [platform, root, share, sep] of [['linux', '/srv', '/net/h', '/'], ['win32', 'C:\\srv', '\\\\h\\s', '\\']]) {
    await t.test(platform, (st) => {
      setPlatform(st, platform);
      const at = (...names) => [root, ...names].join(sep);
      const listed = mountAt(st, virtualDisk({ [at('linked')]: share, [at('via')]: share }), root);
      const folders = new Map();
      for (const directory of [at('linked'), at('via', 'inner'), at('plain')]) {
        const source = { id: 'watch-1', directory, projectPath: directory, label: null, extensions: ['.log'] };
        assert.deepEqual(watchedFiles(source, folders), [], directory);
      }
      assert.deepEqual(listed, [at('plain')]);
    });
  }
});
