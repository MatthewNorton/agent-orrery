'use strict';

// src/main/live/codex-source.js, through the Tracker: a Codex rollout. Part of the
// characterization of the live model in tracker.test.js: it pins behaviour as it is.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { adaptLine, createAdapterState, classifyTool, canonicalProjectPath } = require('../src/main/provider-adapters');
const {
  SEC, MIN, T0, SLUG, CODEX_SESSION, TASK_ID, SHIP_ID, CODEX_SHIP_ID, fnv1a, hex8, appendJsonl,
  createWorld, writeState, ofType, pick, claude, codex, v7,
} = require('./support/transcripts');
const { replayAt } = require('./support/both-models');
const { startCodex, appendAndPoll, pollAt, shipOf } = require('./support/live-session');

test('codex: session_meta at startup creates a project keyed by canonical cwd and a codex ship', (t) => {
  const { world, file, tracker, startup } = startCodex(t);
  const projectId = `project:${hex8(canonicalProjectPath(world.projectDir))}`;

  assert.deepEqual(startup.map((event) => event.type), ['project-added', 'ship-spawned', 'feed']);
  assert.deepEqual(startup[0].project, {
    id: projectId, path: world.projectDir, name: 'demo', exists: true,
    firstSeen: T0, lastActivity: T0, totalBytes: 0, totalBuilds: 0,
    seed: fnv1a(projectId), galaxy: { key: 'workspace:demo', label: 'Demo' }, planets: [],
  });
  assert.deepEqual(startup[1].ship, {
    id: CODEX_SHIP_ID, name: 'Codex-1', project: projectId, kind: 'main', provider: 'codex',
    status: 'Working', detail: null, lastEvent: T0, attention: null, attentionSince: null,
    builds: 0, local: false, model: null, taskId: null, turnOutcome: null,
  });
  assert.equal(startup[2].entry.text, 'Codex-1 entered demo');
  assert.equal(tracker.snapshot().projects[0].totalBytes, fs.statSync(file).size,
    'codex bytes are folded in after the project-added event');
});

