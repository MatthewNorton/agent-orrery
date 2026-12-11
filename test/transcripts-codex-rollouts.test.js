'use strict';

// Which session a Codex rollout is (src/main/transcripts/codex.js), and how the live Tracker
// (src/main/live/codex-source.js) and the history index (src/main/history/index-builder.js) read a
// thread with more than one rollout. Codex names a thread's rollout `rollout-<time>-<thread>.jsonl`
// and a later rollout of the same thread `rollout-<time>-<thread>_<rollout>.jsonl`; the later
// one's session_meta names the thread and keeps a prefix of the earlier one by reference.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  codexSessionIdFromFilename, codexRolloutName, codexOwnMeta, codexParentSessionId,
} = require('../src/main/transcripts/codex');
const { resolveTerminalTarget } = require('../src/main/terminal/target');
const {
  SEC, MIN, T0, CODEX_SESSION, CODEX_SHIP_ID, codexShipId, appendJsonl, createWorld, ofType, posixPath, codex,
} = require('./support/transcripts');
const { runBoth } = require('./support/both-models');
const { HEAD_BLOCK_BYTES } = require('../src/main/history/jsonl');

const THREAD = CODEX_SESSION;
const LATER = '019f0000-0000-7000-8000-000000000299';
const PARENT = '019f0000-0000-7000-8000-000000000111';
const FORK = '019f0000-0000-7000-8000-000000000333';
const OTHER = '019f0000-0000-7000-8000-000000000444';

// A later rollout's session_meta as Codex writes it: the thread's own id, the thread it was forked
// from, and the prefix of the thread's earlier rollout it keeps.
const laterMeta = (ts, dir, extra = {}) => codex.meta(ts, THREAD, dir, {
  forked_from_id: PARENT, history_mode: 'paginated',
  history_base: { thread_id: THREAD, end_ordinal_exclusive: 885, end_byte_offset: 4096 }, ...extra,
});
const laterFile = (world) => world.codexFile(`${THREAD}_${LATER}`);
const edit = (dir, name) => [path.join(dir, 'src', name)];
const builds = (side) => ofType(side.events, 'build')
  .map((event) => [event.shipId, posixPath(event.file)]).sort();
const ships = (snapshot) => snapshot.ships.map((ship) => [ship.id, ship.builds]).sort();

test('codex rollout names: a later rollout names its thread; any other name gives its last UUID, as before, or is told apart by its leaf and own session', () => {
  for (const dir of ['/home/u/.codex/sessions/2026/07/21/', 'C:\\Users\\u\\.codex\\sessions\\2026\\07\\21\\']) {
    assert.equal(codexSessionIdFromFilename(`${dir}rollout-2026-07-21T12-00-00-${THREAD}.jsonl`), THREAD);
    assert.equal(codexSessionIdFromFilename(`${dir}rollout-2026-07-21T12-00-00-${THREAD}_${LATER}.jsonl`), THREAD);
    assert.equal(codexSessionIdFromFilename(
      `${dir}rollout-2026-07-21T12-00-00-${THREAD.toUpperCase()}_${LATER.toUpperCase()}.jsonl`), THREAD);
    for (const [leaf, key] of [
      [`rollout-2026-07-21T12-00-00-${THREAD.toUpperCase()}_${LATER}.jsonl`, `${THREAD}/${LATER}`],
      [`rollout-2026-07-21T12-00-00-${THREAD.toUpperCase()}.jsonl`, THREAD],
      ['Some-Session.jsonl', `file:some-session.jsonl:${OTHER}`],
    ]) assert.equal(codexRolloutName(`${dir}${leaf}`).rolloutKey(OTHER), key, leaf);
  }
  for (const leaf of [
    `rollout-mixed-${THREAD}_${LATER}.jsonl`, `${THREAD}_${LATER}.jsonl`,
    `rollout-2026-07-21T12-00-00-${THREAD}_${LATER}.jsonl.bak`, `rollout-2026-07-21T12-00-00-${THREAD}__${LATER}.jsonl`,
  ]) {
    assert.equal(codexSessionIdFromFilename(leaf), LATER, leaf);
    assert.equal(codexRolloutName(leaf).rolloutKey(OTHER), LATER, leaf);
  }
  assert.equal(codexSessionIdFromFilename(null), null);
});

