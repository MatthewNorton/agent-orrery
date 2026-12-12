'use strict';

// src/main/transcripts/codex.js: an applied patch is one build, whether a legacy rollout records it
// (a patch_apply_end event) or a paginated one (an item_completed event whose item is a completed
// FileChange), for the live Tracker and the history ReplaySource alike.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { codexRecordToSignals } = require('../src/main/transcripts/codex');
const { SEC, T0, CODEX_SESSION, iso, ofType, codex } = require('./support/transcripts');
const { runBoth } = require('./support/both-models');

const SECRET = 'fixture-secret-text';
const ROOT = 'C:\\Orrery-Fixture-Missing\\Demo';
const at = (name) => `${ROOT}\\src\\${name}`;
// One patch in each form, with the same id.
const fileChange = (files, item) => codex.fileChanged(T0, 'item-1', files, item);
const legacyPatch = (files, payload) => codex.patched(T0, 'item-1', files, payload);
const build = (files, callId = 'item-1') => [{ type: 'build', files, ...(callId ? { callId } : {}), ts: T0 }];

test('codex adapter: a completed FileChange item is one build of its paths, and carries nothing else', () => {
  const signals = codexRecordToSignals(fileChange([], {
    changes: {
      [at('added.js')]: { type: 'add', content: SECRET },
      [at('updated.js')]: { type: 'update', unified_diff: SECRET, move_path: null },
      [at('deleted.js')]: { type: 'delete', content: SECRET },
    },
    stdout: SECRET, stderr: SECRET,
  }));
  assert.deepEqual(signals, build([at('added.js'), at('updated.js'), at('deleted.js')]));
  assert.equal(JSON.stringify(signals).includes(SECRET), false);
});

test('codex adapter: both forms of one patch give the same build', () => {
  const files = [at('a.js'), at('b.js')];
  for (const record of [fileChange(files), legacyPatch(files)]) {
    assert.deepEqual(codexRecordToSignals(record), build(files));
  }
});

test('codex adapter: a renamed file counts at the path its change is keyed by, in either form', () => {
  const changes = { [at('old.js')]: { type: 'update', unified_diff: SECRET, move_path: at(`${SECRET}.js`) } };
  for (const record of [fileChange([], { changes }), legacyPatch([], { changes })]) {
    const signals = codexRecordToSignals(record);
    assert.deepEqual(signals, build([at('old.js')]));
    assert.equal(JSON.stringify(signals).includes(SECRET), false);
  }
});

test('codex adapter: a FileChange item that is not completed builds nothing', () => {
  for (const status of ['failed', 'declined', 'in_progress', 'inProgress', '', undefined, null, 1, { completed: true }]) {
    assert.deepEqual(codexRecordToSignals(fileChange([at('a.js')], { status })), [], JSON.stringify(status));
  }
});

test('codex adapter: changes that are not keyed by path build nothing; a list of { path } entries reads as in the legacy form', () => {
  for (const changes of [undefined, null, at('a.js'), 7, true, [], [at('a.js')], [null, 7, { file: at('a.js') }]]) {
    assert.deepEqual(codexRecordToSignals(fileChange([], { changes })), [], JSON.stringify(changes));
  }
  const changes = [{ path: at('a.js'), diff: SECRET }, { path: 7 }, null, { path: at('b.js') }];
  for (const record of [fileChange([], { changes }), legacyPatch([], { changes })]) {
    assert.deepEqual(codexRecordToSignals(record), build([at('a.js'), at('b.js')]));
  }
});

test('codex adapter: only a FileChange item of an item_completed event builds', () => {
  const event = (payload, type = 'event_msg') => ({ timestamp: iso(T0), type, payload });
  const { item } = fileChange([at('a.js')]).payload;
  for (const record of [
    event({ type: 'item_completed' }),
    ...[null, 'FileChange', 7, [], [item]].map((value) => event({ type: 'item_completed', item: value })),
    event({ type: 'item_completed', item: { ...item, type: 'CommandExecution' } }),
    event({ type: 'item_completed', item: { ...item, type: undefined } }),
    event({ type: 'item_started', item }),
    event({ type: 'item_completed', item }, 'response_item'),
    { ...event({ type: 'item_completed', item }), type: undefined },
  ]) {
    assert.deepEqual(codexRecordToSignals(record), [], JSON.stringify(record));
  }
  assert.deepEqual(codexRecordToSignals(event({ type: 'item_completed', item })), build([at('a.js')]));
});