test('codex: a Claude project with the same cwd keeps its slug id and absorbs codex ships and bytes', (t) => {
  const world = createWorld(t);
  appendJsonl(world.claudeFile(), [claude.prompt(world.projectDir, T0)], T0);
  appendJsonl(world.codexFile(), [codex.meta(T0, CODEX_SESSION, world.projectDir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);

  assert.deepEqual(ofType(take(), 'project-added').map((event) => event.project.id), [SLUG]);
  const snapshot = tracker.snapshot();
  assert.deepEqual(snapshot.ships.map((ship) => [ship.id, ship.project, ship.name]),
    [[SHIP_ID, SLUG, 'Claude-1'], [CODEX_SHIP_ID, SLUG, 'Codex-1']]);
  assert.equal(snapshot.projects[0].totalBytes,
    fs.statSync(world.claudeFile()).size + fs.statSync(world.codexFile()).size);
});

test('codex: function calls, patch builds (deduped by call id), turn lifecycle and the task marker', (t) => {
  const session = startCodex(t);
  const { dir, tracker } = session;
  const projectId = `project:${hex8(canonicalProjectPath(dir))}`;
  const events = appendAndPoll(session, [
    codex.event(T0 + 1 * SEC, 'task_started'),
    codex.userText(T0 + 2 * SEC, `Please do this.\nagent-universe:${TASK_ID.toUpperCase()}`),
    codex.call(T0 + 3 * SEC, 'call-exec', 'exec_command'),
    codex.output(T0 + 4 * SEC, 'call-exec'),
    codex.patchCall(T0 + 5 * SEC, 'call-patch'),
    codex.patched(T0 + 6 * SEC, 'call-patch', [
      path.join(dir, 'src', 'x.js'), path.join(dir, 'notes.md'), path.join(session.world.root, 'outside.js'),
    ]),
    codex.patched(T0 + 7 * SEC, 'call-patch', [path.join(dir, 'src', 'x.js')]),
    codex.patchOutput(T0 + 8 * SEC, 'call-patch'),
    codex.event(T0 + 9 * SEC, 'task_complete'),
  ], T0 + 9 * SEC);

  assert.deepEqual(events.map((event) => event.type), [
    'ship-updated', 'ship-updated',
    'ship-updated', 'activity', 'ship-updated',
    'ship-updated', 'activity',
    'build', 'feed', 'feed', 'build', 'feed', 'feed',
    'ship-updated', 'ship-updated',
  ]);
  assert.deepEqual(ofType(events, 'ship-updated').map((event) => pick(['status', 'taskId', 'turnOutcome'])(event.ship)), [
    { status: 'Working', taskId: null, turnOutcome: 'running' },
    { status: 'Working', taskId: TASK_ID, turnOutcome: 'running' },
    { status: 'Gathering Resources', taskId: TASK_ID, turnOutcome: 'running' },
    { status: 'Gathering Resources', taskId: TASK_ID, turnOutcome: 'running' },
    { status: 'Building', taskId: TASK_ID, turnOutcome: 'running' },
    { status: 'Building', taskId: TASK_ID, turnOutcome: 'running' },
    { status: 'Building', taskId: TASK_ID, turnOutcome: 'completed' },
  ]);
  assert.deepEqual(ofType(events, 'activity').map(pick(['project', 'shipId', 'tool', 'status', 'detail', 'ts'])), [
    { project: projectId, shipId: CODEX_SHIP_ID, tool: 'Bash', status: 'Gathering Resources', detail: null, ts: T0 + 3 * SEC },
    { project: projectId, shipId: CODEX_SHIP_ID, tool: 'Edit', status: 'Building', detail: null, ts: T0 + 5 * SEC },
  ]);
  assert.deepEqual(ofType(events, 'build').map(pick(['project', 'bucket', 'file', 'shipId', 'isNew', 'ts'])), [
    { project: projectId, bucket: 'src', file: path.join('src', 'x.js'), shipId: CODEX_SHIP_ID, isNew: true, ts: T0 + 6 * SEC },
    { project: projectId, bucket: '(root)', file: 'notes.md', shipId: CODEX_SHIP_ID, isNew: true, ts: T0 + 6 * SEC },
  ]);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);
  assert.equal(tracker.snapshot().ships[0].builds, 2, 'a re-reported call id and outside files do not count');

  const done = pollAt(session, T0 + 19 * SEC);
  assert.deepEqual(done.map((event) => [event.type, event.ship && event.ship.attention]),
    [['ship-updated', 'done'], ['feed', undefined]]);
});

test('codex: turn_aborted marks the outcome aborted; malformed task markers are ignored', (t) => {
  const session = startCodex(t);
  appendAndPoll(session, [
    codex.userText(T0 + 1 * SEC, 'agent-universe:not-a-uuid'),
    codex.userText(T0 + 2 * SEC, `xagent-universe:${TASK_ID}`),
    codex.userText(T0 + 3 * SEC, `agent-universe:${TASK_ID.replace(/-4/, '-0')}`),
    codex.event(T0 + 4 * SEC, 'task_started'),
    codex.event(T0 + 5 * SEC, 'turn_aborted'),
  ], T0 + 5 * SEC);
  assert.deepEqual(pick(['status', 'taskId', 'turnOutcome'])(shipOf(session.tracker, CODEX_SHIP_ID)),
    { status: 'Working', taskId: null, turnOutcome: 'aborted' });
});

test('codex: a rollout resumed after 15 min idle continues from its previous offset (no re-count)', (t) => {
  const session = startCodex(t);
  const { dir, tracker } = session;
  appendAndPoll(session, [codex.patched(T0 + 1 * SEC, 'p1', [path.join(dir, 'src', 'a.js')])], T0 + 1 * SEC);
  pollAt(session, T0 + 1 * SEC + 15 * MIN + 1);

  const resumedAt = T0 + 20 * MIN;
  session.world.clock.set(resumedAt);
  appendJsonl(session.file, [codex.patched(resumedAt, 'p2', [path.join(dir, 'src', 'b.js')])], resumedAt);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(ofType(session.take(), 'build').map((event) => event.file), [path.join('src', 'b.js')]);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);
});