test('codex rollout names: two files whose names give no id, with one leaf in either case and one own session, are one rollout wherever they sit', () => {
  const keys = [
    '/home/u/.codex/sessions/2026/07/21/Some-Session.jsonl', '/home/u/.codex/archived_sessions/some-session.jsonl',
    'C:\\Users\\u\\.codex\\sessions\\2026\\07\\22\\SOME-SESSION.jsonl',
  ].map((file) => codexRolloutName(file).rolloutKey(OTHER));
  assert.deepEqual(keys, Array(3).fill(`file:some-session.jsonl:${OTHER}`));
  assert.notEqual(codexRolloutName('Some-Session.jsonl').rolloutKey(FORK), keys[0], 'another own session is another rollout');
});

test('codex: a session id or parent reference that is a UUID is kept in lower case, any other as written', () => {
  const upper = PARENT.toUpperCase();
  assert.equal(codexParentSessionId({ parent_thread_id: upper }), PARENT);
  assert.equal(codexParentSessionId({ source: { subagent: { thread_spawn: { parent_thread_id: upper } } } }), PARENT);
  assert.equal(codexParentSessionId({ forked_from_id: 'Parent-X' }), 'Parent-X');
  const meta = (id) => ({ type: 'session_meta', payload: { id, cwd: '/work/demo' } });
  assert.equal(codexOwnMeta([meta(upper)], null).sessionId, PARENT);
  assert.equal(codexOwnMeta([meta('Some-Session')], null).sessionId, 'Some-Session');
  assert.equal(codexOwnMeta([meta(OTHER), meta(upper)], PARENT).sessionId, PARENT);
  assert.equal(codexOwnMeta([meta(OTHER)], PARENT), null);
});

test('codex: a later rollout whose thread has no other rollout on disk is that thread, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: laterFile(world), records: [
        laterMeta(T0, dir),
        codex.event(T0 + 1 * SEC, 'task_started'),
        codex.call(T0 + 2 * SEC, 'call-exec', 'exec'),
        codex.fileChanged(T0 + 3 * SEC, 'item-later', edit(dir, 'later.js')),
      ] },
      // A fork of the thread keeps a prefix of the later rollout, by the later rollout's id.
      { file: world.codexFile(FORK), records: [
        codex.meta(T0, FORK, dir, {
          forked_from_id: THREAD, history_mode: 'paginated',
          history_base: { thread_id: LATER, end_ordinal_exclusive: 900, end_byte_offset: 8192 },
        }),
        codex.fileChanged(T0 + 4 * SEC, 'item-fork', edit(dir, 'fork.js')),
      ] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/later.js'], [codexShipId(FORK), 'src/fork.js']]);
    assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 1], [codexShipId(FORK), 1]]);
  }
});

test('codex: a thread\'s first and later rollouts are one ship and both are read, in both models', async (t) => {
  const layouts = {
    'same folder': (world) => world.codexFile(),
    'earlier folder': (world) => path.join(world.codexRoot, '2026', '07', '20', `rollout-2026-07-20T09-00-00-${THREAD}.jsonl`),
  };
  for (const [name, firstFile] of Object.entries(layouts)) {
    await t.test(name, async (st) => {
      const run = await runBoth(st, {
        files: (dir, world) => [
          { file: firstFile(world), records: [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-first', edit(dir, 'first.js'))] },
          { file: laterFile(world), records: [laterMeta(T0, dir), codex.fileChanged(T0 + 2 * SEC, 'item-later', edit(dir, 'later.js'))] },
        ],
      });
      for (const side of [run.live, run.replay]) {
        assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/first.js'], [CODEX_SHIP_ID, 'src/later.js']]);
        assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 2]]);
      }
      const { tracker } = run.live;
      tracker.scan(false);
      assert.deepEqual([...tracker.files].map(([file, tail]) => file === tail.path).sort(), [true, true],
        'each rollout keeps its own tail across scans');
      assert.equal(resolveTerminalTarget(tracker, CODEX_SHIP_ID).session.transcriptPath, laterFile(run.world),
        'Open Terminal asks about the newest rollout');
    });
  }
});

