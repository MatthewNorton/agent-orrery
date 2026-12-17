'use strict';

// Which files of a Codex build a session counts (src/main/universe/builds.js), the same in the
// live Tracker and in history, and how far a session's record of them goes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  COUNTED_FILES_LIMIT, COUNTED_BUILDS_LIMIT, FEED_FILE_CHARS, createCountedBuilds, uncountedBuildFiles,
} = require('../src/main/universe/builds');
const { MAX_BUILD_FILES } = require('../src/main/transcripts/codex');
const { createHistoryModel } = require('../src/main/history/model');
const {
  SEC, T0, CODEX_SESSION: THREAD, CODEX_SHIP_ID, codexLaterFile, appendJsonl, createWorld, ofType, posixPath, shipBuilds,
  claude, codex,
} = require('./support/transcripts');
const { runBoth } = require('./support/both-models');
const { startCodex } = require('./support/live-session');

const src = (dir, name) => path.join(dir, 'src', name);
const many = (dir, prefix, count) => Array.from({ length: count }, (_, i) => src(dir, `${prefix}-${i}.js`));
const builds = (side) => ofType(side.events, 'build').map((event) => posixPath(event.file)).sort();
const PROJECT = { path: '/work/demo' };
const named = (prefix, count = MAX_BUILD_FILES) => Array.from({ length: count }, (_, i) => `/work/demo/${prefix}/${i}.js`);
// Builds of a full record each that pass the file limit.
const FILLS = Math.ceil(COUNTED_FILES_LIMIT / MAX_BUILD_FILES) + 1;

test('builds: past its file limit a session forgets the files of the builds named longest ago, and still counts those builds', () => {
  const counted = createCountedBuilds();
  for (let i = 0; i < FILLS; i++) {
    // The record that passes the limit counts its files in full first.
    assert.equal(uncountedBuildFiles(counted, PROJECT, { callId: `call-${i}`, files: named(`b${i}`) }).length, MAX_BUILD_FILES);
    assert.ok(counted.files <= COUNTED_FILES_LIMIT);
  }
  assert.deepEqual([counted.keys.size, counted.kept.has('id:call-0')], [FILLS, false]);
  assert.equal(uncountedBuildFiles(counted, PROJECT, { callId: 'call-0', files: named('b0') }).length, 0);
  assert.equal(uncountedBuildFiles(counted, PROJECT, { callId: 'call-0', files: named('other') }).length, 0);
  assert.equal(uncountedBuildFiles(counted, PROJECT, { callId: `call-${FILLS - 1}`, files: named(`b${FILLS - 1}`) }).length, 0);
});

test('builds: one id that names more files than the limit across its records counts up to the record that passes it, then none', () => {
  const counted = createCountedBuilds();
  let total = 0;
  for (let i = 0; i <= FILLS; i++) total += uncountedBuildFiles(counted, PROJECT, { callId: 'same', files: named(`c${i}`) }).length;
  assert.equal(total, FILLS * MAX_BUILD_FILES);
  assert.deepEqual([counted.keys.size, counted.kept.size, counted.files], [1, 0, 0]);
});

test('builds: past its build limit a session drops the build named longest ago, which counts its files again if named again', () => {
  const counted = createCountedBuilds();
  const build = (i) => ({ callId: `k${i}`, files: [`/work/demo/${i}.js`] });
  for (let i = 0; i <= COUNTED_BUILDS_LIMIT; i++) uncountedBuildFiles(counted, PROJECT, build(i));
  assert.deepEqual([counted.keys.size, counted.keys.has('id:k0'), counted.files], [COUNTED_BUILDS_LIMIT, false, COUNTED_FILES_LIMIT]);
  // k1 forgot its file but is still counted; naming it makes it the most recent.
  assert.equal(uncountedBuildFiles(counted, PROJECT, build(1)).length, 0);
  assert.equal(uncountedBuildFiles(counted, PROJECT, build(0)).length, 1);
  // Naming k0 again dropped k2, the build named longest ago by then.
  assert.equal(uncountedBuildFiles(counted, PROJECT, build(2)).length, 1);
  assert.equal(uncountedBuildFiles(counted, PROJECT, build(1)).length, 0);
});

