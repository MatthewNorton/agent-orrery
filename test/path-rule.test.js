'use strict';

// src/main/path-rule.js: the local-path rule, which reads a path's spelling only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { isLocalProjectPath, isLocalSpelling, canonicalProjectPath, keyedProjectPath, pathFromKey, rootSpelling, normalizedSpelling } = require('../src/main/path-rule');
const { localAbsolutePath } = require('../src/main/path-safety');
const { MAX_PATH_LENGTH } = require('../src/main/transcripts/fields');
const { DRIVE_RELATIVE, NT_SPELLINGS, QUESTION_FOLDERS } = require('./support/windows-names');

test('a share spelling is not normalized before the rule judges it, on any host; a local path is', () => {
  for (const share of ['//host/share/x/../y', '\\\\host\\share\\x', '/??/UNC/host/share/./x', '\\??\\UNC\\host\\share\\x']) {
    assert.deepEqual([normalizedSpelling(share), isLocalProjectPath(normalizedSpelling(share))], [share, false], share);
  }
  const local = path.resolve('a', '..', 'b');
  assert.equal(normalizedSpelling([path.dirname(local), 'a', '..', 'b'].join(path.sep)), local);
});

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
    'C:\\work\\.git', 'C:\\work\\a b\\c.d', 'C:\\work\\proj\\', 'C:\\',
    '/work/.git', '/work/.../proj', '/work/a b/c.d', '/work/proj/', '/',
  ]) {
    assert.equal(isLocalProjectPath(ok), true, ok);
  }
});

