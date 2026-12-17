'use strict';

// src/main/trail/did.js: what a session did, from all of its crumbs, as a session view's `did`
// (src/main/trail/words.js), the one shape the SHIP'S LOG panel and the export draw.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PANEL, EXPORT, sessionView } = require('../src/main/trail/words');
const { didOf } = require('../src/main/trail/did');
const { local: L, crumb: { enter, work, build, drone, wait, end }, trailOf: trail } = require('./support/trail');

const ch = (...points) => String.fromCodePoint(...points);
const did = (crumbs, caps = PANEL, ending = 'done') => didOf(trail(crumbs), caps, ending);
const lines = (shown) => shown.planets.map((p) => [p.planet, p.key, p.words, p.files, p.more, p.edits, p.formed]);
const nothing = { morePlanets: 0, noEdits: '', tools: '', waits: '', drones: '' };
// Edits no planet holds: under the home-folder rule (no file), or in no bucket (a file, no key).
const homeEdit = (ts, count = 1) => ({ ts, kind: 'build', file: null, bucket: '.', key: null, isNew: false, count, until: ts });
const looseEdit = (ts, file) => ({ ...build(ts, file), key: null });

test('did: edits by planet in the order first edited, each planet\'s distinct files newest first, its edits in all and whether it formed it', () => {
  const shown = did([
    enter(L(9, 0)),
    build(L(9, 1), 'src/a.js', { count: 2, until: L(9, 3) }),
    build(L(9, 4), 'docs/x.md', { isNew: true }),
    work(L(9, 5), { Exploring: 1 }),
    build(L(9, 6), 'src/b.js'),
    build(L(9, 7), 'src/a.js', { count: 3, until: L(9, 9) }), // edited again: the newest of its planet
    build(L(9, 8), 'README.md', { bucket: '(root)' }),
    end(L(9, 20), 'done'),
  ]);
  assert.deepEqual(lines(shown), [
    ['src', 'src', '6 edits to 2 files', ['src/a.js', 'src/b.js'], 0, 6, false],
    ['docs', 'docs', 'Formed it with 1 edit to 1 file', ['docs/x.md'], 0, 1, true],
    ['(root)', '(root)', '1 edit to 1 file', ['README.md'], 0, 1, false],
  ]);
  assert.deepEqual(Object.keys(shown).sort(), ['drones', 'morePlanets', 'noEdits', 'planets', 'tools', 'waits']);
});

test('did: a planet\'s first files with how many more, and its first planets with how many more; the export lists them all', () => {
  const files = Array.from({ length: 9 }, (_, i) => build(L(10, i), `lib/f${i}.js`));
  const [lib] = did(files).planets;
  assert.deepEqual([lib.files, lib.more, lib.words], [['lib/f8.js', 'lib/f7.js', 'lib/f6.js', 'lib/f5.js', 'lib/f4.js', 'lib/f3.js'], 3, '9 edits to 9 files']);
  assert.equal(didOf(trail(files), EXPORT).planets[0].files.length, 9);

  const planets = Array.from({ length: PANEL.planets + 3 }, (_, i) => build(L(11, i), `p${i}/a.js`));
  const shown = did([...planets, homeEdit(L(12, 0))]);
  assert.equal(PANEL.planets, 12);
  assert.deepEqual([shown.planets.length, shown.morePlanets], [13, 3], 'the first 12 planets, then the edits no planet holds');
  assert.deepEqual([shown.planets[0].planet, shown.planets[11].planet, shown.planets[12].key], ['p0', 'p11', null]);
  assert.deepEqual([didOf(trail(planets), EXPORT).planets.length, didOf(trail(planets), EXPORT).morePlanets], [15, 0]);
});