for (const moved of [false, true]) {
  const then = moved ? ', and moved to archived_sessions since,' : '';
  test(`codex: a rollout already cold at startup${then} reads on from its end when its session resumes, so a saved build counts once, as in replay`, async (t) => {
    const world = createWorld(t);
    const dir = world.projectDir;
    const roots = { codexSessionDirs: [world.codexRoot, world.codexArchive] };
    let file = world.codexFile();
    const build = (at, callId, name) => codex.fileChanged(at, callId, [path.join(dir, 'src', name)]);
    appendJsonl(file, [codex.meta(T0, CODEX_SESSION, dir), build(T0 + 1 * SEC, 'item-1', 'a.js')], T0 + 1 * SEC);
    // What an earlier run counted and saved.
    writeState(world.statePath, { version: 2, projects: { demo: { path: dir, buckets: { src: 1 }, totalBuilds: 1, firstSeen: T0 } } });
    world.clock.set(T0 + 30 * MIN);
    const { tracker } = world.live(roots);
    tracker.scan(true);
    assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);

    if (moved) {
      const archived = path.join(world.codexArchive, path.relative(world.codexRoot, file));
      fs.mkdirSync(path.dirname(archived), { recursive: true });
      fs.renameSync(file, archived);
      file = archived;
      // More scans than a tail is kept for once its file is gone.
      for (let scans = 0; scans < 4; scans++) tracker.scan(false);
    }
    const resumedAt = T0 + 31 * MIN;
    world.clock.set(resumedAt);
    appendJsonl(file, [build(resumedAt, 'item-2', 'b.js')], resumedAt);
    tracker.scan(false);
    tracker.pollFiles();
    assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);

    const { source } = world.replay(roots);
    await source.index();
    await source.seek(resumedAt);
    assert.equal(source.snapshot().projects[0].totalBuilds, 2);
  });
}

const OTHER_SESSION = 'c0de0000-0000-4000-8000-000000000002';

// A rollout with one build an earlier run counted and saved, and the live model of an app that
// starts at `startAt`, by default when the rollout is cold. Both models read the archive too.
function savedRollout(t, startAt = T0 + 30 * MIN) {
  const world = createWorld(t);
  const dir = world.projectDir;
  const roots = { codexSessionDirs: [world.codexRoot, world.codexArchive] };
  const file = world.codexFile();
  const build = (at, callId, name) => codex.fileChanged(at, callId, [path.join(dir, 'src', name)]);
  appendJsonl(file, [codex.meta(T0, CODEX_SESSION, dir), build(T0 + 1 * SEC, 'item-1', 'a.js')], T0 + 1 * SEC);
  writeState(world.statePath, { version: 2, projects: { demo: { path: dir, buckets: { src: 1 }, totalBuilds: 1, firstSeen: T0 } } });
  world.clock.set(startAt);
  const { tracker } = world.live(roots);
  // Its session resumes with one more build, written to `into`: live counts both once, as replay does.
  const resume = async (into = file) => {
    const resumedAt = T0 + 31 * MIN;
    world.clock.set(resumedAt);
    appendJsonl(into, [build(resumedAt, 'item-2', 'b.js')], resumedAt);
    tracker.scan(false);
    tracker.pollFiles();
    assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);
    const { source } = world.replay(roots);
    await source.index();
    await source.seek(resumedAt);
    assert.equal(source.snapshot().projects[0].totalBuilds, 2);
  };
  return { world, file, tracker, resume };
}

/** fs[method] throws EBUSY for each of `targets` until the returned mock is restored. */
function busy(t, method, ...targets) {
  const real = fs[method];
  return t.mock.method(fs, method, (fp, ...rest) => {
    if (targets.includes(fp)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real(fp, ...rest);
  });
}

for (const [method, cannot] of [['openSync', 'read'], ['statSync', 'stat']]) {
  test(`codex: a rollout the startup scan cannot ${cannot} gets its end-of-file tail from the first scan that reads it, so a saved build counts once when its session resumes, as in replay`, async (t) => {
    const { file, tracker, resume } = savedRollout(t);
    const failing = busy(t, method, file);
    tracker.scan(true);
    failing.mock.restore();
    assert.equal(tracker.model.codexTailsByRollout.size, 0);

    // Read while still cold: its tail starts at its end and counts nothing.
    tracker.scan(false);
    tracker.pollFiles();
    assert.equal(tracker.model.codexTailsByRollout.get(CODEX_SESSION)?.offset, fs.statSync(file).size);
    assert.equal(tracker.model.codexUnreadAtStartup.size, 0);
    assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);
    await resume();
  });
}