test('codex adapter: FileChange paths it refuses are dropped, and an item with none left builds nothing', () => {
  const refused = ['', '   ', `${ROOT}\\a\nb.js`, `${ROOT}\\a\rb.js`, `${ROOT}\\a\0b.js`, `${ROOT}\\${'a'.repeat(5000)}`];
  assert.deepEqual(codexRecordToSignals(fileChange(refused)), []);
  assert.deepEqual(codexRecordToSignals(fileChange([...refused, ` ${at('kept.js')} `, at('kept.js')])), build([at('kept.js')]));
});

test('codex adapter: a FileChange item without a safe id still builds, with no call id', () => {
  for (const id of [undefined, '', 'has space', '-leading', 7]) {
    assert.deepEqual(codexRecordToSignals(fileChange([at('a.js')], { id })), build([at('a.js')], null), JSON.stringify(id));
  }
});

test('codex adapter: the legacy patch_apply_end record still builds, and only when it succeeded', () => {
  assert.deepEqual(codexRecordToSignals(legacyPatch([at('a.js')])), build([at('a.js')]));
  for (const success of [false, undefined, 'true', 1]) {
    assert.deepEqual(codexRecordToSignals(legacyPatch([at('a.js')], { success })), [], JSON.stringify(success));
  }
});

test('codex: a completed FileChange item builds in both models; a failed one does not', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    records: (dir, root) => [
      codex.meta(T0, CODEX_SESSION, dir),
      codex.event(T0 + 1 * SEC, 'task_started'),
      codex.call(T0 + 2 * SEC, 'call-exec', 'exec'),
      codex.fileChanged(T0 + 3 * SEC, 'item-edit',
        [path.join(dir, 'src', 'x.js'), path.join(dir, 'notes.md'), path.join(root, 'outside.js')]),
      codex.fileChanged(T0 + 4 * SEC, 'item-failed', [path.join(dir, 'src', 'y.js')], { status: 'failed' }),
      codex.output(T0 + 5 * SEC, 'call-exec'),
      codex.event(T0 + 6 * SEC, 'task_complete'),
    ],
  });
  const builds = (events) => ofType(events, 'build').map((event) => [event.bucket, event.file.replaceAll('\\', '/'), event.isNew, event.ts]);
  assert.deepEqual(builds(live.events), [['src', 'src/x.js', true, T0 + 3 * SEC], ['(root)', 'notes.md', true, T0 + 3 * SEC]]);
  assert.deepEqual(builds(replay.events), builds(live.events));
  assert.deepEqual([live.snapshot.projects[0].totalBuilds, replay.snapshot.projects[0].totalBuilds], [2, 2]);
  assert.deepEqual([live.snapshot.ships[0].builds, replay.snapshot.ships[0].builds], [2, 2]);
});

test('codex: one patch written in both forms counts once in either model, by its id', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    records: (dir) => [
      codex.meta(T0, CODEX_SESSION, dir),
      codex.patched(T0 + 1 * SEC, 'call-1', [path.join(dir, 'src', 'a.js')]),
      codex.fileChanged(T0 + 2 * SEC, 'call-1', [path.join(dir, 'src', 'a.js')]),
      codex.fileChanged(T0 + 3 * SEC, 'call-1', [path.join(dir, 'src', 'a.js')]),
      codex.fileChanged(T0 + 4 * SEC, 'call-2', [path.join(dir, 'src', 'a.js')]),
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(ofType(side.events, 'build').map((event) => [event.isNew, event.ts]),
      [[true, T0 + 1 * SEC], [false, T0 + 4 * SEC]]);
    assert.equal(side.snapshot.ships[0].builds, 2);
  }
});

test('codex: a FileChange path on a share, on a device, relative or without a drive builds nothing in either model', async (t) => {
  const { live, replay } = await runBoth(t, {
    provider: 'codex',
    cwd: ROOT,
    records: (dir) => [
      codex.meta(T0, CODEX_SESSION, dir),
      codex.fileChanged(T0 + 1 * SEC, 'item-paths', [
        '\\\\fixture-host\\share\\Orrery-Fixture-Missing\\Demo\\src\\unc.js',
        '//fixture-host/share/Orrery-Fixture-Missing/Demo/src/unc.js',
        `\\\\?\\${dir}\\src\\device.js`,
        `\\\\.\\${dir}\\src\\device.js`,
        'src\\relative.js',
        'C:src\\drive-relative.js',
        `${dir.slice(2)}\\src\\no-drive.js`,
        `${dir}\\src\\kept.js`,
      ]),
    ],
  });
  for (const side of [live, replay]) {
    assert.deepEqual(ofType(side.events, 'build').map((event) => event.file.replaceAll('\\', '/')), ['src/kept.js']);
  }
});
