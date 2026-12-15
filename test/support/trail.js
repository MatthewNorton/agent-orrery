'use strict';

// Shared pieces of the ship's log tests (test/trail-*.test.js).

const { SEC, MIN, T0 } = require('./transcripts');

const DAY = 24 * 60 * MIN;

const ref = (session = 's-1', project = 'orion-api', provider = 'claude') => ({ provider, project, session, kind: 'main', parent: null });
// A crumb as kind, time from T0, and what sets it apart.
const brief = (crumb) => [crumb.kind, crumb.ts - T0, crumb.file ?? crumb.outcome ?? crumb.reason ?? crumb.state ?? crumb.resumed ?? null];
const edit = (ts, file, isNew = false) => ({ ts, file, bucket: file.split('/')[0], key: file.split('/')[0], isNew });
const dayOfTs = (ts) => new Date(ts).toISOString().slice(0, 10);

module.exports = { SEC, MIN, DAY, T0, ref, brief, edit, dayOfTs };