test('codex: a rollout the startup scan lists but cannot stat gets its end-of-file tail even when its session_meta\'s time is past that scan, so a saved build counts once when its session resumes, as in replay', async (t) => {
  const { file, tracker, resume } = savedRollout(t, T0 - 1 * MIN);
  // A name with no v7 id, so the rollout's time is its session_meta's (T0).
  const unnamed = path.join(path.dirname(file), 'rollout.jsonl');
  fs.renameSync(file, unnamed);
  const stat = busy(t, 'statSync', unnamed);
  tracker.scan(true);
  stat.mock.restore();
  tracker.scan(false);
  assert.equal(tailOffset(tracker, unnamed), fs.statSync(unnamed).size);
  await resume(unnamed);
});

test('codex: a rollout the startup scan cannot read reads on from where it ended then, so a build written before a scan reads it counts once, as in replay', async (t) => {
  const { file, tracker, resume } = savedRollout(t);
  const open = busy(t, 'openSync', file);
  tracker.scan(true);
  open.mock.restore();
  await resume();
});

test('codex: a rollout the startup scan cannot read that is shorter when a scan reads it is tailed from its end', (t) => {
  const { world, file, tracker } = savedRollout(t);
  const open = busy(t, 'openSync', file);
  tracker.scan(true);
  open.mock.restore();
  fs.writeFileSync(file, `${JSON.stringify(codex.meta(T0, CODEX_SESSION, world.projectDir))}\n`);
  tracker.scan(false);
  assert.equal(tracker.model.codexTailsByRollout.get(CODEX_SESSION)?.offset, fs.statSync(file).size);
});

for (const [cannot, method, target] of [
  ['read', 'openSync', (file) => file], ['list the folder of', 'readdirSync', (file) => path.dirname(file)],
]) {
  test(`codex: an active rollout the startup scan cannot ${cannot} has its ship from the first scan that reads it, and a saved build counts once, as in replay`, async (t) => {
    const { file, tracker, resume } = savedRollout(t, T0 + 2 * MIN);
    const failing = busy(t, method, target(file));
    tracker.scan(true);
    failing.mock.restore();
    assert.equal(tracker.snapshot().ships.length, 0);
    tracker.scan(false);
    assert.equal(tracker.snapshot().ships.length, 1);
    await resume();
  });
}

test('codex: a rollout whose name carries no id, which the startup scan cannot read, is forgotten once its file is gone', (t) => {
  const { file, tracker } = savedRollout(t);
  // Its mark is kept by its path; one kept by a name that carries an id stays until a scan reads it.
  const unnamed = path.join(path.dirname(file), 'rollout.jsonl');
  fs.renameSync(file, unnamed);
  const open = busy(t, 'openSync', unnamed);
  tracker.scan(true);
  open.mock.restore();
  assert.equal(tracker.model.codexUnreadAtStartup.size, 1);
  fs.rmSync(unnamed);
  tracker.scan(false);
  assert.equal(tracker.model.codexUnreadAtStartup.size, 0);
});