test('did: edits no planet holds are one last entry, its files named unless the home-folder rule kept none', () => {
  const home = did([homeEdit(L(9, 0), 3), build(L(9, 1), 'src/a.js'), homeEdit(L(9, 2), 2)]);
  assert.deepEqual(lines(home), [
    ['src', 'src', '1 edit to 1 file', ['src/a.js'], 0, 1, false],
    [null, null, '5 edits off the map', [], 0, 5, false],
  ]);
  const loose = did([looseEdit(L(9, 0), 'notes/a.md'), looseEdit(L(9, 1), 'other/b.md'), { ...looseEdit(L(9, 2), 'notes/c.md'), isNew: true }]);
  assert.deepEqual(lines(loose), [[null, null, '3 edits to 3 files off the map', ['notes/c.md', 'other/b.md', 'notes/a.md'], 0, 3, false]]);
});

test('did: case-twin folders share a key but are two planets', () => {
  const shown = did([build(L(9, 1), 'Docs/a.md', { bucket: 'Docs' }), { ...build(L(9, 2), 'docs/b.md'), key: 'Docs' }]);
  assert.deepEqual(shown.planets.map((p) => [p.planet, p.key, p.files]), [['Docs', 'Docs', ['Docs/a.md']], ['docs', 'Docs', ['docs/b.md']]]);
});

test('did: the other tool calls are one line, commonest first, however many work crumbs there are', () => {
  const shown = did([
    work(L(9, 0), { Exploring: 3, 'Gathering Resources': 5 }),
    build(L(9, 1), 'src/a.js'),
    work(L(9, 2), { Exploring: 4, Scanning: 1, Delegating: 2 }),
    end(L(9, 3), 'quiet'),
    work(L(9, 4), { Planning: 1, Working: 2, Building: 1 }),
  ]);
  assert.equal(shown.tools,
    'Read or searched files ×7, ran commands ×5, delegated ×2, used other tools ×2, used the web ×1, planned ×1, made other edits ×1');
  assert.equal(did([work(L(9, 0), { Planning: 2 })]).tools, 'Planned ×2');
  // A Claude Code Task or Agent call is a drone too: only the delegations past the drones are said.
  const delegated = (n, launched, provider = 'claude') => didOf(trail([work(L(9, 0), { Delegating: n, Exploring: 1 }),
    ...Array.from({ length: launched }, (_, i) => drone(L(9, 1 + i), 'launched', `Claude-${i + 5}`))], { provider }), PANEL, 'done').tools;
  assert.deepEqual([delegated(3, 2), delegated(2, 2), delegated(2, 0, 'codex')],
    ['Read or searched files ×1, delegated ×1', 'Read or searched files ×1', 'Delegated ×2, read or searched files ×1']);
  // A Codex patch is a work crumb as well as build crumbs: its calls are counted as calls, not as other edits.
  assert.equal(didOf(trail([work(L(9, 0), { Building: 4 }), build(L(9, 1), 'src/a.js')], { provider: 'codex' }), PANEL, 'done').tools, 'Made edit calls ×4');
});

test('did: waits on the owner summed with their time, a stall counted apart; an open one said as now only while the ship waits so', () => {
  assert.equal(did([wait(L(9, 0), 'permission', L(9, 4))]).waits, 'Waited on you once, 4 min');
  assert.equal(did([wait(L(9, 0), 'permission', L(9, 4)), wait(L(9, 10), 'question', L(9, 11)), wait(L(9, 20), 'question', L(9, 50))]).waits,
    'Waited on you 3 times, 35 min in all');
  assert.equal(did([wait(L(9, 0), 'question', L(9, 2)), wait(L(9, 5), 'stalled', L(9, 33)), wait(L(9, 40), 'stalled', L(9, 41))]).waits,
    'Waited on you once, 2 min · seemed stuck twice, 29 min in all');
  const open = [wait(L(9, 0), 'question', L(9, 2)), wait(L(9, 5), 'permission')];
  assert.equal(did(open, PANEL, 'waiting').waits, 'Waited on you once, 2 min; waiting on you now');
  assert.equal(did([wait(L(9, 0), 'question')], PANEL, 'waiting').waits, 'Waiting on you now');
  assert.equal(did([wait(L(9, 0), 'stalled')], PANEL, 'stuck').waits, 'Seems stuck now');
  assert.equal(did([wait(L(9, 0), 'stalled', L(9, 9)), wait(L(9, 10), 'stalled')], PANEL, 'stuck').waits, 'Seemed stuck once, 9 min; seems stuck now');
  // No ship flies it waiting (the app stopped, or the log was read back): the wait is counted, its end not seen, never timed.
  assert.equal(did(open, PANEL, 'unknown').waits, 'Waited on you twice, 2 min, 1 with no end seen');
  assert.equal(did([wait(L(9, 0), 'question')], PANEL, 'unknown').waits, 'Waited on you once, no end seen');
  assert.equal(did([wait(L(9, 0), 'stalled')], PANEL, 'waiting').waits, 'Seemed stuck once, no end seen', 'stuck is not waiting on you');
});

