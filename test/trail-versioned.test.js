'use strict';

// src/main/trail/versioned.js: the log's own files from a later version are kept as they are,
// whatever their shape.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FORMAT, VERSION } = require('../src/main/trail/format');
const { tempDir } = require('./support/main-wiring');
const { SEC, DAY, T0, ref, sessionOf, at, end, dayFile, cutoffsFile, open, listed } = require('./support/trail');

test('trail versioned: a day file of a later version whose shape changed is kept as it is, never set aside', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const file = path.join(dir, '2026-07-20.json');
  const later = JSON.stringify({ format: FORMAT, version: VERSION + 1, days: ['2026-07-20'], sessions: {} });
  fs.writeFileSync(file, later);
  const log = open(dir);
  log.store.end(log.store.session(ref()), at('2026-07-20', 9), 'done');
  log.save(T0 + 30 * SEC, true);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), listed(dir).includes('2026-07-20.json.unreadable'), log.warnings],
    [later, false, ['a day file from a later version is kept as it is']]);
});

test('trail versioned: a forget record of a later version whose shape changed keeps the log in memory; nothing starts over', (t) => {
  const dir = tempDir(t, 'au-trail-');
  const past = dayFile('2026-07-20', [sessionOf([end(T0 - DAY)])]);
  fs.writeFileSync(path.join(dir, '2026-07-20.json'), past);
  const record = cutoffsFile([], { version: 2 });
  fs.writeFileSync(path.join(dir, 'forgotten.json'), record);
  const log = open(dir);
  log.store.end(log.store.session(ref()), T0 + 1 * SEC, 'done');
  log.save(T0 + 30 * SEC, true);
  assert.deepEqual([listed(dir), fs.readFileSync(path.join(dir, 'forgotten.json'), 'utf8'), log.notices, log.warnings],
    [['2026-07-20.json', 'forgotten.json'], record, [], ['the log\'s forget record is from a later version and is left as it is; the log stays in memory']]);
});
