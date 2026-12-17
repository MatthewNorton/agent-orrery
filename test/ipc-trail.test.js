'use strict';

// src/main/ipc/trail.js: the SHIP'S LOG's Export .md, over a live Tracker with a session in its
// log: the frame guard, one export at a time, the project check, the save dialog and the write.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTrailIpc, exportFileName } = require('../src/main/ipc/trail');
const { createReplayControl } = require('../src/main/replay-control');
const { projectMarkdown } = require('../src/main/trail/markdown');
const words = require('../src/main/trail/words');
const { fakeCtx, trustedEvent, untrustedEvent } = require('./support/main-wiring');
const { MIN, SEC, SLUG, T0, claude } = require('./support/transcripts');
const { appendAndPoll, startClaude, sweepAt } = require('./support/live-session');

const NOW = new Date(2026, 11, 16, 18, 30).getTime();
const failed = (code) => ({ ok: false, code });

// A live Claude session that edited src/a.js. `answer(options)` is the save dialog's: a path, or
// null for Cancel; it may wait.
function exporter(t, options) {
  const session = startClaude(t, options);
  const { tracker, dir, world } = session;
  appendAndPoll(session, [
    claude.tool(dir, T0 + 1 * SEC, 'toolu_e1', 'Edit', { file_path: path.join(dir, 'src', 'a.js') }),
    claude.result(dir, T0 + 2 * SEC, 'toolu_e1'),
  ], T0 + 2 * SEC);
  const ctx = fakeCtx({ tracker });
  ctx.replay = createReplayControl(ctx);
  t.after(() => ctx.replay.reset());
  const out = path.join(world.root, 'exports');
  fs.mkdirSync(out);
  const electron = { dialogs: [], answer: async () => null };
  electron.app = { getPath: (name) => (name === 'documents' ? out : null) };
  electron.dialog = {
    async showSaveDialog(win, dialogOptions) {
      electron.dialogs.push([win, dialogOptions]);
      const file = await electron.answer(dialogOptions);
      return { canceled: !file, filePath: file || '' };
    },
  };
  const { handleTrailExport } = createTrailIpc(ctx, electron, () => NOW);
  const event = trustedEvent(ctx.win);
  return {
    ...session, ctx, electron, out, event, handleTrailExport,
    run: (projectId = SLUG, from = event) => handleTrailExport(from, projectId),
    written: () => fs.readdirSync(out),
    name: tracker.projects.get(SLUG).name,
  };
}

test('trail export: writes the project\'s whole log where the viewer chose, and answers the file\'s name only', async (t) => {
  const { tracker, dir, ctx, electron, out, run, name } = exporter(t);
  const file = path.join(out, 'notes.md');
  electron.answer = async () => file;
  assert.deepEqual(await run(), { ok: true, name: 'notes.md' });
  const expected = projectMarkdown(tracker.trail.view(SLUG, tracker.trailRunning(), words.EXPORT), { project: name, now: NOW });
  assert.equal(fs.readFileSync(file, 'utf8'), expected);
  assert.match(expected, /^- \d\d:\d\d Formed a planet: edited a file in `src`\n {2}- `src[\\/]a\.js`$/m);
  const [[win, options]] = electron.dialogs;
  assert.deepEqual(options.properties, ['showOverwriteConfirmation']);
  assert.equal(win, ctx.win);
  assert.deepEqual(options.filters, [{ name: 'Markdown', extensions: ['md'] }]);
  assert.equal(options.defaultPath, path.join(out, exportFileName(name, NOW)));
  assert.match(path.basename(options.defaultPath), /^ships-log-[A-Za-z0-9._-]+-2026-12-16\.md$/);
  assert.ok(expected.includes(`# Ship's log: \`${name}\``), 'a project with a folder goes by its name');
});

test('trail export: the log is worded once an export, after the dialog', async (t) => {
  const { electron, out, run } = exporter(t);
  const worded = t.mock.method(words, 'sessionView');
  electron.answer = async () => { assert.equal(worded.mock.callCount(), 0, 'nothing worded before the dialog'); return path.join(out, 'log.md'); };
  assert.deepEqual(await run(), { ok: true, name: 'log.md' });
  assert.equal(worded.mock.callCount(), 1, 'its one session, once');
});

