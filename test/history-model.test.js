'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHistoryModel, FEED_LIMIT } = require('../src/main/history/model');
const { isLocalDirectory } = require('../src/main/path-safety');
const { tempDir } = require('./support/main-wiring');
const { WINDOWS_ONLY, windowsRenamed } = require('./support/windows-names');
const { SHARE, fakeLinks, under, watchPaths } = require('./support/fake-links');

const T0 = Date.UTC(2026, 6, 21, 12, 0, 0);
const MIN = 60 * 1000;
const PROJECT_DIR = path.join(os.tmpdir(), 'au-history-model', 'workspace', 'demo');

function createModel(size = 3) {
  const batches = [];
  const batchSize = { value: size };
  const model = createHistoryModel({
    batchSize: () => batchSize.value,
    onBatch: (batch) => batches.push(batch),
    preferredProjectId: () => undefined,
  });
  return { model, batches, batchSize };
}

const entry = {
  provider: 'claude', sourceKey: 'claude:demo:s1', filePath: 'unused', sessionId: 's1',
  projectPath: PROJECT_DIR, projectName: 'demo', projectIdHint: 'demo', kind: 'main',
  parentSessionId: null, startMs: T0, endMs: T0, size: 0, priority: 0,
};
const record = (ts, signal, offset = 0, ordinal = 0) => ({
  ts, provider: 'claude', sourceKey: entry.sourceKey, offset, ordinal, entry,
  signal: { provider: 'claude', sessionId: 's1', ts, ...signal },
});

test('history model: emitted events are numbered from 1 and split into maxBatch batches', () => {
  const { model, batches, batchSize } = createModel(3);
  for (let index = 0; index < 7; index++) model.queue({ type: 'probe', index }, true);
  assert.deepEqual(batches.map((batch) => batch.length), [3, 3], 'a full batch flushes at once');
  model.flush();
  assert.deepEqual(batches.map((batch) => batch.length), [3, 3, 1]);
  assert.deepEqual(batches.flat().map((event) => [event.seq, event.index]),
    Array.from({ length: 7 }, (_, index) => [index + 1, index]));

  model.queue({ type: 'silent' }, false);
  assert.equal(model.snapshot().eventSequence, 7, 'a silent event takes no number');

  batchSize.value = 10;
  for (let index = 0; index < 5; index++) model.queue({ type: 'probe' }, true);
  batchSize.value = 2;
  model.flush();
  assert.deepEqual(batches.slice(3).map((batch) => batch.length), [2, 2, 1], 'flush drains in batch-size pieces');

  model.clearEvents();
  assert.equal(model.snapshot().eventSequence, 0);
  model.flush();
  assert.equal(batches.length, 6);
});

test('history model: the feed keeps the last FEED_LIMIT entries', () => {
  const { model } = createModel(1000);
  model.ensureProject(PROJECT_DIR, T0, false, 'demo');
  for (let index = 0; index < FEED_LIMIT + 10; index++) {
    model.ensureShip({
      provider: 'claude', sessionId: `s${index}`, projectPath: PROJECT_DIR, kind: 'main',
      parentSessionId: null, projectIdHint: 'demo', projectId: 'demo', local: false, model: null,
    }, T0 + index, false);
  }
  const { feed } = model.snapshot();
  assert.equal(feed.length, FEED_LIMIT);
  assert.equal(feed[0].text, 'Claude-11 entered demo');
  assert.equal(feed.at(-1).text, `Claude-${FEED_LIMIT + 10} entered demo`);
  assert.equal(model.state.feed.length, FEED_LIMIT);
});

test('history model: a Claude Task call launches a drone that returns with its result', () => {
  const { model, batches } = createModel(256);
  model.applyRecord(record(T0, { type: 'session', cwd: PROJECT_DIR }), true);
  model.applyRecord(record(T0 + 1, { type: 'tool-start', callId: 'toolu_task', tool: 'Task' }), true);
  assert.deepEqual(model.snapshot().ships.map((ship) => [ship.id, ship.name, ship.kind]), [
    ['ship:demo:s1', 'Claude-1', 'main'],
    ['drone:claude:s1:toolu_task', 'Claude-2', 'drone'],
  ]);
  model.applyRecord(record(T0 + 2, { type: 'tool-end', callId: 'toolu_task' }), true);
  model.applyRecord(record(T0 + 3, { type: 'tool-start', tool: 'Agent' }, 0x1f, 2), true);
  model.flush();
  const events = batches.flat();
  assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => index + 1));
  assert.deepEqual(model.snapshot().ships.map((ship) => ship.id), ['ship:demo:s1'],
    'a call with no id launches no drone, as in live');
  model.applyRecord(record(T0 + 4, { type: 'tool-start', tool: 'Read', callId: 'line-2a-0', unnamed: true }, 0x2a, 0), true);
  assert.deepEqual([...model.state.ships.get('ship:demo:s1').pending.keys()], [],
    'a Claude call with no id, or marked as having none of its own, opens no call');
  assert.deepEqual(model.snapshot().feed.map((item) => item.text), [
    'Claude-1 entered demo',
    'Claude-1 launched Claude-2 in demo',
    'Claude-2 returned to Claude-1',
  ]);
});