test('codex: a patch that two rollouts of one thread both record counts once in either model', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-shared', edit(dir, 'a.js'))] },
      { file: laterFile(world), records: [
        laterMeta(T0, dir),
        codex.fileChanged(T0 + 2 * SEC, 'item-shared', edit(dir, 'a.js')),
        codex.fileChanged(T0 + 3 * SEC, 'item-own', edit(dir, 'b.js')),
      ] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/a.js'], [CODEX_SHIP_ID, 'src/b.js']]);
    assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 2]]);
  }
});

test('codex: a later rollout that reuses an item id of the thread\'s first rollout for another file hides neither file, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-x', edit(dir, 'a.js'))] },
      { file: laterFile(world), records: [laterMeta(T0, dir), codex.fileChanged(T0 + 2 * SEC, 'item-x', edit(dir, 'b.js'))] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/a.js'], [CODEX_SHIP_ID, 'src/b.js']]);
    assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 2]]);
  }
});

test('codex: a rollout named as a thread\'s later rollout but whose session_meta names another id is read by neither model, and hides nothing', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-first', edit(dir, 'first.js'))] },
      { file: world.codexFile(OTHER), records: [codex.meta(T0, OTHER, dir), codex.fileChanged(T0 + 1 * SEC, 'item-other', edit(dir, 'other.js'))] },
      // It claims its own rollout id, then another session's.
      { file: laterFile(world), atStartup: 2, records: [
        codex.meta(T0, LATER, dir), codex.meta(T0, OTHER, dir),
        codex.fileChanged(T0 + 2 * SEC, 'item-claim', edit(dir, 'claimed.js')),
      ] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/first.js'], [codexShipId(OTHER), 'src/other.js']]);
    assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 1], [codexShipId(OTHER), 1]]);
  }
});

test('codex: a session_meta id in capitals reads as the id in the rollout\'s name, so a thread whose metas differ in case is one ship in both models', async (t) => {
  const upper = THREAD.toUpperCase();
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(), records: [codex.meta(T0, upper, dir), codex.fileChanged(T0 + 1 * SEC, 'item-first', edit(dir, 'first.js'))] },
      { file: laterFile(world), records: [laterMeta(T0, dir), codex.fileChanged(T0 + 2 * SEC, 'item-later', edit(dir, 'later.js'))] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/first.js'], [CODEX_SHIP_ID, 'src/later.js']]);
    assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 2]]);
  }
});

test('codex: a rollout named with no UUID is the session of its first session_meta, which Codex writes first, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [{ file: path.join(path.dirname(world.codexFile()), 'Some-Session.jsonl'), atStartup: 2, records: [
      codex.meta(T0, 'parent-x', dir), codex.meta(T0, 'Some-Session', dir),
      codex.fileChanged(T0 + 1 * SEC, 'item-1', edit(dir, 'a.js')),
    ] }],
  });
  for (const side of [live, replay]) assert.deepEqual(builds(side), [[codexShipId('parent-x'), 'src/a.js']]);
});

test('codex: a subagent whose ids are in capitals is its parent\'s drone in both models, and Open Terminal on it asks about the parent', async (t) => {
  const child = '019f0000-0000-7000-8000-000000000555';
  const run = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(PARENT), records: [
        codex.meta(T0, PARENT.toUpperCase(), dir), codex.fileChanged(T0 + 1 * SEC, 'item-parent', edit(dir, 'parent.js')),
      ] },
      { file: world.codexFile(child), records: [
        codex.meta(T0 + 2 * SEC, child.toUpperCase(), dir, { thread_source: 'subagent', parent_thread_id: PARENT.toUpperCase() }),
        codex.fileChanged(T0 + 3 * SEC, 'item-child', edit(dir, 'child.js')),
      ] },
    ],
  });
  for (const shipsById of [run.live.tracker.ships, run.replay.source._model.state.ships]) {
    const drone = shipsById.get(codexShipId(child));
    assert.deepEqual([drone.kind, drone.parentName], ['drone', shipsById.get(codexShipId(PARENT)).name]);
  }
  assert.equal(resolveTerminalTarget(run.live.tracker, codexShipId(child)).session.transcriptPath, run.world.codexFile(PARENT));
});

