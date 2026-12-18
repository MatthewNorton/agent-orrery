'use strict';

// src/main/trail/words.js: the ship's log in words, for the SHIP'S LOG panel and the export.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PANEL, ROUTE_STOPS, panelId, rowsOf, sessionView, projectSessions, projectLog } = require('../src/main/trail/words');
const { NAME_CHARS, duration } = require('../src/main/trail/plain');
const { local: L, crumb: { enter, work, build, drone, wait, end }, trailOf: trail } = require('./support/trail');

const ch = (...points) => String.fromCodePoint(...points);
const view =(session, running = false) => sessionView(session, { running, parent: null, ...PANEL });
const said = (row) => [row.time, row.kind, row.words, row.object];

test('trail words: a run of work and edits is one row for its tool calls and one per planet; other crumbs a row each', () => {
  const session = trail([
    enter(L(14, 0)),
    work(L(14, 1), { Exploring: 2 }, L(14, 2)),
    build(L(14, 2), 'src/a.js', { isNew: true, count: 3, until: L(14, 5) }),
    work(L(14, 3), { 'Gathering Resources': 1, Exploring: 1 }, L(14, 4)),
    build(L(14, 6), 'src/b.js'),
    build(L(14, 7), 'docs/x.md'),
    build(L(14, 8), 'README.md', { bucket: '(root)' }),
    wait(L(14, 10), 'permission', L(14, 14)),
    drone(L(14, 15), 'launched'),
    drone(L(14, 20), 'returned'),
    end(L(14, 30), 'done'),
    end(L(14, 35), 'quiet'),
  ], { model: 'claude-model-x' });
  const shown = view(session);
  assert.deepEqual(shown.rows.map(said), [
    ['14:35', 'end', 'Went quiet', ''],
    ['14:30', 'end', 'Finished its task', ''],
    ['14:20', 'drone', 'Drone returned:', 'Claude-2'],
    ['14:15', 'drone', 'Launched drone', 'Claude-2'],
    ['14:10', 'wait', 'Waited on you: permission,', '4 min'],
    ['14:08', 'edit', 'Edited a file at', 'the top level'],
    ['14:07', 'edit', 'Edited a file in', 'docs'],
    ['14:02', 'edit', 'Formed a planet: edited 2 files in', 'src'],
    ['14:01', 'work', 'Read or searched files and ran commands', '×4'],
    ['14:00', 'enter', 'Came into view', ''],
  ]);
  const src = shown.rows.find((row) => row.object === 'src');
  assert.deepEqual([src.planet, src.key, src.files, src.more], ['src', 'src', ['src/a.js', 'src/b.js'], 0]);
  assert.deepEqual(shown.rows.find((row) => row.object === 'the top level').planet, '(root)');
  assert.ok(shown.rows.filter((row) => row.kind !== 'edit').every((row) => row.planet === null && row.key === null && row.files.length === 0));
  assert.deepEqual(
    [shown.ship, shown.provider, shown.kind, shown.model, shown.ending, shown.endingText, shown.leftOff],
    ['Claude-1', 'claude', 'main', 'claude-model-x', 'done', 'Finished', null]);
  assert.equal(shown.stats, '6 edits · 3 planets · 1 drone');
  assert.equal(shown.span, 'Dec 16 · 14:00–14:35');
  assert.deepEqual([shown.from, shown.to, shown.rowTotal], [L(14, 0), L(14, 35), 10]);
});

test('trail words: three kinds of tool call name the two commonest; a resumed visit and a timed-out drone', () => {
  const rows = rowsOf(trail([
    enter(L(9, 0)), end(L(9, 1), 'quiet'), enter(L(10, 0), true),
    work(L(10, 1), { Scanning: 1, Planning: 3, Delegating: 2 }), drone(L(10, 20), 'timed-out'),
  ]));
  assert.deepEqual(rows.map((row) => [row.words, row.object]), [
    ['Came into view', ''], ['Went quiet', ''], ['Came back into view', ''],
    ['Planned, delegated and more', '×6'], ['Drone timed out:', 'Claude-2'],
  ]);
});

