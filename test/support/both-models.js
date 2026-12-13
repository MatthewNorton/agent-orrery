'use strict';

// One transcript fed to the live Tracker and to the history ReplaySource, for the tests that
// compare the two models.

const fs = require('node:fs');
const path = require('node:path');
const { SEC, T0, CODEX_SESSION, TASK_ID, appendJsonl, createWorld, claude, codex } = require('./transcripts');

function claudeSession(dir, root) {
  return [
    claude.prompt(dir, T0),
    claude.tool(dir, T0 + 1 * SEC, 'toolu_read', 'Read', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_read'),
    claude.tool(dir, T0 + 3 * SEC, 'toolu_edit', 'Edit', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.result(dir, T0 + 4 * SEC, 'toolu_edit'),
    claude.tool(dir, T0 + 5 * SEC, 'toolu_write', 'Write', { file_path: path.join(dir, 'notes.md') }),
    claude.result(dir, T0 + 6 * SEC, 'toolu_write'),
    claude.tool(dir, T0 + 7 * SEC, 'toolu_out', 'Edit', { file_path: path.join(root, 'elsewhere', 'x.js') }),
    claude.result(dir, T0 + 8 * SEC, 'toolu_out'),
    claude.tool(dir, T0 + 9 * SEC, 'toolu_mcp', 'mcp__probe__lookup', {}),
    claude.result(dir, T0 + 10 * SEC, 'toolu_mcp'),
    claude.tool(dir, T0 + 11 * SEC, 'toolu_task', 'Task', { description: 'Survey' }),
    claude.result(dir, T0 + 12 * SEC, 'toolu_task'),
    claude.turnDone(dir, T0 + 13 * SEC),
    claude.prompt(dir, T0 + 14 * SEC, 'next'),
  ];
}

function codexSession(dir) {
  return [
    codex.meta(T0, CODEX_SESSION, dir),
    codex.event(T0 + 1 * SEC, 'task_started'),
    codex.userText(T0 + 2 * SEC, `agent-universe:${TASK_ID}`),
    codex.call(T0 + 3 * SEC, 'call-exec', 'exec_command'),
    codex.output(T0 + 4 * SEC, 'call-exec'),
    codex.patchCall(T0 + 5 * SEC, 'call-patch'),
    codex.patched(T0 + 6 * SEC, 'call-patch', [path.join(dir, 'src', 'x.js')]),
    codex.patchOutput(T0 + 7 * SEC, 'call-patch'),
    codex.event(T0 + 8 * SEC, 'task_complete'),
  ];
}

// Live sees the first record at startup (tailed from EOF) and the rest in one
// poll at the last record's time; replay seeks to the first record and
// advances to the same time. `files(dir, world)`, in place of `records`, gives
// several transcripts as { file, records, atStartup }: the first `atStartup` (1)
// records are on disk before the first scan. `startupBytes` is the first one's.
async function runBoth(t, { provider = 'claude', records, cwd, files } = {}) {
  const world = createWorld(t);
  const dir = cwd || world.projectDir;
  const build = records || (provider === 'claude' ? claudeSession : codexSession);
  const transcripts = files ? files(dir, world)
    : [{ file: provider === 'claude' ? world.claudeFile() : world.codexFile(), records: build(dir, world.root) }];
  const end = Math.max(...transcripts.map((item) => Date.parse(item.records.at(-1).timestamp)));

  for (const { file, records: lines, atStartup = 1 } of transcripts) appendJsonl(file, lines.slice(0, atStartup), T0);
  const startupBytes = fs.statSync(transcripts[0].file).size;
  const live = world.live();
  live.tracker.scan(true);
  live.take();
  world.clock.set(end);
  for (const { file, records: lines, atStartup = 1 } of transcripts) appendJsonl(file, lines.slice(atStartup), end);
  live.tracker.pollFiles();
  const liveEvents = live.take();

  const replay = world.replay();
  await replay.source.index();
  await replay.source.seek(T0);
  replay.take();
  await replay.source.advanceTo(end);
  const replayEvents = replay.take();

  return {
    world,
    startupBytes,
    live: { tracker: live.tracker, events: liveEvents, snapshot: live.tracker.snapshot() },
    replay: { source: replay.source, events: replayEvents, snapshot: replay.source.snapshot() },
  };
}

// History's snapshot at `at`, from a ReplaySource built now: it indexes the transcript as written
// so far.
async function replayAt(world, at) {
  const replay = world.replay();
  await replay.source.index();
  await replay.source.seek(T0);
  await replay.source.advanceTo(at);
  return replay.source.snapshot();
}

/** A snapshot's first ship's lastEvent and first project's lastActivity, from T0. */
const times = (snapshot) => [snapshot.ships[0].lastEvent - T0, snapshot.projects[0].lastActivity - T0];

module.exports = { runBoth, replayAt, times };