test('trail export: a window that moved to another source while the dialog was open writes nothing', async (t) => {
  const { ctx, electron, out, run, written } = exporter(t);
  electron.answer = async () => {
    ctx.activeSource = { snapshot: () => ({ projects: [], ships: [], feed: [], eventSequence: 0 }) };
    return path.join(out, 'log.md');
  };
  assert.deepEqual(await run(), failed('UNKNOWN_PROJECT'));
  assert.deepEqual(written(), []);
});

test('trail export: a project with no folder, or named by its id, goes by "a project"; the home folder by "Home folder"', async (t) => {
  const { tracker, dir, electron, out, run } = exporter(t);
  const project = tracker.projects.get(SLUG);
  const cases = [
    [{ path: null, name: SLUG }, 'project', 'a project'],
    [{ path: dir, name: SLUG }, 'project', 'a project'],
    [{ path: null, name: 'Orion' }, 'project', 'a project'],
    [{ path: require('node:os').homedir(), name: 'account-name' }, 'home-folder', '`Home folder`'],
    // A folder not in canonical form is not placed by the home-folder rule, so it is not named.
    [{ path: require('node:os').homedir() + path.sep, name: 'account-name' }, 'project', 'a project'],
    [{ path: `${dir}${path.sep}.${path.sep}`, name: 'Orion' }, 'project', 'a project'],
  ];
  for (const [fields, file, title] of cases) {
    Object.assign(project, fields);
    electron.answer = async () => path.join(out, 'log.md');
    assert.deepEqual(await run(), { ok: true, name: 'log.md' }, JSON.stringify(fields));
    const text = fs.readFileSync(path.join(out, 'log.md'), 'utf8');
    assert.equal(text.split('\n')[0], `# Ship's log: ${title}`);
    assert.equal(path.basename(electron.dialogs.at(-1)[1].defaultPath), `ships-log-${file}-2026-12-16.md`);
    for (const kept of [SLUG, 'account-name', 'Orion']) assert.ok(!text.includes(kept), `${kept} in ${JSON.stringify(fields)}`);
  }
});

test('trail export: a canceled dialog writes nothing', async (t) => {
  const { electron, run, written } = exporter(t);
  electron.answer = async () => null;
  assert.deepEqual(await run(), failed('CANCELED'));
  assert.deepEqual([electron.dialogs.length, written()], [1, []]);
});

test('trail export: a write that fails says so, in main\'s console too, and the next export runs', async (t) => {
  const { electron, out, run, written } = exporter(t);
  const warned = t.mock.method(console, 'warn', () => {});
  fs.mkdirSync(path.join(out, 'taken.md'));
  for (const target of [path.join(out, 'missing', 'log.md'), path.join(out, 'taken.md')]) {
    electron.answer = async () => target;
    assert.deepEqual(await run(), failed('WRITE_FAILED'), target);
  }
  assert.equal(warned.mock.calls.length, 2);
  assert.match(String(warned.mock.calls[0].arguments[0]), /^\[trail\] export failed: /);
  assert.deepEqual(written(), ['taken.md']);
  assert.equal(fs.readdirSync(path.join(out, 'taken.md')).length, 0, 'the folder in the file\'s place is left as it was');
  electron.answer = async () => path.join(out, 'log.md');
  assert.deepEqual(await run(), { ok: true, name: 'log.md' });
});

// The timeout: a second export let through would wait on its own dialog for good.
test('trail export: a second export while one is open is turned away, and the next one after it runs', { timeout: 10_000 }, async (t) => {
  const { electron, out, run } = exporter(t);
  let choose;
  electron.answer = () => new Promise((resolve) => { choose = resolve; });
  const first = run();
  assert.deepEqual(await run(), failed('BUSY'));
  assert.equal(electron.dialogs.length, 1, 'no second dialog');
  choose(path.join(out, 'first.md'));
  assert.deepEqual(await first, { ok: true, name: 'first.md' });
  electron.answer = async () => path.join(out, 'second.md');
  assert.deepEqual(await run(), { ok: true, name: 'second.md' });
});