test('trail words: how a session ended, and where one that did not finish left off', () => {
  const ending = (crumbs, running = false) => {
    const shown = view(trail(crumbs), running);
    return [shown.ending, shown.endingText, shown.leftOff];
  };
  assert.deepEqual(ending([enter(L(8, 0)), end(L(8, 5), 'aborted'), end(L(8, 9), 'quiet')]),
    ['aborted', 'Stopped', { time: '08:09', words: 'Made no edits; last seen', object: '' }]);
  // A drone that times out after its parent warped out does not hide the parent's end.
  assert.deepEqual(ending([enter(L(8, 0)), build(L(8, 1), 'src/a.js', { until: L(8, 3) }), end(L(8, 4), 'quiet'), drone(L(8, 20), 'timed-out')]),
    ['quiet', 'Went quiet', { time: '08:03', words: 'Last edited', object: 'src/a.js' }]);
  // Back after it ended, with no end since: still flying, or the app stopped while it flew.
  const back = [enter(L(8, 0)), end(L(8, 1), 'done'), enter(L(9, 0), true)];
  assert.deepEqual(ending(back, true), ['running', 'Still running', null]);
  assert.deepEqual(ending(back, false), ['unknown', 'No end seen', { time: '09:00', words: 'Made no edits; last seen', object: '' }]);
  assert.deepEqual(ending([enter(L(8, 0)), wait(L(8, 2), 'permission')], true), ['waiting', 'Waiting on you', null]);
  assert.deepEqual(ending([enter(L(8, 0)), wait(L(8, 2), 'question'), drone(L(8, 3), 'returned')], true), ['waiting', 'Waiting on you', null]);
  assert.deepEqual(ending([enter(L(8, 0)), wait(L(8, 2), 'stalled')], true), ['stuck', 'Maybe stuck', null]);
  assert.equal(ending([enter(L(8, 0)), wait(L(8, 2), 'stalled')], false)[0], 'unknown');
  const open = view(trail([enter(L(8, 0)), wait(L(8, 2), 'question')]), true).rows[0];
  assert.deepEqual(said(open), ['08:02', 'wait', 'Waiting on you: a question', '']);
  const stuck = view(trail([enter(L(8, 0)), wait(L(8, 2), 'stalled', L(8, 30))])).rows[0];
  assert.deepEqual([stuck.words, stuck.object], ['Seemed stuck for', '28 min']);
});

test('trail words: an open wait is found past the work and edits after it, but an end before new work is no ending', () => {
  const shown = (crumbs, running = true) => {
    const one = view(trail(crumbs), running);
    return [one.ending, one.did.lines.find((line) => line.kind === 'waits')?.words];
  };
  // A permission asked for one call while others run: tool calls and edits land after the open wait.
  const asked = [enter(L(8, 0)), wait(L(8, 2), 'permission'), work(L(8, 3), { Exploring: 2 }), build(L(8, 4), 'src/a.js')];
  assert.deepEqual(shown(asked), ['waiting', 'Waiting on you now']);
  assert.deepEqual(shown([enter(L(8, 0)), wait(L(8, 2), 'stalled'), work(L(8, 3), { Exploring: 1 })]), ['stuck', 'Seems stuck now']);
  assert.deepEqual(shown(asked, false), ['unknown', 'Waited on you once, no end seen']);
  // Ended, then new work: running, as before; the end no longer counts.
  assert.deepEqual(shown([enter(L(8, 0)), end(L(8, 1), 'done'), work(L(8, 2), { Exploring: 1 })]), ['running', undefined]);
  assert.deepEqual(shown([enter(L(8, 0)), wait(L(8, 1), 'question'), end(L(8, 2), 'done'), work(L(8, 3), { Exploring: 1 })]),
    ['running', 'Waited on you once, no end seen']);
  // Work, then an end: the end is the ending, whatever wait came before.
  assert.deepEqual(shown([enter(L(8, 0)), wait(L(8, 1), 'question'), work(L(8, 2), { Exploring: 1 }), end(L(8, 3), 'done')])[0], 'done');
  // A stale open wait, then a new coming into view: running, the wait with no end seen.
  assert.deepEqual(shown([enter(L(8, 0)), wait(L(8, 1), 'permission'), enter(L(9, 0), true), work(L(9, 1), { Exploring: 1 })]),
    ['running', 'Waited on you once, no end seen']);
  // A closed wait stops the search.
  assert.deepEqual(shown([enter(L(8, 0)), wait(L(8, 1), 'question'), wait(L(8, 2), 'permission', L(8, 3)), work(L(8, 4), { Exploring: 1 })]),
    ['running', 'Waited on you twice, 1 min, 1 with no end seen']);
});

test('trail words: edits under the home-folder rule are counted, never named', () => {
  const kept = { ts: L(11, 0), kind: 'build', file: null, bucket: '.', key: null, isNew: false, count: 4, until: L(11, 2) };
  const shown = view(trail([enter(L(10, 59)), kept, end(L(11, 3), 'quiet')]));
  const row = shown.rows.find((each) => each.kind === 'edit');
  assert.deepEqual([row.words, row.object, row.planet, row.key, row.files, row.more], ['Made edits', '×4', null, null, [], 0]);
  assert.deepEqual(shown.leftOff, { time: '11:02', words: 'Last edited a file', object: '' });
  assert.equal(shown.stats, '4 edits');
  assert.equal(view(trail([enter(L(10, 59))])).stats, 'No edits');
});

