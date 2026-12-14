'use strict';

// src/main/path-safety.js followRoot on the real disk: what lstat and readlink report for the links
// this host makes, and that the walk reads them as path-safety-links.test.js assumes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { followRoot, isLocalDirectory } = require('../src/main/path-safety');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { tempDir } = require('./support/main-wiring');
const { WINDOWS_ONLY } = require('./support/windows-names');

const POSIX_ONLY = { skip: process.platform === 'win32' && 'a symbolic link needs a privilege on Windows' };

test('on Windows a junction, which needs no privilege, is read and followed to a local folder', WINDOWS_ONLY, (t) => {
  const dir = tempDir(t, 'au-junction-');
  const target = path.join(dir, 'target');
  fs.mkdirSync(path.join(target, 'src'), { recursive: true });
  const junction = path.join(dir, 'junction');
  fs.symlinkSync(target, junction, 'junction');
  assert.deepEqual([fs.lstatSync(junction).isSymbolicLink(), path.normalize(fs.readlinkSync(junction))], [true, target]);
  assert.equal(followRoot(junction), 'folder');
  assert.equal(followRoot(path.join(junction, 'src')), 'folder');
  assert.equal(isLocalDirectory(path.join(junction, 'gone')), false);
});

test('on macOS and Linux a chain of links, and a relative one, are followed to the folder they lead to', POSIX_ONLY, (t) => {
  const dir = tempDir(t, 'au-links-');
  fs.mkdirSync(path.join(dir, 'real', 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'file'), 'x');
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'first'));
  fs.symlinkSync(path.join(dir, 'first'), path.join(dir, 'second'));
  fs.mkdirSync(path.join(dir, 'up'));
  fs.symlinkSync('../real', path.join(dir, 'up', 'relative'));
  fs.symlinkSync('file', path.join(dir, 'to-file'));
  assert.equal(fs.lstatSync(path.join(dir, 'second')).isSymbolicLink(), true);
  assert.equal(followRoot(path.join(dir, 'second', 'src')), 'folder');
  assert.equal(followRoot(path.join(dir, 'up', 'relative', 'src')), 'folder');
  assert.equal(followRoot(path.join(dir, 'to-file')), 'other');
});

test('on Linux a link whose target is no text is refused, and realpath and git never reach it', POSIX_ONLY, async (t) => {
  const dir = tempDir(t, 'au-bytes-');
  const raw = Buffer.concat([Buffer.from(`${dir}/x`), Buffer.from([0xff])]);
  try {
    // The bytes `x\xFF` lead to a share; their lossy text `x�` names a real folder, a decoy.
    fs.symlinkSync('/net/host/share', raw);
  } catch (error) {
    if (error && error.code === 'EILSEQ') return t.skip('this volume holds only UTF-8 names');
    throw error;
  }
  try {
    fs.mkdirSync(path.join(dir, 'x�'));
    fs.symlinkSync(Buffer.from('x\xff', 'latin1'), path.join(dir, 'entry'));
    const entry = path.join(dir, 'entry');
    assert.equal(followRoot(entry), 'refused');

    const asked = [];
    let runs = 0;
    const fsImpl = {
      lstatSync: fs.lstatSync, readlinkSync: fs.readlinkSync, realpathSync: fs.realpathSync,
      promises: { ...fs.promises, async realpath(p) { asked.push(p); return fs.promises.realpath(p); } },
    };
    const collector = createLocalGitStatusCollector({ fsImpl, async runGit() { runs++; throw new Error('git ran'); } });
    assert.deepEqual(await collector.read(entry), { ok: false, code: 'PROJECT_UNAVAILABLE' });
    assert.deepEqual([asked, runs], [[], 0]);
  } finally {
    fs.unlinkSync(raw);
  }
});