test('trail export: a call from any frame but the app\'s own page gets nothing, not even a dialog', async (t) => {
  const { ctx, electron, run, written } = exporter(t);
  electron.answer = async () => { throw new Error('no dialog may open'); };
  assert.deepEqual(await run(SLUG, untrustedEvent(ctx.win)), failed('INVALID'));
  assert.deepEqual([electron.dialogs.length, written()], [0, []]);
});

test('trail export: an id that names no project the window shows opens no dialog, and one that is no id is never looked up', async (t) => {
  const { ctx, electron, event, handleTrailExport } = exporter(t);
  const lookups = t.mock.method(ctx.replay, 'visibleProject');
  for (const id of ['', ' ', 42, null, undefined, { id: SLUG }, [SLUG], 'x'.repeat(300), `a${String.fromCodePoint(0)}b`]) {
    assert.deepEqual(await handleTrailExport(event, id), failed('UNKNOWN_PROJECT'), String(id));
  }
  assert.equal(lookups.mock.callCount(), 0);
  assert.deepEqual(await handleTrailExport(event, 'nope'), failed('UNKNOWN_PROJECT'));
  assert.deepEqual([lookups.mock.callCount(), electron.dialogs.length], [1, 0]);
});

test('trail export: a project with no log yet says so and opens no dialog', async (t) => {
  const quiet = path.join(require('node:os').tmpdir(), 'au-quiet-project');
  const { tracker, electron, run } = exporter(t, { saved: { quiet: { path: quiet, buckets: {}, totalBuilds: 0, firstSeen: T0 - MIN } } });
  assert.ok(tracker.projects.has('quiet'));
  assert.deepEqual(await run('quiet'), failed('EMPTY'));
  assert.equal(electron.dialogs.length, 0);
});

test('trail export: a project forgotten while the dialog was open writes nothing', async (t) => {
  const session = exporter(t);
  const { tracker, electron, out, run, written } = session;
  sweepAt(session, T0 + 2 * SEC + 5 * MIN + 1); // the ship warps out: a project an agent works in is not forgotten
  electron.answer = async () => { tracker.forgetProject(SLUG); return path.join(out, 'log.md'); };
  assert.deepEqual(await run(), failed('UNKNOWN_PROJECT'));
  assert.deepEqual(written(), []);
});

test('trail export: from history, the live log of the project at the same path; a history project with no live one is unknown', async (t) => {
  const { ctx, dir, electron, out, run } = exporter(t);
  const projects = [{ id: 'history-7', path: dir, name: 'Demo then' }, { id: 'history-8', path: path.join(dir, 'gone'), name: 'Gone' }];
  ctx.activeSource = { snapshot: () => ({ projects, ships: [], feed: [], eventSequence: 0 }) };
  electron.answer = async () => path.join(out, 'then.md');
  assert.deepEqual(await run('history-7'), { ok: true, name: 'then.md' });
  const text = fs.readFileSync(path.join(out, 'then.md'), 'utf8');
  assert.match(text, /^# Ship's log: `Demo then`$/m);
  assert.match(text, /edited a file in `src`/);
  for (const id of ['history-8', SLUG]) assert.deepEqual(await run(id), failed('UNKNOWN_PROJECT'), id);
});

test('trail export: a log that cannot be worded fails without a dialog', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { tracker, electron, run } = exporter(t);
  t.mock.method(tracker.trail.store, 'list', () => { throw new Error('unreadable'); });
  assert.deepEqual(await run(), failed('WRITE_FAILED'));
  assert.equal(electron.dialogs.length, 0);
});

test('trail export: the file name offered keeps only plain characters of the project\'s name', () => {
  const named = (safe) => `ships-log-${safe}-2026-12-16.md`;
  const names = {
    'orion-api': 'orion-api', '../../etc/passwd': 'etc-passwd', 'C:\\Users\\x': 'C-Users-x', 'a b\tc': 'a-b-c',
    '...': 'project', '': 'project', 'проект': 'project', 'CON': 'CON', '.hidden.': 'hidden', ['x'.repeat(200)]: 'x'.repeat(60),
  };
  for (const [name, safe] of Object.entries(names)) assert.equal(exportFileName(name, NOW), named(safe), name);
  assert.equal(exportFileName(null, NOW), named('project'));
  // A Windows device name is one up to its first dot, in any case: the fixed words come first.
  for (const name of ['com1.a', 'nul', 'NUL.txt', 'lpt9']) {
    assert.doesNotMatch(exportFileName(name, NOW), /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i, name);
  }
});