test('builds: a failed build counts no file and is not noted, so its id counts files later; a failure of a counted id changes nothing', () => {
  const counted = createCountedBuilds();
  const [a, b] = ['/work/demo/a.js', '/work/demo/b.js'];
  assert.deepEqual(uncountedBuildFiles(counted, PROJECT, { callId: 'x', success: false, files: [a] }), []);
  assert.equal(counted.keys.size, 0);
  assert.deepEqual(uncountedBuildFiles(counted, PROJECT, { callId: 'x', files: [a, b] }), ['a.js', 'b.js']);
  assert.deepEqual(uncountedBuildFiles(counted, PROJECT, { callId: 'y', files: [a] }), ['a.js']);
  assert.deepEqual(uncountedBuildFiles(counted, PROJECT, { callId: 'y', success: false, files: [b] }), []);
  assert.deepEqual(uncountedBuildFiles(counted, PROJECT, { callId: 'y', files: [a, b] }), ['b.js']);
  assert.deepEqual([counted.keys.size, counted.files], [2, 4]);
});

test('builds: a failed build counts no file in either model, and a later build with its id counts its files', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.codexFile(), [codex.meta(T0, THREAD, dir)], T0);
  const { tracker } = world.live();
  tracker.scan(true);
  const build = (success, ts) => ({ type: 'build', provider: 'codex', sessionId: THREAD, callId: 'x', success, files: [src(dir, 'a.js')], ts });
  tracker.applyProviderSignals([build(false, T0 + SEC), build(true, T0 + 2 * SEC)], [...tracker.files.values()][0]);
  const history = createHistoryModel({ batchSize: 1e9, onBatch: () => {}, preferredProjectId: () => null });
  const entry = { sessionId: THREAD, projectPath: dir, kind: 'main', parentSessionId: null, projectIdHint: null };
  for (const signal of [build(false, T0 + SEC), build(true, T0 + 2 * SEC)]) {
    history.applyRecord({ ts: signal.ts, provider: 'codex', sourceKey: `codex:${THREAD}`, offset: 0, ordinal: 0, entry, signal }, false);
  }
  for (const snapshot of [tracker.snapshot(), history.snapshot()]) assert.deepEqual(shipBuilds(snapshot), [[CODEX_SHIP_ID, 1]]);
});

test('builds: live keys a build with neither an id nor a time by the time it gives the build, so one file built at two times counts twice', (t) => {
  const { tracker, world, dir } = startCodex(t);
  const tail = [...tracker.files.values()][0];
  const build = { type: 'build', provider: 'codex', sessionId: THREAD, files: [src(dir, 'a.js')] };
  for (const at of [T0 + SEC, T0 + 2 * SEC]) {
    world.clock.set(at);
    tracker.applyProviderSignals([build], tail);
  }
  assert.deepEqual(shipBuilds(tracker.snapshot()), [[CODEX_SHIP_ID, 2]]);
});

test('builds: a later rollout that copies a session past its file limit counts none of it again, in both models', async (t) => {
  // Builds of 64 files, enough of them to pass the limit.
  const count = Math.ceil(COUNTED_FILES_LIMIT / 64) + 1;
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => {
      const copied = (from) => Array.from({ length: count },
        (_, i) => codex.fileChanged(T0 + (from + i) * SEC, `item-${i}`, many(dir, `b${i}`, 64)));
      return [
        { file: world.codexFile(), records: [codex.meta(T0, THREAD, dir), ...copied(1)] },
        { file: codexLaterFile(world), records: [codex.laterMeta(T0, dir), ...copied(count + 1)] },
      ];
    },
  });
  for (const side of [live, replay]) assert.deepEqual(shipBuilds(side.snapshot), [[CODEX_SHIP_ID, count * 64]]);
});

test('builds: one id counts every file its records name, up to the adapter\'s limit for each record, whichever comes first, in both models', async (t) => {
  for (const order of ['all first', 'one first']) {
    await t.test(order, async (st) => {
      const { live, replay } = await runBoth(st, {
        provider: 'codex',
        records: (dir) => {
          const all = codex.fileChanged(T0 + 1 * SEC, 'item-big', many(dir, 'f', 65));
          const one = codex.fileChanged(T0 + 2 * SEC, 'item-big', [src(dir, 'f-64.js')]);
          return [codex.meta(T0, THREAD, dir), ...(order === 'all first' ? [all, one] : [{ ...one, timestamp: all.timestamp }, { ...all, timestamp: one.timestamp }])];
        },
      });
      for (const side of [live, replay]) assert.deepEqual(shipBuilds(side.snapshot), [[CODEX_SHIP_ID, 65]]);
    });
  }
});

test('builds: a record that names more files than the adapter gives counts that many in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    records: (dir) => [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-many', many(dir, 'f', MAX_BUILD_FILES + 10))],
  });
  for (const side of [live, replay]) assert.deepEqual(shipBuilds(side.snapshot), [[CODEX_SHIP_ID, MAX_BUILD_FILES]]);
});