for (const [how, copied, unreadThere] of [
  ['moves into archived_sessions', false, false], ['is copied into archived_sessions', true, false],
  ['moves into archived_sessions and cannot be read there at first', false, true],
]) {
  test(`codex: a rollout the startup scan cannot read keeps its mark when it ${how}, so a saved build counts once when its session resumes, as in replay`, async (t) => {
    const { world, file, tracker, resume } = savedRollout(t);
    const archived = path.join(world.codexArchive, path.relative(world.codexRoot, file));
    const open = busy(t, 'openSync', file);
    tracker.scan(true);
    open.mock.restore();
    const size = fs.statSync(file).size;
    fs.mkdirSync(path.dirname(archived), { recursive: true });
    if (copied) fs.copyFileSync(file, archived);
    else fs.renameSync(file, archived);
    fs.utimesSync(archived, new Date(T0 + 1 * SEC), new Date(T0 + 1 * SEC));
    if (unreadThere) {
      const there = busy(t, 'openSync', archived);
      tracker.scan(false);
      there.mock.restore();
    }
    tracker.scan(false);
    assert.equal(tracker.model.codexTailsByRollout.get(CODEX_SESSION)?.offset, size);
    await resume(copied ? file : archived);
  });
}

test('codex: a rollout the startup scan cannot read keeps its mark when its copy in archived_sessions, the last place a scan found it, is deleted and the next scan cannot list its folder in sessions, so a saved build counts once when its session resumes, as in replay', async (t) => {
  const { world, file, tracker, resume } = savedRollout(t);
  const archived = path.join(world.codexArchive, path.relative(world.codexRoot, file));
  const open = busy(t, 'openSync', file);
  tracker.scan(true);
  open.mock.restore();
  fs.mkdirSync(path.dirname(archived), { recursive: true });
  fs.copyFileSync(file, archived);
  fs.utimesSync(archived, new Date(T0 + 1 * SEC), new Date(T0 + 1 * SEC));
  // A scan visits sessions before archived_sessions, so the mark is left at the copy.
  const both = busy(t, 'openSync', file, archived);
  tracker.scan(false);
  both.mock.restore();
  fs.rmSync(archived);
  const readdir = busy(t, 'readdirSync', path.dirname(file));
  tracker.scan(false);
  readdir.mock.restore();
  await resume();
});

test('codex: a rollout the startup scan cannot read keeps its mark when it moves into a folder in archived_sessions that a later scan cannot list, so a saved build counts once when its session resumes, as in replay', async (t) => {
  const { world, file, tracker, resume } = savedRollout(t);
  const archived = path.join(world.codexArchive, path.relative(world.codexRoot, file));
  const open = busy(t, 'openSync', file);
  tracker.scan(true);
  open.mock.restore();
  fs.mkdirSync(path.dirname(archived), { recursive: true });
  fs.renameSync(file, archived);
  const readdir = busy(t, 'readdirSync', path.dirname(archived));
  tracker.scan(false);
  readdir.mock.restore();
  await resume(archived);
});

test('codex: a rollout whose name carries no id keeps its own startup mark when another session\'s rollout of the same name is read, so a saved build counts once when its session resumes, as in replay', async (t) => {
  const { world, file, tracker, resume } = savedRollout(t);
  const mine = path.join(path.dirname(file), 'rollout.jsonl');
  fs.renameSync(file, mine);
  // Scans read candidates in path order: this one, in the next day's folder, after the one above.
  const theirs = path.join(world.codexRoot, '2026', '07', '22', 'rollout.jsonl');
  appendJsonl(theirs, [codex.meta(T0, OTHER_SESSION, world.projectDir)], T0 + 1 * SEC);
  const open = busy(t, 'openSync', mine);
  tracker.scan(true);
  open.mock.restore();
  await resume(mine);
});

for (const folder of ['root', 'day folder']) {
  test(`codex: a cold startup tail outlasts scans that cannot list its ${folder}, so a saved build counts once when its session resumes, as in replay`, async (t) => {
    const { world, file, tracker, resume } = savedRollout(t);
    tracker.scan(true);
    const readdir = busy(t, 'readdirSync', folder === 'root' ? world.codexRoot : path.dirname(file));
    // More scans than a tail is kept for once its file is gone.
    for (let scans = 0; scans < 4; scans++) tracker.scan(false);
    readdir.mock.restore();
    await resume();
  });
}

const tailOffset = (tracker, file) => [...tracker.model.codexTailsByRollout.values()].find((tail) => tail.path === file)?.offset;

