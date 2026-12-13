'use strict';

// A forked Codex rollout (src/main/transcripts/codex-fork.js) as Codex writes it: the child's own
// session_meta, the parent's records copied whole (the parent's session_meta first), the
// thread_settings_applied event naming the child, then the child's own work.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { adaptLine, createAdapterState } = require('../src/main/provider-adapters');
const { safeTimestamp } = require('../src/main/history/jsonl');
const { parseHistoricalLine } = require('../src/main/history/historical-line');
const { DRIFT_LINES } = require('../src/main/live/drift');
const { codexMarksForks } = require('../src/main/transcripts/codex-fork');
const {
  SEC, T0, CODEX_FORKING_CLI: CLI, codexShipId, iso, appendJsonl, createWorld, ofType, posixPath, shipBuilds, codex,
} = require('./support/transcripts');
const { runBoth } = require('./support/both-models');

const CHILD = '019f0000-0000-7000-8000-000000000551';
const PARENT = '019f0000-0000-7000-8000-000000000552';
const GRAND = '019f0000-0000-7000-8000-000000000553';
const OTHER = '019f0000-0000-7000-8000-000000000554';
const AT = T0 + 2 * SEC; // when Codex wrote the fork, every copied line included

const edit = (dir, name) => [path.join(dir, 'src', name)];
// What a model counted: its build events, as [ship, file], and each ship's builds.
const counted = (side) => [
  ofType(side.events, 'build').map((event) => [event.shipId, posixPath(event.file)]).sort(),
  shipBuilds(side.snapshot),
];
const own = (...files) => [files.map((file) => [codexShipId(CHILD), `src/${file}`]), [[codexShipId(CHILD), files.length]]];

const childMeta = (dir, version = CLI) =>
  codex.meta(AT, CHILD, dir, { forked_from_id: PARENT, ...(version ? { cli_version: version } : {}) });
const parentCopy = (dir) => [
  codex.meta(AT, PARENT, dir, { cli_version: CLI }), codex.patched(AT, 'call-parent', edit(dir, 'parent.js')),
];
const childPatch = (dir, name = 'child.js', ts = T0 + 3 * SEC) => codex.patched(ts, `call-${name}`, edit(dir, name));
const forked = (dir) => [childMeta(dir), ...parentCopy(dir), codex.applied(AT, CHILD), childPatch(dir)];
const childFile = (records, atStartup) => (dir, world) => [{ file: world.codexFile(CHILD), records: records(dir), atStartup }];

test('codex fork: the CLIs that close a copied prefix with an event naming the child', () => {
  for (const [version, marks] of [
    ['0.152.0', true], ['0.152.1', true], ['0.153.0-alpha.1', true], [CLI, true], ['0.177.3', true], [' 1.0.0 ', true],
    ['0.152.0-alpha.3', false], ['0.151.0', false], ['0.146.0', false], ['0.145.0', false], ['0.0.0', false],
    ['v0.160.0', false], ['0.160', false], ['', false], [null, false], [160, false],
  ]) assert.equal(codexMarksForks(version), marks, String(version));
});

test('codex fork: a forked child counts only its own edits, and the parent\'s count once under the parent, in both models', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: (dir, world) => [
      { file: world.codexFile(PARENT), records: [
        codex.meta(T0, PARENT, dir, { cli_version: CLI }), codex.patched(T0 + 1 * SEC, 'call-parent', edit(dir, 'parent.js')),
      ] },
      { file: world.codexFile(CHILD), records: forked(dir) },
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(counted(side), [
      [[codexShipId(CHILD), 'src/child.js'], [codexShipId(PARENT), 'src/parent.js']],
      [[codexShipId(CHILD), 1], [codexShipId(PARENT), 1]],
    ]);
    assert.equal(side.snapshot.projects[0].totalBuilds, 2);
  }
});