test('builds: an edit with no item id that two rollouts record at one time, naming its files in another order, counts once in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [
        codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, undefined, [src(dir, 'a.js'), src(dir, 'b.js')]),
      ] },
      { file: codexLaterFile(world), records: [
        codex.laterMeta(T0, dir), codex.fileChanged(T0 + 1 * SEC, undefined, [src(dir, 'b.js'), src(dir, 'a.js')]),
      ] },
    ],
  });
  for (const side of [live, replay]) assert.deepEqual(builds(side), ['src/a.js', 'src/b.js']);
});

test('builds: an edit with no item id is keyed by its own time, even after a later record in its rollout, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [
        codex.meta(T0, THREAD, dir),
        codex.fileChanged(T0 + 5 * SEC, undefined, [src(dir, 'a.js')]),
        codex.fileChanged(T0 + 3 * SEC, undefined, [src(dir, 'b.js')]),
      ] },
      { file: codexLaterFile(world), records: [
        codex.laterMeta(T0, dir),
        codex.fileChanged(T0 + 3 * SEC, undefined, [src(dir, 'b.js')]),
        codex.event(T0 + 6 * SEC, 'task_complete'),
      ] },
    ],
  });
  for (const side of [live, replay]) assert.deepEqual(builds(side), ['src/a.js', 'src/b.js']);
});

test('builds: one id naming a file in another spelling counts it once, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    records: (dir) => {
      const spellings = process.platform === 'win32'
        ? [src(dir, 'a.js'), `${dir.replaceAll('\\', '/')}/src/a.js`, `${dir}\\src\\.\\a.js`, src(dir.toUpperCase(), 'A.JS')]
        : [src(dir, 'a.js'), `${dir}//src/./a.js`];
      return [codex.meta(T0, THREAD, dir),
        ...spellings.map((file, i) => codex.fileChanged(T0 + (i + 1) * SEC, 'item-c2', [file]))];
    },
  });
  for (const side of [live, replay]) assert.deepEqual(shipBuilds(side.snapshot), [[CODEX_SHIP_ID, 1]]);
});

test('builds: a project with a Windows path counts a file once in any casing or separator, on any host', () => {
  const windows = { path: 'C:\\work\\demo' };
  const counted = createCountedBuilds();
  assert.deepEqual(uncountedBuildFiles(counted, windows, { callId: 'c', files: ['C:\\work\\demo\\src\\A.JS', 'C:\\work\\demo\\src/a.js'] }),
    ['src/A.JS']);
  assert.deepEqual(uncountedBuildFiles(counted, windows, { callId: 'c', files: ['c:/WORK/demo/src/a.js'] }), []);
  assert.equal(uncountedBuildFiles(createCountedBuilds(), PROJECT,
    { callId: 'c', files: ['/work/demo/src/A.JS', '/work/demo/src/a.js'] }).length, 2);
});

test('builds: a build that names no file in the project counts none and still moves its ship on; its id may count a file later, in both models', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const file = world.codexFile();
  appendJsonl(file, [codex.meta(T0, THREAD, dir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);
  take();
  world.clock.set(T0 + 10 * SEC);
  // Written before the time its record gives, so only the record moves the ship on to it.
  appendJsonl(file, [codex.fileChanged(T0 + 10 * SEC, 'item-x', [path.join(world.root, 'elsewhere', 'x.js')])], T0 + 5 * SEC);
  tracker.pollFiles();
  const { source } = world.replay();
  await source.index();
  await source.seek(T0 + 10 * SEC);
  for (const snapshot of [tracker.snapshot(), source.snapshot()]) {
    const ship = snapshot.ships.find((item) => item.id === CODEX_SHIP_ID);
    assert.deepEqual([ship.builds, ship.lastEvent], [0, T0 + 10 * SEC]);
  }

  world.clock.set(T0 + 11 * SEC);
  appendJsonl(file, [codex.fileChanged(T0 + 11 * SEC, 'item-x', [src(dir, 'a.js')])], T0 + 11 * SEC);
  tracker.pollFiles();
  assert.deepEqual(shipBuilds(tracker.snapshot()), [[CODEX_SHIP_ID, 1]]);
  const later = world.replay().source;
  await later.index();
  await later.seek(T0 + 11 * SEC);
  assert.deepEqual(shipBuilds(later.snapshot()), [[CODEX_SHIP_ID, 1]]);
});

test('builds: a build named again with nothing new to count still moves its ship on, in both models', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const file = world.codexFile();
  appendJsonl(file, [codex.meta(T0, THREAD, dir)], T0);
  const { tracker } = world.live();
  tracker.scan(true);
  world.clock.set(T0 + 10 * SEC);
  // Written before the second record's time, so only that record moves the ship on to it.
  appendJsonl(file, [
    codex.fileChanged(T0 + 1 * SEC, 'item-x', [src(dir, 'a.js')]),
    codex.fileChanged(T0 + 10 * SEC, 'item-x', [src(dir, 'a.js')]),
  ], T0 + 5 * SEC);
  tracker.pollFiles();
  const { source } = world.replay();
  await source.index();
  await source.seek(T0 + 10 * SEC);
  for (const snapshot of [tracker.snapshot(), source.snapshot()]) {
    const ship = snapshot.ships.find((item) => item.id === CODEX_SHIP_ID);
    assert.deepEqual([ship.builds, ship.lastEvent], [1, T0 + 10 * SEC]);
  }
});