test('codex: rollouts under a folder the startup scan cannot list all get end-of-file tails from the first scan that lists it, so a saved build counts once when its session resumes, as in replay', async (t) => {
  const { world, file, tracker, resume } = savedRollout(t);
  const other = world.codexFile(OTHER_SESSION);
  appendJsonl(other, [codex.meta(T0, OTHER_SESSION, world.projectDir)], T0 + 1 * SEC);
  const readdir = busy(t, 'readdirSync', path.dirname(file));
  tracker.scan(true);
  readdir.mock.restore();
  assert.equal(tracker.model.codexTailsByRollout.size, 0);
  tracker.scan(false);
  for (const fp of [file, other]) assert.equal(tailOffset(tracker, fp), fs.statSync(fp).size);
  assert.equal(tracker.model.codexUnlistedAtStartup.size, 0);
  await resume();
});

for (const dayLater of [false, true]) {
  const then = dayLater ? ', and the day folder under it at the next,' : '';
  test(`codex: a rollout under a root the startup scan cannot list${then} gets its end-of-file tail once a scan lists its folder, so a saved build counts once, as in replay`, async (t) => {
    const { world, file, tracker, resume } = savedRollout(t);
    let readdir = busy(t, 'readdirSync', world.codexRoot);
    tracker.scan(true);
    readdir.mock.restore();
    if (dayLater) {
      readdir = busy(t, 'readdirSync', path.dirname(file));
      tracker.scan(false);
      readdir.mock.restore();
      assert.equal(tracker.model.codexTailsByRollout.size, 0);
    }
    tracker.scan(false);
    assert.equal(tailOffset(tracker, file), fs.statSync(file).size);
    await resume();
  });
}

test('codex: a rollout under a folder the startup scan cannot list, unreadable at the first scan that lists it, gets its end-of-file tail from the scan that reads it, so a saved build counts once, as in replay', async (t) => {
  const { file, tracker, resume } = savedRollout(t);
  const readdir = busy(t, 'readdirSync', path.dirname(file));
  tracker.scan(true);
  readdir.mock.restore();
  const open = busy(t, 'openSync', file);
  tracker.scan(false);
  open.mock.restore();
  assert.equal(tracker.model.codexUnlistedAtStartup.size, 0);
  tracker.scan(false);
  assert.equal(tailOffset(tracker, file), fs.statSync(file).size);
  await resume();
});

const MADE_AT = T0 + 30 * MIN + 5 * SEC;
const THREAD = v7(T0);
// What the rollout is; the id in its file name; its session_meta's time and id; whether the first
// scan that lists it cannot read it.
for (const [what, nameId, metaAt, metaId, unreadFirst] of [
  ['a rollout', OTHER_SESSION, MADE_AT, OTHER_SESSION, false],
  ['a rollout, unreadable at the first scan that lists it,', OTHER_SESSION, MADE_AT, OTHER_SESSION, true],
  ['a later rollout, whose session_meta carries its thread\'s older time,', `${THREAD}_${v7(MADE_AT)}`, T0, THREAD, false],
]) {
  test(`codex: ${what} made after startup under a folder the startup scan cannot list is read from its start, so its build counts once, as in replay`, async (t) => {
    const { world, file, tracker } = savedRollout(t);
    const readdir = busy(t, 'readdirSync', path.dirname(file));
    tracker.scan(true);
    world.clock.set(MADE_AT);
    const made = world.codexFile(nameId);
    const change = codex.fileChanged(MADE_AT, 'made-1', [path.join(world.projectDir, 'src', 'c.js')]);
    appendJsonl(made, [codex.meta(metaAt, metaId, world.projectDir), change], MADE_AT);
    readdir.mock.restore();
    if (unreadFirst) {
      const open = busy(t, 'openSync', made);
      tracker.scan(false);
      open.mock.restore();
    }
    tracker.scan(false);
    tracker.pollFiles();
    assert.equal(tracker.snapshot().projects[0].totalBuilds, 2);
    assert.equal((await replayAt(world, MADE_AT)).projects[0].totalBuilds, 2);
  });
}

