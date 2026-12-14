'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { opendirBytes, opendirBytesSync } = require('../src/main/shared/byte-names');
const { tempDir } = require('./support/main-wiring');

test('a folder opened either way lists its entries named in bytes', async (t) => {
  const dir = tempDir(t, 'au-byte-names-');
  fs.writeFileSync(path.join(dir, 'a.txt'), '');
  fs.mkdirSync(path.join(dir, 'b'));
  const listed = [];
  for await (const entry of await opendirBytes(dir)) listed.push([entry.name, entry.isDirectory()]);
  const folder = opendirBytesSync(dir);
  try {
    for (let entry; (entry = folder.readSync()) !== null;) listed.push([entry.name, entry.isDirectory()]);
  } finally {
    folder.closeSync();
  }
  const sorted = listed.sort(([a], [b]) => Buffer.compare(a, b));
  const expected = [[Buffer.from('a.txt'), false], [Buffer.from('b'), true]];
  assert.deepEqual(sorted, [expected[0], expected[0], expected[1], expected[1]]);
});

test('opendir gets the folder, the encoding and the entries to read at once, through the disk given', async () => {
  const asked = [];
  const fsImpl = {
    opendirSync: (at, options) => { asked.push([at, options]); return 'sync'; },
    promises: { opendir: async (at, options) => { asked.push([at, options]); return 'async'; } },
  };
  assert.deepEqual([opendirBytesSync('/x', { fsImpl, bufferSize: 128 }), await opendirBytes('/y', { fsImpl })], ['sync', 'async']);
  assert.deepEqual(asked, [['/x', { encoding: 'buffer', bufferSize: 128 }], ['/y', { encoding: 'buffer', bufferSize: 32 }]]);
});