test('codex fork: a fork of a fork skips both copied histories, and a second prefix after the first is skipped too', async (t) => {
  const cases = {
    'fork of a fork': [(dir) => [
      childMeta(dir),
      codex.meta(AT, PARENT, dir, { cli_version: CLI, forked_from_id: GRAND }),
      codex.meta(AT, GRAND, dir, { cli_version: CLI }),
      codex.patched(AT, 'call-grand', edit(dir, 'grand.js')),
      codex.applied(AT, PARENT),
      ...parentCopy(dir).slice(1),
      codex.applied(AT, CHILD),
      childPatch(dir),
    ], own('child.js')],
    'two prefixes in a row': [(dir) => [
      ...forked(dir),
      codex.meta(T0 + 4 * SEC, OTHER, dir, { cli_version: CLI }),
      codex.patched(T0 + 4 * SEC, 'call-other', edit(dir, 'other.js')),
      codex.applied(T0 + 4 * SEC, CHILD),
      childPatch(dir, 'later.js', T0 + 5 * SEC),
    ], own('child.js', 'later.js')],
  };
  for (const [name, [records, expected]] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const { live, replay } = await runBoth(st, { files: childFile(records) });
      for (const side of [live, replay]) assert.deepEqual(counted(side), expected);
    });
  }
});

test('codex fork: only the event naming the child closes its prefix, and one with no prefix open changes nothing', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: childFile((dir) => [
      childMeta(dir),
      codex.applied(AT, CHILD),
      ...parentCopy(dir),
      codex.applied(AT, PARENT),
      codex.applied(AT),
      codex.applied(AT, OTHER),
      { ...codex.applied(AT, CHILD), type: 'response_item' },
      codex.patched(AT, 'call-copied', edit(dir, 'copied.js')),
      codex.applied(AT, CHILD.toUpperCase()),
      childPatch(dir),
    ]),
  });
  for (const side of [live, replay]) assert.deepEqual(counted(side), own('child.js'));
});

// What each model's line reader gives for each line of the child's rollout: [live's signal types, history's].
function readBoth(lines) {
  const file = `/sessions/rollout-2026-07-21T12-00-00-${CHILD}.jsonl`;
  const guard = (value) => safeTimestamp(value, T0 + 24 * 60 * 60 * 1000);
  let liveState = createAdapterState('codex', { filename: file, sessionId: CHILD });
  let historyState = createAdapterState('codex', { filename: file, sessionId: CHILD });
  return lines.map((line, offset) => {
    const live = adaptLine('codex', line, liveState, { lineOffset: offset, now: T0 });
    liveState = live.state;
    const history = parseHistoricalLine({ provider: 'codex' }, Buffer.from(line), offset, historyState, false, guard);
    historyState = history.adapterState;
    return [live.signals.map((signal) => signal.type), history.signals.map((signal) => signal.type)];
  });
}

test('codex fork: a line inside the prefix that is no whole record neither throws nor closes it, in either model', () => {
  const dir = path.resolve('/workspace/demo');
  const marker = JSON.stringify(codex.applied(AT, CHILD));
  const [parentMeta, parentPatch] = parentCopy(dir).map((record) => JSON.stringify(record));
  const lines = [
    JSON.stringify(childMeta(dir)), parentMeta,
    marker.slice(0, -20), '{malformed', '[1,2]', '"text"', '',
    JSON.stringify({ timestamp: iso(AT), type: 'event_msg', payload: 'thread_settings_applied' }),
    parentPatch, marker, JSON.stringify(childPatch(dir)),
  ];
  assert.deepEqual(readBoth(lines), lines.map((_, index) => {
    if (index === 0) return [['session'], ['session']];
    return index === lines.length - 1 ? [['build'], ['build']] : [[], []];
  }));
});

test('codex fork: a fork by a CLI that does not name the child after its prefix is read as before', async (t) => {
  const cases = {
    'no CLI version': (dir) => forked(dir).with(0, childMeta(dir, null)),
    'CLI 0.145.0, which writes no closing event': (dir) => [childMeta(dir, '0.145.0'), ...parentCopy(dir), childPatch(dir)],
    'CLI 0.150.0, whose closing event names no thread': (dir) => [
      childMeta(dir, '0.150.0'), ...parentCopy(dir), codex.applied(AT), childPatch(dir),
    ],
    'a 0.152.0 prerelease': (dir) => forked(dir).with(0, childMeta(dir, '0.152.0-alpha.3')),
  };
  for (const [name, records] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const { live, replay } = await runBoth(st, { files: childFile(records) });
      for (const side of [live, replay]) {
        assert.deepEqual(counted(side), [
          [[codexShipId(CHILD), 'src/child.js'], [codexShipId(CHILD), 'src/parent.js']], [[codexShipId(CHILD), 2]],
        ]);
      }
    });
  }
});