test('builds: Claude edits keep their own count: history counts a tool call once, by its id, and live each of its records', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'claude',
    records: (dir) => [
      claude.prompt(dir, T0),
      claude.tool(dir, T0 + 1 * SEC, 'toolu_edit', 'Edit', { file_path: src(dir, 'a.js') }),
      claude.result(dir, T0 + 2 * SEC, 'toolu_edit'),
      claude.tool(dir, T0 + 3 * SEC, 'toolu_edit', 'Edit', { file_path: src(dir, 'b.js') }),
      claude.result(dir, T0 + 4 * SEC, 'toolu_edit'),
      claude.tool(dir, T0 + 5 * SEC, 'toolu_both', 'MultiEdit', { file_path: src(dir, 'C.js') }),
      claude.result(dir, T0 + 6 * SEC, 'toolu_both'),
      claude.tool(dir, T0 + 7 * SEC, 'toolu_both', 'MultiEdit', { file_path: src(dir, 'c.js') }),
      claude.result(dir, T0 + 8 * SEC, 'toolu_both'),
    ],
  });
  assert.deepEqual(builds(live), ['src/C.js', 'src/a.js', 'src/b.js', 'src/c.js']);
  assert.deepEqual(builds(replay), ['src/C.js', 'src/a.js']);
});

test('builds: the feed names a build\'s file and a new planet\'s folder as one plain line, the file cut to its end, in live and in history', async (t) => {
  const deep = Array.from({ length: 40 }, (_, at) => `folder-${at}`);
  const { live, replay } = await runBoth(t, {
    provider: 'claude',
    records: (dir) => [
      claude.prompt(dir, T0),
      claude.tool(dir, T0 + 1 * SEC, 'toolu_a', 'Edit', { file_path: src(dir, 'a\u202Egnp.js') }),
      claude.result(dir, T0 + 2 * SEC, 'toolu_a'),
      claude.tool(dir, T0 + 3 * SEC, 'toolu_b', 'Edit', { file_path: path.join(dir, 'src', ...deep, 'last.js') }),
      claude.result(dir, T0 + 4 * SEC, 'toolu_b'),
      claude.tool(dir, T0 + 5 * SEC, 'toolu_c', 'Edit', { file_path: path.join(dir, 'x\u202Egnp', 'c.js') }),
      claude.result(dir, T0 + 6 * SEC, 'toolu_c'),
    ],
  });
  for (const [name, side] of [['live', live], ['history', replay]]) {
    const all = ofType(side.events, 'feed').map((event) => event.entry.text);
    assert.deepEqual(all.filter((text) => /[\p{C}]/u.test(text)), [], name);
    assert.deepEqual(all.filter((text) => text.startsWith('Planet formation')),
      ['Planet formation started: src in demo', 'Planet formation started: xgnp in demo'], name);
    const lines = ofType(side.events, 'feed').map((event) => event.entry.text).filter((text) => text.includes(' building '));
    assert.equal(lines.length, 3, name);
    assert.equal(posixPath(lines[0]), 'Claude-1 building src/agnp.js in demo', name);
    const shown = lines[1].slice('Claude-1 building '.length, -' in demo'.length);
    assert.equal(Array.from(shown).length, FEED_FILE_CHARS, name);
    assert.match(posixPath(shown), /^….*folder-39\/last\.js$/, name);
    // The build itself keeps the whole path: only the feed's line is cut.
    assert.ok(posixPath(ofType(side.events, 'build')[1].file).startsWith('src/folder-0/folder-1/'), name);
  }
});