test('codex: a rollout under a folder the startup scan cannot list whose own id is dated past the clock keeps its end-of-file tail, as one that was there at startup', (t) => {
  const { world, file, tracker } = savedRollout(t);
  const id = v7(T0 + 2 * 24 * 60 * MIN);
  const ahead = world.codexFile(id);
  const change = codex.fileChanged(T0 + 1 * SEC, 'ahead-1', [path.join(world.projectDir, 'src', 'c.js')]);
  appendJsonl(ahead, [codex.meta(T0, id, world.projectDir), change], T0 + 1 * SEC);
  const readdir = busy(t, 'readdirSync', path.dirname(file));
  tracker.scan(true);
  readdir.mock.restore();
  tracker.scan(false);
  tracker.pollFiles();
  assert.equal(tailOffset(tracker, ahead), fs.statSync(ahead).size);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);
});

test('codex: a folder the startup scan cannot list is forgotten once it is gone', (t) => {
  const { file, tracker } = savedRollout(t);
  const readdir = busy(t, 'readdirSync', path.dirname(file));
  tracker.scan(true);
  readdir.mock.restore();
  assert.equal(tracker.model.codexUnlistedAtStartup.size, 1);
  fs.rmSync(path.dirname(file), { recursive: true });
  tracker.scan(false);
  assert.equal(tracker.model.codexUnlistedAtStartup.size, 0);
});

test('codex: a cold startup tail is dropped once its root is gone for three scans', (t) => {
  const { world, tracker } = savedRollout(t);
  tracker.scan(true);
  fs.rmSync(world.codexRoot, { recursive: true });
  for (let scans = 0; scans < 3; scans++) tracker.scan(false);
  assert.equal(tracker.model.codexTailsByRollout.size, 0);
});

// Ported from kit/done/multi-provider/edge-validation.mjs.
test('codex adapter: records copied from a parent before the child session_meta are ignored', () => {
  const childId = '019f0000-0000-7000-8000-000000000055';
  const parentId = '019f0000-0000-7000-8000-000000000044';
  let state = createAdapterState('codex', { sessionId: childId });
  const adapt = (record) => {
    const result = adaptLine('codex', JSON.stringify(record), state, { now: T0 });
    state = result.state;
    return result.signals;
  };
  assert.deepEqual(adapt({ type: 'session_meta', payload: {
    id: parentId, session_id: parentId, cwd: 'C:\\parent', thread_source: 'user',
  } }), []);
  assert.deepEqual(adapt({ type: 'event_msg', payload: {
    type: 'patch_apply_end', success: true, call_id: 'parent-call',
    changes: { 'C:\\parent\\secret.js': { type: 'update' } },
  } }), []);
  const [session] = adapt({ type: 'session_meta', payload: {
    id: childId, session_id: parentId, cwd: 'C:\\child',
    source: { subagent: {} }, parent_thread_id: parentId,
  } });
  assert.deepEqual(session, { type: 'session', sessionId: childId, cwd: 'C:\\child', kind: 'drone', provider: 'codex', ts: T0 });
  assert.equal(state.parentSessionId, parentId);
});

test('codex: a forked child rollout found mid-run is a drone and skips its copied parent prefix', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const parentId = '019f0000-0000-7000-8000-000000000044';
  const childId = '019f0000-0000-7000-8000-000000000055';
  appendJsonl(world.codexFile(parentId), [codex.meta(T0, parentId, dir)], T0);
  const { tracker, take } = world.live();
  tracker.scan(true);
  take();

  world.clock.set(T0 + 5 * SEC);
  appendJsonl(world.codexFile(childId), [
    codex.meta(T0 + 1 * SEC, parentId, dir),
    codex.patched(T0 + 2 * SEC, 'parent-call', [path.join(dir, 'src', 'parent.js')]),
    codex.meta(T0 + 3 * SEC, childId, dir, {
      session_id: parentId, thread_source: 'subagent', parent_thread_id: parentId,
    }),
    codex.patched(T0 + 4 * SEC, 'child-call', [path.join(dir, 'src', 'child.js')]),
  ], T0 + 5 * SEC);
  tracker.scan(false);
  tracker.pollFiles();

  const events = take();
  assert.deepEqual(ofType(events, 'ship-spawned').map((event) => pick(['id', 'kind', 'name'])(event.ship)),
    [{ id: `ship:codex:${childId}`, kind: 'drone', name: 'Codex-2' }]);
  assert.deepEqual(ofType(events, 'build'), [], 'a rollout found mid-run is read in catchup mode');
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1, 'only the child\'s own patch counts');
  assert.deepEqual(tracker.snapshot().ships.map((ship) => [ship.id, ship.builds]),
    [[`ship:codex:${parentId}`, 0], [`ship:codex:${childId}`, 1]]);
});