test('codex: a session_meta is read when its line ends within the head both models read, and not one byte past it', async (t) => {
  const lineBytes = (record) => Buffer.byteLength(JSON.stringify(record)) + 1;
  for (const past of [0, 1]) await t.test(past ? 'one byte past' : 'within', async (t) => {
    const { live, replay } = await runBoth(t, {
      files: (dir, world) => {
        const meta = codex.meta(T0, THREAD, dir);
        const filler = { ...codex.event(T0, 'task_started'), note: '' };
        filler.note = 'x'.repeat(HEAD_BLOCK_BYTES + past - lineBytes(filler) - lineBytes(meta));
        return [{ file: world.codexFile(), atStartup: 2, records: [
          filler, meta, codex.fileChanged(T0 + 1 * SEC, 'item-1', edit(dir, 'a.js')),
        ] }];
      },
    });
    for (const side of [live, replay]) assert.deepEqual(builds(side), past ? [] : [[CODEX_SHIP_ID, 'src/a.js']]);
  });
});

test('codex: a rollout whose first line, its session_meta, is longer than that head is read by neither model', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [{ file: world.codexFile(), records: [
      codex.meta(T0, THREAD, dir, { base_instructions: { text: 'x'.repeat(HEAD_BLOCK_BYTES) } }),
      codex.fileChanged(T0 + 1 * SEC, 'item-1', edit(dir, 'a.js')),
    ] }],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), []);
    assert.deepEqual(ships(side.snapshot), []);
  }
});

test('codex: a file whose content names an id shaped like a later rollout\'s key does not take that rollout\'s place, in both models', async (t) => {
  const lookalike = `${THREAD}_${LATER}`;
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: laterFile(world), records: [laterMeta(T0, dir), codex.fileChanged(T0 + 1 * SEC, 'item-later', edit(dir, 'later.js'))] },
      // No UUID in its name, so its content names its session; it sorts before the rollout.
      { file: path.join(path.dirname(laterFile(world)), 'a-copy.jsonl'), records: [
        codex.meta(T0, lookalike, dir), codex.fileChanged(T0 + 2 * SEC, 'item-copy', edit(dir, 'copy.js')),
      ] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/later.js'], [codexShipId(lookalike), 'src/copy.js']]);
  }
});

test('codex: a file with no UUID in its name whose session_meta names a thread hides none of the thread\'s rollouts, in both models', async (t) => {
  for (const named of [THREAD, THREAD.toUpperCase()]) await t.test(named, async (t) => {
    const { live, replay } = await runBoth(t, {
      files: (dir, world) => [
        { file: world.codexFile(), records: [codex.meta(T0, THREAD, dir), codex.fileChanged(T0 + 1 * SEC, 'item-1', edit(dir, 'a.js'))] },
        // Sorts before the thread's rollout in both models' order.
        { file: path.join(path.dirname(world.codexFile()), '0.jsonl'), records: [
          codex.meta(T0, named, dir), codex.fileChanged(T0 + 2 * SEC, 'item-2', edit(dir, 'b.js')),
        ] },
      ],
    });
    for (const side of [live, replay]) {
      assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/a.js'], [CODEX_SHIP_ID, 'src/b.js']]);
      assert.deepEqual(ships(side.snapshot), [[CODEX_SHIP_ID, 2]]);
    }
  });
});

