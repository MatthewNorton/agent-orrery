'use strict';

// src/main/shared/plain-file.js: a file of the app's own, read only when it is a plain file under a cap.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readPlainFile } = require('../src/main/shared/plain-file');
const { tempDir } = require('./support/main-wiring');
const { linkTo } = require('./support/system-view');

test('plain file: the text of a plain file under the cap; otherwise why not', (t) => {
  const dir = tempDir(t, 'au-plain-file-');
  const file = path.join(dir, 'day.json');
  fs.writeFileSync(file, 'abcd');
  fs.mkdirSync(path.join(dir, 'folder'));
  linkTo(path.join(dir, 'folder'), path.join(dir, 'link'));
  const busy = { ...fs, openSync() { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  const odd = { ...fs, readSync() { throw new Error('no code'); } };
  // A link to a file: lstat sees the link, where stat and the descriptor would see the file.
  const asLink = (stats) => ({ isFile: () => false, size: stats.size, dev: stats.dev, ino: stats.ino });
  const fileLink = { ...fs, lstatSync: (target) => asLink(fs.lstatSync(target)), statSync: (target) => fs.statSync(target) };
  const results = [
    readPlainFile(file, 4), readPlainFile(file, 3), readPlainFile(path.join(dir, 'none.json'), 4),
    readPlainFile(path.join(dir, 'folder'), 4), readPlainFile(path.join(dir, 'link'), 4),
    readPlainFile(file, 4, busy), readPlainFile(file, 4, odd), readPlainFile(file, 4, fileLink),
  ];
  assert.deepEqual(results.map((result) => JSON.stringify(result)), [
    '{"text":"abcd","bytes":4}', '{"reason":"too-big"}', '{"reason":"absent"}',
    '{"reason":"not-file"}', '{"reason":"not-file"}',
    '{"reason":"failed","code":"EBUSY"}', '{"reason":"failed","code":"UNKNOWN"}', '{"reason":"not-file"}',
  ]);
});

test('plain file: a file swapped in, or grown past the cap, after the check is not read', (t) => {
  const dir = tempDir(t, 'au-plain-file-');
  const file = path.join(dir, 'day.json');
  const other = path.join(dir, 'other.json');
  fs.writeFileSync(file, 'abcd');
  fs.writeFileSync(other, 'wxyz');
  // Another plain file of the same size is renamed over it between lstat and open.
  const swapped = { ...fs, openSync(target, flags) { fs.renameSync(other, target); return fs.openSync(target, flags); } };
  assert.equal(JSON.stringify(readPlainFile(file, 4, swapped)), '{"reason":"not-file"}');
  // NTFS file ids past 2^53 that differ only in their low bits: one number as JS numbers, two as bigints.
  const ids = (ino) => (stats, bigint) => Object.assign(Object.create(Object.getPrototypeOf(stats)), stats,
    bigint ? { dev: 7n, ino } : { dev: 7, ino: Number(ino) });
  const lstatAs = ids(2n ** 60n + 1n);
  const fstatAs = ids(2n ** 60n + 2n);
  const farIds = { ...fs,
    lstatSync: (target, options) => lstatAs(fs.lstatSync(target, options), options && options.bigint),
    fstatSync: (fd, options) => fstatAs(fs.fstatSync(fd, options), options && options.bigint) };
  assert.equal(JSON.stringify(readPlainFile(file, 4, farIds)), '{"reason":"not-file"}');
  // It grows past the cap after lstat saw it under it.
  const grown = { ...fs, openSync(target, flags) { fs.appendFileSync(target, 'efgh'); return fs.openSync(target, flags); } };
  assert.equal(JSON.stringify(readPlainFile(file, 5, grown)), '{"reason":"too-big"}');
  assert.equal(fs.readFileSync(file, 'utf8'), 'wxyzefgh');
  // Read in chunks, a large file comes back whole, a character split between two chunks too.
  const text = `a${'é'.repeat(100_000)}`;
  fs.writeFileSync(file, text);
  const open = new Set();
  const counted = { ...fs, openSync: (...args) => { const fd = fs.openSync(...args); open.add(fd); return fd; },
    closeSync: (fd) => { open.delete(fd); fs.closeSync(fd); } };
  assert.equal(readPlainFile(file, 200_001, counted).text === text, true);
  assert.equal(readPlainFile(file, 200_000, counted).reason, 'too-big');
  assert.equal(open.size, 0, 'every descriptor it opened is closed');
});

test('plain file: the open follows no link and waits on no FIFO, where the platform has those flags', (t) => {
  const dir = tempDir(t, 'au-plain-file-');
  const file = path.join(dir, 'day.json');
  fs.writeFileSync(file, 'abcd');
  const flags = [];
  const watched = { ...fs, openSync: (target, mode) => { flags.push(mode); return fs.openSync(target, mode); } };
  assert.equal(readPlainFile(file, 4, watched).text, 'abcd');
  const { O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  // Windows has neither flag: a link there is refused by lstat and the descriptor check alone.
  assert.equal(flags[0] & (O_NOFOLLOW | O_NONBLOCK), O_NOFOLLOW | O_NONBLOCK);
  if (process.platform !== 'win32') assert.ok(O_NOFOLLOW && O_NONBLOCK, 'both flags exist here');
});

test('plain file: a file the descriptor finds over the cap is not read; its size comes back beside its text', (t) => {
  const dir = tempDir(t, 'au-plain-file-');
  const file = path.join(dir, 'day.json');
  fs.writeFileSync(file, 'é'.repeat(3));
  let reads = 0;
  const counted = { ...fs, readSync: (...args) => { reads++; return fs.readSync(...args); } };
  assert.deepEqual([readPlainFile(file, 5, counted), reads], [{ reason: 'too-big' }, 0]);
  assert.deepEqual(readPlainFile(file, 6, counted), { text: 'ééé', bytes: 6 });
});

test('plain file: a file that grew after the descriptor\'s size was taken is not read now; past the cap, never', (t) => {
  const dir = tempDir(t, 'au-plain-file-');
  const file = path.join(dir, 'day.json');
  fs.writeFileSync(file, 'abcd');
  const growing = (more) => ({ ...fs, fstatSync(fd, options) {
    const stats = fs.fstatSync(fd, options);
    fs.appendFileSync(file, more);
    return stats;
  } });
  assert.deepEqual(readPlainFile(file, 8, growing('ef')), { reason: 'failed', code: 'EAGAIN' });
  assert.deepEqual(readPlainFile(file, 6, growing('g')), { reason: 'too-big' });
  // One that shrank comes back as it is now.
  const shrinking = { ...fs, fstatSync(fd, options) {
    const stats = fs.fstatSync(fd, options);
    fs.truncateSync(file, 2);
    return stats;
  } };
  assert.deepEqual(readPlainFile(file, 8, shrinking), { text: 'ab', bytes: 2 });
});
