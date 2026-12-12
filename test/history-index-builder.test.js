'use strict';

// The first and last blocks of a transcript that the history index reads
// (src/main/history/index-builder.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectBlocks } = require('../src/main/history/index-builder');
const { tempDir } = require('./support/main-wiring');

test('index blocks: a first block shorter than the file is not read as its last block', async (t) => {
  const file = path.join(tempDir(t, 'au-index-blocks-'), 'a.jsonl');
  const lines = Array.from({ length: 64 }, (_, n) => JSON.stringify({ n, note: 'x'.repeat(100) }));
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const text = (buffers) => buffers.map(String);

  const short = await inspectBlocks(file, 1024);
  assert.deepEqual(text(short.headLines), lines.slice(0, short.headLines.length));
  assert.ok(short.headLines.length < lines.length);
  assert.deepEqual(text(short.tailLines), lines);
  // A first block that holds the whole file gives the same last block.
  assert.deepEqual(text((await inspectBlocks(file)).tailLines), lines);
});

test('index blocks: a first block that holds a file longer than the last block gives the same last block as a read of it', async (t) => {
  const file = path.join(tempDir(t, 'au-index-blocks-'), 'a.jsonl');
  // About 320 KiB: longer than the last block, shorter than the first block asked for below.
  const lines = Array.from({ length: 320 }, (_, n) => JSON.stringify({ n, note: 'x'.repeat(1000) }));
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const text = (buffers) => buffers.map(String);

  const read = text((await inspectBlocks(file)).tailLines);
  assert.ok(read.length > 0 && read.length < lines.length);
  assert.deepEqual(read, lines.slice(-read.length));
  assert.deepEqual(text((await inspectBlocks(file, 1024 * 1024)).tailLines), read);
});