test('did: drones summed: sent, came back, timed out', () => {
  const shown = did([drone(L(9, 0), 'launched'), drone(L(9, 1), 'launched', 'Claude-3'), drone(L(9, 2), 'launched', 'Claude-4'),
    drone(L(9, 5), 'returned'), drone(L(9, 6), 'returned', 'Claude-3'), drone(L(9, 30), 'timed-out', 'Claude-4')]);
  assert.equal(shown.drones, 'Drones: 3 sent, 2 came back, 1 timed out');
  assert.equal(did([drone(L(9, 0), 'launched')]).drones, 'Drones: 1 sent');
  // The log dropped its launch: what it kept is said, nothing invented.
  assert.equal(did([drone(L(9, 0), 'returned')]).drones, 'Drones: 1 came back');
});

test('did: a session with nothing but its coming and going says it made no edits, and nothing else', () => {
  assert.deepEqual(did([enter(L(9, 0)), end(L(9, 5), 'done')]), { planets: [], ...nothing, noEdits: 'Made no edits' });
  assert.equal(did([homeEdit(L(9, 0))]).noEdits, '', 'edits no planet holds are edits');
});

test('did: a session view words an open wait by its ending: now while a ship flies it waiting, else with no end seen', () => {
  const crumbs = [enter(L(8, 0)), wait(L(8, 2), 'question')];
  const shown = (running) => sessionView(trail(crumbs), { running, parent: null, ...PANEL });
  assert.deepEqual([shown(true).endingText, shown(true).did.waits], ['Waiting on you', 'Waiting on you now']);
  assert.deepEqual([shown(false).endingText, shown(false).did.waits], ['No end seen', 'Waited on you once, no end seen']);
});

test('did: a session view carries it, worded from all its crumbs, not only the rows sent', () => {
  const crumbs = [build(L(8, 0), 'early/a.js'), wait(L(8, 1), 'question', L(8, 3))];
  for (let i = 0; i < PANEL.rows + 5; i++) crumbs.push(enter(L(9, i), true));
  const shown = sessionView(trail(crumbs), { running: false, parent: null, ...PANEL });
  assert.equal(shown.rows.some((row) => row.kind === 'edit'), false, 'the edit row is past the newest 30');
  assert.deepEqual([shown.did.planets.map((p) => p.planet), shown.did.waits], [['early'], 'Waited on you once, 2 min']);
});

test('did: outside names leave as one plain line with a cap, and only in their own fields', () => {
  const evil = `evil${ch(0x202e)}\r\n${ch(0x2028)}name${ch(0x200b)}`;
  const shown = did([build(L(9, 0), `${evil}/${'deep/'.repeat(40)}${evil}.js`, { bucket: `${evil}${'b'.repeat(100)}` }), looseEdit(L(9, 1), `${evil}/x.js`)]);
  const [planet, loose] = shown.planets;
  for (const text of [planet.planet, ...planet.files, ...loose.files]) assert.doesNotMatch(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, JSON.stringify(text));
  assert.equal(Array.from(planet.planet).length, 64);
  assert.ok(planet.planet.startsWith('evil') && planet.planet.endsWith('…'));
  assert.equal(Array.from(planet.files[0]).length, 120);
  assert.ok(planet.files[0].startsWith('…') && planet.files[0].endsWith('name.js'), planet.files[0]);
  // The sentences are the app's own: no outside name in them.
  for (const text of [planet.words, loose.words, shown.tools, shown.waits, shown.drones]) assert.doesNotMatch(text, /evil|name/);
});