test('trail words: the newest rows, newest first, and a row\'s first files with how many more', () => {
  const crumbs = [enter(L(12, 0))];
  for (let i = 1; i <= 40; i++) crumbs.push(build(L(12, 0) + i * 1000, `f${i}/a.js`));
  const files = [];
  for (let i = 1; i <= 9; i++) files.push(build(L(13, 0) + i * 1000, `lib/file-${i}.js`));
  const shown = view(trail([...crumbs, wait(L(12, 30), 'question', L(12, 31)), ...files]));
  assert.equal(shown.rowTotal, 43);
  assert.equal(shown.rows.length, PANEL.rows);
  assert.deepEqual(shown.rows[0].files, ['lib/file-1.js', 'lib/file-2.js', 'lib/file-3.js', 'lib/file-4.js', 'lib/file-5.js', 'lib/file-6.js']);
  assert.equal(shown.rows[0].more, 3);
  assert.equal(shown.rows[0].words, 'Edited 9 files in');
  assert.ok(shown.rows.every((row, i) => i === 0 || row.ts <= shown.rows[i - 1].ts), 'newest first');
  // The export asks for more.
  const all = sessionView(trail(crumbs), { running: false, parent: null, rows: Infinity, files: 50 });
  assert.equal(all.rows.length, 41);
});

test('trail words: outside names leave as one plain line with a cap', () => {
  const hostile = `Claude-1\n# Heading${ch(0x202e)}<img src=x onerror=alert(1)>[link](https://example.test)${ch(0x2028)}${'x'.repeat(200)}`;
  const shown = view(trail([
    enter(L(15, 0)),
    build(L(15, 1), `src/${'deep/'.repeat(40)}evil${ch(0x200b)}\r\nname.js`, { bucket: `src${ch(0x2066)}\n## x` }),
    drone(L(15, 2), 'launched', `drone\r\n${ch(0x202e)}`),
  ], { alias: hostile, model: `model\n${ch(0x200f)}${'m'.repeat(100)}`, title: hostile }));
  for (const text of [shown.ship, shown.model, shown.title, ...shown.rows.flatMap((row) => [row.object, row.planet ?? '', ...row.files])]) {
    assert.doesNotMatch(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, JSON.stringify(text));
  }
  // Markdown and HTML characters stay text here (the export escapes them; the panel sets textContent).
  assert.ok(shown.ship.startsWith('Claude-1 # Heading<img src=x onerror=alert(1)>[link]('), shown.ship);
  assert.equal(Array.from(shown.ship).length, NAME_CHARS);
  assert.ok(shown.ship.endsWith('…'));
  assert.equal(Array.from(shown.model).length, NAME_CHARS);
  const edit = shown.rows.find((row) => row.kind === 'edit');
  assert.equal(edit.planet, 'src ## x');
  assert.equal(Array.from(edit.files[0]).length, 120);
  assert.ok(edit.files[0].startsWith('…') && edit.files[0].endsWith('evil name.js'));
  assert.equal(shown.rows.find((row) => row.kind === 'drone').object, 'drone');
  assert.equal(view(trail([enter(L(15, 0))], { alias: `\n${ch(0x202e)}` })).ship, 'Unnamed ship');
  // A session with no model named has none, not the word "null".
  assert.equal(view(trail([enter(L(15, 0))], { model: null })).model, null);
  // A title is capped as the adapter caps one; a session with none, or none left once plain, has none.
  assert.equal(Array.from(shown.title).length, 120);
  assert.deepEqual([undefined, '', `\n${ch(0x202e)}`].map((title) => view(trail([enter(L(15, 0))], { title })).title), [null, null, null]);
});

test('trail words: a file edited again in a run is listed once, in the order first edited', () => {
  const crumbs = [enter(L(16, 0))];
  for (let i = 0; i < 3; i++) for (const file of ['src/a.js', 'src/b.js']) crumbs.push(build(L(16, 1) + crumbs.length * 1000, file));
  const [row] = view(trail(crumbs)).rows;
  assert.deepEqual([row.words, row.files, row.more], ['Edited 2 files in', ['src/a.js', 'src/b.js'], 0]);
});