test('codex: records a later rollout holds before its own session_meta count for no session, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(PARENT), records: [codex.meta(T0, PARENT, dir), codex.fileChanged(T0 + 1 * SEC, 'item-parent', edit(dir, 'parent.js'))] },
      { file: laterFile(world), atStartup: 4, records: [
        codex.meta(T0, PARENT, dir),
        codex.fileChanged(T0, 'item-parent', edit(dir, 'parent.js')),
        codex.fileChanged(T0, 'item-parent-2', edit(dir, 'parent-2.js')),
        laterMeta(T0, dir),
        codex.fileChanged(T0 + 2 * SEC, 'item-later', edit(dir, 'later.js')),
      ] },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(builds(side), [[codexShipId(PARENT), 'src/parent.js'], [CODEX_SHIP_ID, 'src/later.js']]);
    assert.deepEqual(ships(side.snapshot), [[codexShipId(PARENT), 1], [CODEX_SHIP_ID, 1]]);
  }
});

test('codex: a later rollout whose history_base names another session is still its own thread, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [{ file: laterFile(world), records: [
      laterMeta(T0, dir, { history_base: { thread_id: OTHER, end_byte_offset: -1 } }),
      codex.fileChanged(T0 + 1 * SEC, 'item-later', edit(dir, 'later.js')),
    ] }],
  });
  for (const side of [live, replay]) assert.deepEqual(builds(side), [[CODEX_SHIP_ID, 'src/later.js']]);
});

test('codex: a later rollout found mid-run is read from its own session_meta on, in both models', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.codexFile(PARENT), [codex.meta(T0, PARENT, dir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);
  take();

  world.clock.set(T0 + 5 * SEC);
  appendJsonl(laterFile(world), [
    codex.meta(T0 + 1 * SEC, PARENT, dir),
    codex.fileChanged(T0 + 2 * SEC, 'item-parent', edit(dir, 'parent.js')),
    laterMeta(T0 + 3 * SEC, dir),
    codex.fileChanged(T0 + 4 * SEC, 'item-later', edit(dir, 'later.js')),
  ], T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(ofType(take(), 'build'), [], 'a rollout found mid-run is read in catchup mode');
  assert.deepEqual(ships(tracker.snapshot()), [[codexShipId(PARENT), 0], [CODEX_SHIP_ID, 1]]);

  const { source } = world.replay();
  await source.index();
  await source.seek(T0 + 5 * SEC);
  assert.deepEqual(ships(source.snapshot()), [[codexShipId(PARENT), 0], [CODEX_SHIP_ID, 1]]);
});

test('codex: a later rollout found mid-run whose session_meta id is in capitals is read from zero under its thread', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.codexFile(), [codex.meta(T0, THREAD, dir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);
  take();

  world.clock.set(T0 + 5 * SEC);
  appendJsonl(laterFile(world), [
    codex.meta(T0 + 1 * SEC, THREAD.toUpperCase(), dir, { forked_from_id: PARENT }),
    codex.fileChanged(T0 + 2 * SEC, 'item-later', edit(dir, 'later.js')),
  ], T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(ships(tracker.snapshot()), [[CODEX_SHIP_ID, 1]]);
});

test('codex: a resumed later rollout goes on from where live left it, and replay reads it whole', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const file = laterFile(world);
  appendJsonl(file, [laterMeta(T0, dir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);
  world.clock.set(T0 + 1 * SEC);
  appendJsonl(file, [codex.fileChanged(T0 + 1 * SEC, 'item-1', edit(dir, 'a.js'))], T0 + 1 * SEC);
  tracker.pollFiles();
  world.clock.set(T0 + 1 * SEC + 15 * MIN + 1);
  tracker.pollFiles();

  const resumedAt = T0 + 20 * MIN;
  world.clock.set(resumedAt);
  appendJsonl(file, [
    codex.event(resumedAt, 'task_started'), codex.fileChanged(resumedAt, 'item-2', edit(dir, 'b.js')),
  ], resumedAt);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(builds({ events: take() }), [[CODEX_SHIP_ID, 'src/a.js'], [CODEX_SHIP_ID, 'src/b.js']]);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);

  const { source } = world.replay();
  await source.index();
  await source.seek(resumedAt);
  assert.equal(source.snapshot().projects[0].totalBuilds, 2);
  assert.deepEqual(source.snapshot().ships.map((ship) => ship.id), [CODEX_SHIP_ID]);
});