// Ported from kit/done/multi-provider/edge-validation.mjs.
test('codex: moving a rollout from sessions to archived_sessions keeps one ship and dedupes builds by call id', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const activeFile = world.codexFile();
  const archiveFile = path.join(world.codexArchive, path.basename(activeFile));
  appendJsonl(activeFile, [codex.meta(T0, CODEX_SESSION, dir, { thread_source: undefined, source: 'cli' })], T0);
  const { tracker } = world.live({ codexSessionDirs: [world.codexRoot, world.codexArchive] });
  tracker.scan(true);
  const build = (callId, file, at) => [
    codex.patchCall(at, callId),
    codex.patched(at, callId, [path.join(dir, 'src', file)]),
    codex.patchOutput(at, callId),
  ];

  world.clock.set(T0 + 1 * SEC);
  appendJsonl(activeFile, build('build-one', 'one.js', T0 + 1 * SEC));
  tracker.pollFiles();
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);

  fs.mkdirSync(world.codexArchive, { recursive: true });
  fs.renameSync(activeFile, archiveFile);
  tracker.scan(false);
  world.clock.set(T0 + 2 * SEC);
  appendJsonl(archiveFile, [
    ...build('build-one', 'one.js', T0 + 2 * SEC),
    ...build('build-two', 'two.js', T0 + 2 * SEC),
  ]);
  tracker.pollFiles();
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.projects[0].totalBuilds, 2);
  assert.deepEqual(snapshot.ships.map((ship) => ship.id), [CODEX_SHIP_ID]);
});

test('codex: a rollout named with no UUID keeps its tail when it moves to archived_sessions, so a build from before startup counts once, as in replay', async (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  const roots = { codexSessionDirs: [world.codexRoot, world.codexArchive] };
  const activeFile = path.join(path.dirname(world.codexFile()), 'session.jsonl');
  const archiveFile = path.join(world.codexArchive, path.relative(world.codexRoot, activeFile));
  appendJsonl(activeFile, [
    codex.meta(T0, 'Some-Session', dir), codex.fileChanged(T0 + 1 * SEC, 'item-1', [path.join(dir, 'src', 'a.js')]),
  ], T0 + 1 * SEC);
  // What an earlier run counted and saved.
  writeState(world.statePath, { version: 2, projects: { demo: { path: dir, buckets: { src: 1 }, totalBuilds: 1, firstSeen: T0 } } });
  world.clock.set(T0 + 2 * SEC);
  const { tracker } = world.live(roots);
  tracker.scan(true);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);

  fs.mkdirSync(path.dirname(archiveFile), { recursive: true });
  fs.renameSync(activeFile, archiveFile);
  tracker.scan(false);
  tracker.pollFiles();
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);

  const { source } = world.replay(roots);
  await source.index();
  await source.seek(T0 + 2 * SEC);
  assert.equal(source.snapshot().projects[0].totalBuilds, 1);
});

// Ported from kit/done/multi-provider/edge-validation.mjs.
test('classifyTool maps Codex tool names onto the shared status vocabulary', () => {
  const expected = [
    ['exec', 'Bash', 'Gathering Resources'],
    ['wait', 'Bash', 'Gathering Resources'],
    ['browser', 'WebSearch', 'Scanning'],
    ['create_goal', 'TodoWrite', 'Planning'],
    ['list_files', 'Read', 'Exploring'],
    ['request_user_input', 'AskUserQuestion', 'Working'],
  ];
  for (const [name, tool, status] of expected) {
    assert.deepEqual(classifyTool(name), { tool, status, build: false }, name);
  }
});