test('trail words: a project\'s log is its sessions with crumbs, newest first, with a total and the parents\' names', () => {
  const sessions = [
    trail([enter(L(9, 0)), end(L(9, 10), 'done')], { session: 'old' }),
    // Started first, but its newest crumb is the newest of all.
    trail([enter(L(8, 0)), wait(L(8, 5), 'question', L(12, 0))], { session: 'long', alias: 'Codex-1', provider: 'codex' }),
    trail([enter(L(10, 0))], { session: 'child', alias: 'Codex-2', provider: 'codex', kind: 'drone', parent: 'long' }),
    trail([enter(L(11, 0))], { session: 'orphan', alias: 'Codex-3', provider: 'codex', kind: 'drone', parent: 'gone' }),
    trail([], { session: 'empty' }),
    trail([enter(L(13, 0))], { session: 'elsewhere', project: 'other' }),
  ];
  const running = (session) => session.session === 'child';
  const log = projectLog(sessions, 'orion-api', { running, rev: 7 });
  assert.deepEqual([log.rev, log.total], [7, 4]);
  assert.deepEqual(log.sessions.map((each) => [each.ship, each.parent, each.ending]), [
    ['Codex-1', null, 'unknown'], ['Codex-3', null, 'unknown'], ['Codex-2', 'Codex-1', 'running'], ['Claude-1', null, 'done'],
  ]);
  assert.deepEqual(projectLog(sessions, 'orion-api', { running, rev: 7, sessions: 2 }).sessions.length, 2);
  assert.deepEqual(projectLog(sessions, null, { running, rev: 7 }), { rev: 7, total: 0, sessions: [] });

  // A session's id is the same in every answer, apart from every other's, and names no id.
  const ids = log.sessions.map((each) => each.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(panelId(sessions[0]), panelId({ ...sessions[0], crumbs: [] }));
  for (const id of ids) assert.match(id, /^[0-9a-f]{16}$/);
  assert.doesNotMatch(JSON.stringify(log), /orion-api|"long"|"child"/);
});

test('trail words: a project\'s sessions with the time each reaches, and the parents the log holds; the log words each through `word`', () => {
  const sessions = [
    trail([enter(L(9, 0)), wait(L(9, 1), 'question', L(11, 0))], { session: 'long', alias: 'Codex-1', provider: 'codex' }),
    trail([enter(L(10, 0))], { session: 'child', alias: 'Codex-2', provider: 'codex', kind: 'drone', parent: 'long' }),
    trail([enter(L(13, 0))], { session: 'elsewhere', project: 'other' }),
  ];
  const { mine, parentOf } = projectSessions(sessions, 'orion-api');
  assert.deepEqual(mine.map(({ session, to }) => [session.session, to]), [['long', L(11, 0)], ['child', L(10, 0)]]);
  assert.deepEqual(mine.map(({ session }) => parentOf(session)), [null, 'Codex-1']);

  const asked = [];
  const word = (session, options) => { asked.push([session.session, options]); return { id: session.session }; };
  const log = projectLog(sessions, 'orion-api', { running: () => true, rev: 3, word });
  assert.deepEqual(log, { rev: 3, total: 2, sessions: [{ id: 'long' }, { id: 'child' }] });
  assert.deepEqual(asked, [
    ['long', { running: true, parent: null, rows: PANEL.rows, files: PANEL.files, planets: PANEL.planets, to: L(11, 0), root: null }],
    ['child', { running: true, parent: 'Codex-1', rows: PANEL.rows, files: PANEL.files, planets: PANEL.planets, to: L(10, 0), root: null }],
  ]);
  projectLog(sessions, 'orion-api', { running: () => true, rev: 3, root: '/srv/code/orion', word });
  assert.deepEqual(asked.slice(2).map(([, options]) => options.root), ['/srv/code/orion', '/srv/code/orion'], 'the project\'s path goes with each');
});

test('trail words: durations and spans', () => {
  assert.deepEqual([0, 59_999, 60_000, 4 * 60_000 + 5, 65 * 60_000, 120 * 60_000, 27 * 3600_000, 48 * 3600_000, -5].map(duration),
    ['under a minute', 'under a minute', '1 min', '4 min', '1 h 5 min', '2 h', '1 d 3 h', '2 d', 'under a minute']);
  assert.equal(view(trail([enter(L(14, 2))])).span, 'Dec 16 · 14:02');
  assert.equal(view(trail([enter(L(23, 50)), end(L(0, 20, 17), 'quiet')])).span, 'Dec 16 23:50 – Dec 17 00:20');
});

const stopsOf = (shown) => shown.route.stops.map((stop) => [stop.planet, stop.key]);

test('trail words: a session\'s route is its runs of edits on one planet, in time order, across all its crumbs', () => {
  const session = trail([
    enter(L(9, 0)),
    build(L(9, 1), 'src/a.js', { count: 2 }),
    work(L(9, 2), { Exploring: 4 }),
    wait(L(9, 3), 'permission', L(9, 4)),
    build(L(9, 5), 'src/b.js'), // other kinds between them do not split the run
    build(L(9, 6), 'docs/x.md', { isNew: true }),
    { ...build(L(9, 7), 'x.js'), file: null, bucket: '.', key: null }, // an edit no planet holds makes no stop, and splits nothing
    build(L(9, 8), 'docs/y.md', { count: 3 }),
    build(L(9, 9), 'src/c.js'), // a revisit is a stop of its own
    build(L(9, 10), 'README.md', { bucket: '(root)' }),
    end(L(9, 20), 'done'),
  ]);
  const shown = view(session);
  assert.deepEqual(stopsOf(shown), [['src', 'src'], ['docs', 'docs'], ['src', 'src'], ['(root)', '(root)']]);
  assert.deepEqual(Object.keys(shown.route.stops[0]).sort(), ['key', 'planet'], 'a stop is only the planet it went to');
  assert.equal(shown.route.earlier, 0);
  // The route reaches past the newest rows the panel gets.
  const long = view(trail(Array.from({ length: PANEL.rows + 10 }, (_, i) => [build(L(10, i), `p${i % 2}/a.js`), end(L(10, i) + 1000, 'done')]).flat()));
  assert.equal(long.rows.length, PANEL.rows);
  assert.equal(long.route.stops.length, ROUTE_STOPS);
  // A session with no edit on a planet has an empty route.
  assert.deepEqual(view(trail([enter(L(9, 0)), work(L(9, 1), { Exploring: 1 }), end(L(9, 2), 'done')])).route, { stops: [], earlier: 0, cut: false });
});

test('trail words: a route is cut only when the log let go of some of what it held of the session', () => {
  const crumbs = [enter(L(9, 0)), build(L(9, 1), 'src/a.js'), build(L(9, 2), 'docs/b.md')];
  // Kept from the first time the log saw it, nothing dropped: not cut, and the route has no field
  // that says where the session started (it may have been under way when the app first saw it).
  assert.deepEqual(view(trail(crumbs)).route, { stops: [{ key: 'src', planet: 'src' }, { key: 'docs', planet: 'docs' }], earlier: 0, cut: false });
  // A cap dropped crumbs: fewer than ROUTE_STOPS kept, so nothing is counted earlier; only `cut` says so.
  assert.equal(view(trail(crumbs, { dropped: 40 })).route.cut, true);
  // A day dropped for age, or for the total, takes the first time the log saw it and counts nothing dropped.
  assert.equal(view(trail(crumbs.slice(1))).route.cut, true, 'the first enter is gone');
  assert.equal(view(trail([enter(L(9, 0), true), ...crumbs.slice(1)])).route.cut, true, 'a coming back is not the first enter');
});

test('trail words: case-twin folders share a key but are two planets, two stops', () => {
  const shown = view(trail([
    build(L(9, 1), 'Docs/a.md', { bucket: 'Docs' }),
    { ...build(L(9, 2), 'docs/b.md'), key: 'Docs' },
  ]));
  assert.deepEqual(stopsOf(shown), [['Docs', 'Docs'], ['docs', 'Docs']]);
});

test('trail words: a route keeps its newest stops and counts the earlier ones; its names are plain capped lines', () => {
  const crumbs = Array.from({ length: ROUTE_STOPS + 5 }, (_, i) => build(L(11, 0) + i * 60_000, `p${i}/a.js`));
  const shown = view(trail(crumbs));
  assert.equal(ROUTE_STOPS, 30);
  assert.deepEqual([shown.route.stops.length, shown.route.earlier], [ROUTE_STOPS, 5]);
  assert.deepEqual([shown.route.stops[0].planet, shown.route.stops.at(-1).planet], ['p5', `p${ROUTE_STOPS + 4}`], 'the newest kept, oldest first');
  const long = `x${'y'.repeat(80)}`;
  const named = view(trail([build(L(9, 1), `${long}/a.js`)]));
  assert.equal(Array.from(named.route.stops[0].planet).length, NAME_CHARS);
  assert.equal(named.route.stops[0].planet, named.rows[0].planet, 'named as its rows name it');
  assert.equal(JSON.stringify(named.route).includes('orion-api'), false, 'no project id');
  assert.equal(JSON.stringify(named.route).includes('s-1'), false, 'no session id');
});
