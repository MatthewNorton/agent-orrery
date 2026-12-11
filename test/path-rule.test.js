'use strict';

// src/main/path-rule.js: the local-path rule, which reads a path's spelling only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { isLocalProjectPath, canonicalProjectPath, pathFromKey } = require('../src/main/path-rule');
const { localAbsolutePath } = require('../src/main/path-safety');
const { MAX_PATH_LENGTH } = require('../src/main/transcripts/fields');

test('the local-path rule refuses a drive path Windows reads as another one, on every host', () => {
  for (const bad of [
    'C:\\work\\run.js.', 'C:\\work\\a.\\b', 'C:\\work\\a \\b', 'C:\\work\\...', 'C:/work/a./b',
    'C:\\work\\proj::$INDEX_ALLOCATION', 'C:\\work\\run.js:stream', 'C:\\work\\run.js. \\x',
  ]) {
    assert.deepEqual([isLocalProjectPath(bad), canonicalProjectPath(bad), localAbsolutePath(bad)], [false, null, null], bad);
  }
  // A last name's trailing dot or space is refused too. canonicalProjectPath trims whitespace around
  // a whole path before its own check, so its key drops a trailing space the rule refuses; a dot is
  // not trimmed.
  for (const ends of ['C:\\work\\proj ', 'C:\\work\\proj.']) assert.equal(isLocalProjectPath(ends), false, ends);
  assert.deepEqual([canonicalProjectPath('C:\\work\\proj '), canonicalProjectPath('C:\\work\\proj.')], ['win:c:/work/proj', null]);
  assert.equal(pathFromKey('win:c:/work/run.js.'), null);
  for (const ok of [
    'C:\\work\\.git', 'C:\\work\\.\\proj', 'C:\\work\\..\\proj', 'C:\\work\\a b\\c.d', 'C:\\work\\proj\\', 'C:\\',
    '/work/.git', '/work/./proj', '/work/../proj', '/work/a b/c.d', '/work/proj/', '/',
  ]) {
    assert.equal(isLocalProjectPath(ok), true, ok);
  }
});

test('the local-path rule refuses a drive path through a DOS device name, which Windows reads as the device', () => {
  const devices = ['NUL', 'con', 'Prn', 'AUX', 'COM1', 'com\u00b9', 'LPT9', 'CONIN$', 'conout$', 'nul.txt', 'NUL .txt', 'com1.tar.gz'];
  for (const name of devices) {
    for (const p of [`C:\\work\\${name}`, `C:\\work\\${name}\\src`]) assert.equal(isLocalProjectPath(p), false, p);
  }
  for (const name of ['console', 'nul-device', 'com10', 'lpt', 'auxiliary', 'connect.txt', 'COM1x']) {
    assert.equal(isLocalProjectPath(`C:\\work\\${name}`), true, name);
  }
  assert.equal(isLocalProjectPath('/work/NUL'), true, 'a POSIX name is an ordinary one');
});

test('a long run of spaces in a name costs the rule one pass, at the longest path the length cap lets through', () => {
  // Spaces that another character follows: trimming them before the device-name check tried the
  // run from each of its spaces. On one machine 400 calls took about 1.9 s that way, and under
  // 1 ms with the check anchored at both ends.
  const head = 'C:\\a', tail = 'b\\x.';
  const longest = head + ' '.repeat(MAX_PATH_LENGTH - head.length - tail.length) + tail;
  assert.equal(canonicalProjectPath(longest), null);
  const calls = 400;
  const start = process.hrtime.bigint();
  for (let i = 0; i < calls; i++) assert.equal(canonicalProjectPath(longest), null);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 200, `${calls} calls took ${ms.toFixed(1)} ms`);
  assert.equal(longest.length, MAX_PATH_LENGTH);
});

test('a POSIX path is held to the POSIX rules alone: a colon, a trailing dot or a trailing space is an ordinary name', () => {
  for (const ok of ['/home/alice/notes:2024/app', '/Users/sam/v1./app', '/srv/a /b', '/work/run.js.', '/work/a:b']) {
    assert.deepEqual([isLocalProjectPath(ok), canonicalProjectPath(ok), pathFromKey(`posix:${ok}`)], [true, `posix:${ok}`, ok], ok);
  }
  // canonicalProjectPath trims whitespace around a whole path, as on main; a name inside keeps its own.
  assert.deepEqual([isLocalProjectPath('/srv/proj '), canonicalProjectPath('/srv/proj ')], [true, 'posix:/srv/proj']);
});