test('history model: idle ships depart at their deadline; reset empties everything', () => {
  const { model } = createModel(256);
  model.applyRecord(record(T0, { type: 'session', cwd: PROJECT_DIR }), false);
  model.advanceLifecycle(T0 + 5 * MIN, false);
  assert.equal(model.snapshot().ships.length, 1, 'still inside the active window');
  model.advanceLifecycle(T0 + 5 * MIN + 1, false);
  assert.deepEqual(model.snapshot().ships, []);
  assert.deepEqual(model.snapshot().feed.at(-1), {
    kind: 'depart', text: 'Claude-1 warped out', project: 'demo', ts: T0 + 5 * MIN,
  });
  model.reset();
  assert.deepEqual(model.snapshot(), { projects: [], ships: [], feed: [], eventSequence: 0 });
});

test('history model: a build adds nothing to a total that is already the largest count', () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  const { model } = createModel(256);
  model.applyRecord(record(T0, { type: 'session', cwd: PROJECT_DIR }), true);
  const build = (name, ts) => model.applyRecord(record(ts, { type: 'build', files: [path.join(PROJECT_DIR, 'src', name)] }), true);
  build('a.js', T0 + 1);
  const totals = () => [model.snapshot().projects[0].totalBuilds, model.snapshot().ships[0].builds];
  assert.deepEqual(totals(), [1, 1]);
  // No transcript holds that many edits; the totals are set as a restored one would be.
  Object.assign(model.state.projects.get('demo'), { totalBuilds: MAX });
  Object.assign(model.state.ships.get('ship:demo:s1'), { builds: MAX });
  build('b.js', T0 + 2);
  assert.deepEqual(totals(), [MAX, MAX]);
});

test('history model: a folder named __proto__ is a bucket like any other, in a map with no prototype', () => {
  const { model } = createModel(256);
  model.applyRecord(record(T0, { type: 'session', cwd: PROJECT_DIR }), true);
  model.applyRecord(record(T0 + 1, { type: 'build', files: [path.join(PROJECT_DIR, '__proto__', 'a.js')] }), true);
  const { buckets } = model.state.projects.get('demo');
  assert.deepEqual([Object.getPrototypeOf(buckets), Object.keys(buckets), buckets.__proto__], [null, ['__proto__'], 1]);
  assert.deepEqual(model.snapshot().projects[0].planets, ['__proto__']);
});

test('history model: a project is present only when its path is a local folder, as a live one is', (t) => {
  const root = tempDir(t, 'au-history-folder-');
  const file = path.join(root, 'run.cmd');
  fs.writeFileSync(file, 'x');
  const paths = {
    folder: root, 'folder-slash': `${root}${path.sep}`, file, 'file-slash': `${file}${path.sep}`,
    missing: path.join(root, 'gone'),
  };
  // A model each: a path and its spelling with a trailing separator are one project.
  const present = Object.entries(paths).map(([name, p]) => [name, createModel().model.ensureProject(p, T0, false, name).exists]);
  assert.deepEqual(present, [['folder', true], ['folder-slash', true], ['file', false], ['file-slash', false], ['missing', false]]);
  // A checkpoint restores presence through the same check.
  assert.deepEqual([isLocalDirectory(root), isLocalDirectory(file), isLocalDirectory('\\\\server\\share\\project')], [true, false, false]);
});

test('history model: a path Windows reads as another one makes no project, and is no folder', WINDOWS_ONLY, (t) => {
  const { dotted, spaced } = windowsRenamed(t);
  const { model } = createModel();
  assert.deepEqual([model.ensureProject(dotted, T0, false, null), model.ensureProject(path.join(dotted, 'src'), T0, false, null)], [null, null]);
  assert.deepEqual([isLocalDirectory(dotted), isLocalDirectory(spaced)], [false, false]);
});

test('history model: a project whose root is, or sits under, a link to a share is missing and never probed', (t) => {
  const base = tempDir(t, 'au-history-links-');
  const shared = path.join(base, 'share-link');
  fakeLinks(t, { [shared]: SHARE });
  const asked = ['statSync', 'existsSync'].map((name) => watchPaths(t, fs, name));
  const present = [shared, path.join(shared, 'proj')].map((p) => createModel().model.ensureProject(p, T0, false, null).exists);
  assert.deepEqual(present, [false, false]);
  assert.deepEqual(under(asked.flat(), shared), []);
});