test('codex fork: a rollout with no fork, or a session_meta repeating its own id, is read as before', async (t) => {
  const { live, replay } = await runBoth(t, {
    files: childFile((dir) => [
      childMeta(dir),
      codex.applied(AT, CHILD),
      childPatch(dir),
      codex.meta(T0 + 4 * SEC, CHILD.toUpperCase(), dir, { cli_version: CLI }),
      childPatch(dir, 'later.js', T0 + 5 * SEC),
    ]),
  });
  for (const side of [live, replay]) assert.deepEqual(counted(side), own('child.js', 'later.js'));
});

test('codex fork: a fork on disk at startup is tailed from its end, and history skips its prefix too', async (t) => {
  const { live, replay } = await runBoth(t, { files: childFile(forked, 4) });
  for (const side of [live, replay]) assert.deepEqual(counted(side), own('child.js'));
});

test('codex fork: a copied prefix of forty lines and more counts as recognized and adds no build', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const { tracker } = world.live();
  tracker.scan(true);
  const copied = Array.from({ length: DRIFT_LINES }, (_, index) =>
    codex.patched(AT, `call-parent-${index}`, edit(dir, `parent${index}.js`)));
  world.clock.set(T0 + 5 * SEC);
  appendJsonl(world.codexFile(CHILD), [
    childMeta(dir), parentCopy(dir)[0], ...copied, codex.applied(AT, CHILD), childPatch(dir),
  ], T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  const lines = DRIFT_LINES + 4;
  assert.deepEqual(tracker.model.codexTailsByRollout.get(CHILD).drift, { lines, recognised: lines, version: CLI });
  assert.deepEqual(tracker.snapshot().warnings, []);
  assert.deepEqual(shipBuilds(tracker.snapshot()), [[codexShipId(CHILD), 1]]);
});

// forked(dir) with the record at `index` replaced.
const forkedWith = (index, record) => (dir) => forked(dir).with(index, record(dir));
const untimed = ({ timestamp, ...record }) => record;

test('codex fork: a copied session_meta that gives no session, for its cwd or its id, still opens the prefix', async (t) => {
  const cases = {
    'no cwd': (dir) => codex.meta(AT, PARENT, undefined, { cli_version: CLI }),
    'a cwd past the length limit': (dir) => codex.meta(AT, PARENT, `${dir}${'/x'.repeat(2100)}`, { cli_version: CLI }),
    'an id that is no session id': (dir) => codex.meta(AT, 'parent thread #1', dir, { cli_version: CLI }),
  };
  for (const [name, copiedMeta] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const { live, replay } = await runBoth(st, { files: childFile(forkedWith(1, copiedMeta)) });
      for (const side of [live, replay]) assert.deepEqual(counted(side), own('child.js'));
    });
  }
});

test('codex fork: a copied session_meta or a closing event with no timestamp opens or closes the prefix in both models', async (t) => {
  const cases = {
    'the copied session_meta': forkedWith(1, (dir) => untimed(parentCopy(dir)[0])),
    'the closing event': forkedWith(3, () => untimed(codex.applied(AT, CHILD))),
  };
  for (const [name, records] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const { live, replay } = await runBoth(st, { files: childFile(records) });
      for (const side of [live, replay]) assert.deepEqual(counted(side), own('child.js'));
    });
  }
});

test('codex fork: an own session_meta with no timestamp still tells history that its CLI marks forks', () => {
  const lines = forkedWith(0, (dir) => untimed(childMeta(dir)))(path.resolve('/workspace/demo'));
  assert.deepEqual(readBoth(lines.map((record) => JSON.stringify(record))), [
    [['session'], []], [[], []], [[], []], [[], []], [['build'], ['build']],
  ]);
});