test('a project path has no . or .. name, in every flow; a link target\'s spelling, which the walk resolves, may', () => {
  for (const dotted of ['C:\\work\\.\\proj', 'C:\\work\\..\\proj', 'C:/work/x/..', '/work/./proj', '/work/../proj', '/srv/link/..', '/srv/proj/.']) {
    assert.deepEqual([isLocalProjectPath(dotted), canonicalProjectPath(dotted), keyedProjectPath(dotted), localAbsolutePath(dotted)],
      [false, null, null, null], dotted);
    assert.equal(isLocalSpelling(dotted), true, dotted);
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

test('isLocalProjectPath refuses a POSIX path spelled through a folder that mounts network shares', () => {
  const kelvin = String.fromCharCode(0x212a); // the Kelvin sign, which is k in lower case
  for (const bad of [
    '/net', '/net/', '/net/host/export/proj', '/NET/host', '/Net/host/proj', '/./net/host', '/srv/../net/host',
    '/net/host/../../Users/alice/proj', '/net/host/../..', '/Users/alice/../../net/host',
    '/Network', '/Network/Servers/host/Users/alice/proj', '/network/servers/host', `/Networ${kelvin}/Servers/host`,
    '/System/Volumes/Data/net/host', '/System/Volumes/Data/Network/Servers/host',
  ]) {
    assert.equal(isLocalProjectPath(bad), false, bad);
    assert.equal(canonicalProjectPath(bad), null, bad);
  }
  for (const ok of ['/netx/proj', '/network2/proj', '/Users/alice/net/proj', '/srv/network/x', '/Volumes/Work/proj']) {
    assert.equal(isLocalProjectPath(ok), true, ok);
  }
  assert.equal(isLocalSpelling('/srv/x/../net2'), true, 'a link target stepping back past no reserved folder');
});

test('isLocalProjectPath refuses a POSIX path spelled through a top-level dot folder or Linux\'s process folders', () => {
  for (const bad of [
    '/.vol/1/2', '/.nofollow/net/host/x', '/.resolve/1/net/host', '/.file/id=1', '/./.vol/x', '/x/../.nofollow/net/host',
    '/.hidden/proj', '/proc/self/cwd', '/proc/1/root/srv', '/proc', '/x/../proc/self/fd/3', '/PROC/self/cwd',
  ]) {
    assert.deepEqual([isLocalProjectPath(bad), canonicalProjectPath(bad)], [false, null], bad);
  }
  for (const ok of ['/Users/alice/.vol/x', '/srv/.hidden/proj', '/procs/x', '/srv/proc/x', '/home/alice/.config/x']) {
    assert.equal(isLocalProjectPath(ok), true, ok);
  }
});

test('isLocalProjectPath compares reserved folder names as a case-insensitive volume may match them', () => {
  const longS = String.fromCharCode(0x17f); // long s, NFKC s
  const kelvin = String.fromCharCode(0x212a); // Kelvin sign, NFKC K
  const st = String.fromCharCode(0xfb06); // the st ligature, NFKC st
  for (const bad of [
    `/Sy${longS}tem/Volumes/Data/net/h`, `/Networ${kelvin}/Servers/h`, `/Sy${st}em/Volumes/Data/Network/h`,
    `/${String.fromCharCode(0xff0e)}vol/1/2`,
  ]) {
    assert.deepEqual([isLocalProjectPath(bad), canonicalProjectPath(bad)], [false, null], JSON.stringify(bad));
  }
});

test('the reserved folders a POSIX spelling passes through, pinned: what is refused and what is not', () => {
  const fw = (text) => [...text].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
  const refused = [
    '/net', '/net/h/x', '/NET/h', '/Network', '/network/Servers/h', '/System/Volumes/Data/net/h',
    '/system/volumes/data/NETWORK/x', '/proc', '/proc/1/root', '/.vol/1/2', '/.nofollow/x', '/...', '/.x/y',
    '/srv/../net/h', '/a/b/../../net/h', '/./net/x', '/a/../.hidden', `/${fw('net')}/h`, `/net${fw('/')}h`,
    `/${fw('..')}`, '/a/b/c/../../../proc/self',
  ];
  const kept = [
    '/netx', '/network2/x', '/srv/net/x', '/home/.config/x', '/proc2', '/System/Volumes/Data/Users/x',
    '/a/b/c/d/net', '/System/Volumes/net', '/srv/..x/net', `/srv/${fw('..')}/net`, '/a/b/c/d/e/../../../../../srv',
  ];
  // Pinned on the spelling a link target is held to: a project path also has no `.` or `..` name.
  assert.deepEqual(refused.filter((p) => isLocalSpelling(p) || isLocalProjectPath(p)), []);
  assert.deepEqual(kept.filter((p) => !isLocalSpelling(p)), []);
});

test('a long POSIX path costs folds linear in its length, not one fold of each prefix', (t) => {
  let folded = 0;
  const normalize = String.prototype.normalize;
  t.mock.method(String.prototype, 'normalize', function (...args) {
    folded += this.length;
    return normalize.apply(this, args);
  });
  for (const value of ['/' + 'ﷺ/'.repeat(2047), '/a' + '/b/..'.repeat(818), `/${'x'.repeat(4000)}/y`]) {
    folded = 0;
    assert.equal(isLocalSpelling(value), true);
    assert.ok(folded <= value.length, `${folded} characters folded for a path of ${value.length}`);
  }
});

test('keyedProjectPath drops the whitespace around a whole path first, then holds what is left to the rule', () => {
  const kept = ['/srv/proj ', '  /srv/proj\t', 'C:\\work\\proj', ' C:\\work\\proj', 'C:\\work\\proj ', 'C:\\work\\proj \t'];
  assert.deepEqual(kept.map(keyedProjectPath), ['/srv/proj', '/srv/proj', 'C:\\work\\proj', 'C:\\work\\proj', 'C:\\work\\proj', 'C:\\work\\proj']);
  // A space or dot ending an inner name, or the last name after the trim, is still refused.
  const refused = ['C:\\work\\proj. ', 'C:\\work\\a \\proj', 'C:\\work\\a.\\proj ', '/net ', '\\\\host\\share ', '   ', null];
  assert.deepEqual(refused.map(keyedProjectPath), refused.map(() => null));
});

test('a spelling holding a lone surrogate is no local path, as Node\'s fs and the shell read it as two names', () => {
  for (const bad of ['C:\\x\\a\ud800', '/home/u/a\udc00b']) {
    assert.deepEqual([isLocalSpelling(bad), isLocalProjectPath(bad), canonicalProjectPath(bad), keyedProjectPath(bad)],
      [false, false, null, null], JSON.stringify(bad));
  }
  assert.equal(isLocalSpelling('/home/u/a\ud83d\ude00b'), true, 'a surrogate pair is one character');
});

test('an NT or device spelling, with either slash, is no local path on any host and has no key', () => {
  for (const p of NT_SPELLINGS) {
    assert.deepEqual([isLocalSpelling(p), isLocalProjectPath(p), canonicalProjectPath(p), keyedProjectPath(p), localAbsolutePath(p)],
      [false, false, null, null, null], p);
    assert.deepEqual(['win32', 'darwin', 'linux'].map((platform) => rootSpelling(p, platform)), [false, false, false], p);
  }
});

test('an NT spelling from one forward slash is a folder path on macOS and Linux, and no root on Windows', () => {
  for (const p of QUESTION_FOLDERS) {
    assert.deepEqual([isLocalProjectPath(p), canonicalProjectPath(p)], [true, `posix:${p}`], p);
    assert.deepEqual(['win32', 'darwin', 'linux'].map((platform) => rootSpelling(p, platform)), [false, true, true], p);
  }
});

test('a drive-relative spelling is no local path on any host and has no key', () => {
  for (const p of DRIVE_RELATIVE) {
    assert.deepEqual([isLocalSpelling(p), isLocalProjectPath(p), canonicalProjectPath(p), keyedProjectPath(p), localAbsolutePath(p)],
      [false, false, null, null, null], p);
    assert.deepEqual(['win32', 'darwin', 'linux'].map((platform) => rootSpelling(p, platform)), [false, false, false], p);
  }
});