// ---- the log's recording level (au:trail-settings) ----

function levels(t) {
  const session = startClaude(t, { trackerOptions: { trail: true } });
  const ctx = fakeCtx({ tracker: session.tracker });
  const { handleTrailSettings } = createTrailIpc(ctx, {}, () => NOW);
  const event = trustedEvent(ctx.win);
  const file = path.join(path.dirname(session.world.statePath), 'trail-settings.json');
  return { ...session, ctx, event, file, ask: (...args) => handleTrailSettings(event, ...args), handleTrailSettings };
}

test('trail settings: no argument answers the level; a change is saved, applied and answered', (t) => {
  const { tracker, file, ask } = levels(t);
  assert.deepEqual(ask(), { ok: true, level: 1 });
  assert.deepEqual(ask({ level: 2 }), { ok: true, level: 2 });
  assert.deepEqual([ask(), tracker.trailLevel(), JSON.parse(fs.readFileSync(file, 'utf8')).level], [{ ok: true, level: 2 }, 2, 2]);
  assert.deepEqual(ask({ level: 1 }), { ok: true, level: 1 });
  assert.equal(tracker.trailLevel(), 1);
});

test('trail settings: anything but no argument or exactly { level: 1 | 2 } is refused, and changes nothing', (t) => {
  const { tracker, file, ask } = levels(t);
  const bad = [
    null, 2, '2', true, [], [2], {}, { level: 3 }, { level: 0 }, { level: '2' }, { level: 2.5 }, { level: null },
    { level: 2, more: 1 }, { Level: 2 }, Object.assign(Object.create({ level: 2 }), {}),
  ];
  for (const change of bad) assert.deepEqual(ask(change), failed('INVALID'), JSON.stringify(change));
  assert.equal(tracker.trailLevel(), 1);
  assert.equal(fs.existsSync(file), false);
});

test('trail settings: a call from any frame but the app\'s own page changes nothing, and learns nothing', (t) => {
  const { ctx, tracker, file, handleTrailSettings } = levels(t);
  for (const change of [undefined, { level: 2 }]) {
    assert.deepEqual(handleTrailSettings(untrustedEvent(ctx.win), change), failed('INVALID'));
  }
  assert.equal(tracker.trailLevel(), 1);
  assert.equal(fs.existsSync(file), false);
});

test('trail settings: a level that could not be saved says so, in main\'s console too, and the level stays', (t) => {
  const { tracker, file, ask } = levels(t);
  const warned = t.mock.method(console, 'warn', () => {});
  fs.mkdirSync(file);
  assert.deepEqual(ask({ level: 2 }), failed('WRITE_FAILED'));
  assert.equal(tracker.trailLevel(), 1);
  assert.match(String(warned.mock.calls.at(-1).arguments[0]), /^\[trail\] the log's settings could not be saved: /);
});

test('trail settings: a move to level 1 that could not be saved says so, and the level asked for next is 1', (t) => {
  const { file, ask } = levels(t);
  t.mock.method(console, 'warn', () => {});
  assert.deepEqual(ask({ level: 2 }), { ok: true, level: 2 });
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(ask({ level: 1 }), failed('WRITE_FAILED'));
  assert.deepEqual(ask(), { ok: true, level: 1 });
});

test('trail settings: with no live Tracker the call is unavailable', () => {
  const ctx = fakeCtx();
  ctx.tracker = null;
  const { handleTrailSettings } = createTrailIpc(ctx, {});
  assert.deepEqual(handleTrailSettings(trustedEvent(ctx.win)), failed('UNAVAILABLE'));
});

test('trail settings: while the saved level is not known, the answer holds no level', () => {
  const asked = [];
  const ctx = fakeCtx({ tracker: { trailLevel: (level) => { asked.push(level); return level ?? null; } } });
  const { handleTrailSettings } = createTrailIpc(ctx, {}, () => NOW);
  const event = trustedEvent(ctx.win);
  assert.deepEqual(handleTrailSettings(event), { ok: true });
  assert.deepEqual(handleTrailSettings(event, { level: 1 }), { ok: true, level: 1 });
  assert.deepEqual(asked, [undefined, 1]);
});
