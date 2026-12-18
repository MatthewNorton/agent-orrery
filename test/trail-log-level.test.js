'use strict';

// src/main/trail/log.js's recording level (trail/settings.js), through a live Tracker that saves its
// log: at level 1 a session's title is kept nowhere; at level 2 it is kept with the session until
// the level goes back to 1, which takes it from memory and from the day files at once.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const words = require('../src/main/trail/words');
const { projectMarkdown } = require('../src/main/trail/markdown');
const { SETTINGS_FILE } = require('../src/main/trail/settings');
const { SEC, MIN, T0, SLUG, SHIP_ID, CLAUDE_SESSION, appendJsonl, createWorld, claude } = require('./support/transcripts');
const { startClaude, appendAndPoll, sweepAt } = require('./support/live-session');
const { DAY, TODAY, read } = require('./support/trail');

/** The level file as the app writes it. */
const savedLevel = (level) => `${JSON.stringify({ format: 'agent-orrery-trail-settings', version: 1, level })}\n`;

// Made-up titles whose marks no other text in a test's files holds.
const CANARY = 'Canary 7f3e: invoices for Acme';
const NAMED = 'Named 9b1c for Acme';
const LEAK = /7f3e|9b1c/;
const titles = () => [{ type: 'ai-title', aiTitle: CANARY, sessionId: 's' }, { type: 'custom-title', customTitle: NAMED, sessionId: 's' }];

// A live Claude session whose Tracker saves its log, and every `trail` event it sends.
function started(t, options = {}) {
  const session = startClaude(t, { ...options, trackerOptions: { trail: true } });
  const sent = [];
  session.tracker.on('trail', (updates) => sent.push(...updates));
  const stateDir = path.dirname(session.world.statePath);
  return { ...session, sent, stateDir, dayFile: path.join(stateDir, 'trail', `${TODAY}.json`) };
}

// What the log shows of the project: its store, its events, the window's answer and the export.
function shown({ tracker, sent }) {
  const exported = projectMarkdown(tracker.trail.view(SLUG, tracker.trailRunning(), words.EXPORT), { project: 'demo', now: T0 });
  return JSON.stringify([tracker.trail.store.list(), sent, tracker.trailView(tracker.projects.get(SLUG), true), exported]);
}

// Every file under the state folder, as text.
const files = (stateDir) => fs.readdirSync(stateDir, { recursive: true }).map((name) => path.join(stateDir, name))
  .filter((file) => fs.statSync(file).isFile()).map((file) => fs.readFileSync(file, 'utf8')).join('\n');

const edit = (dir, ts, id = 'toolu_e1') => claude.tool(dir, ts, id, 'Edit', { file_path: path.join(dir, 'src', 'a.js') });

test('trail level: at level 1, the default, a title is kept nowhere: not in the log, its events, the window\'s answer, an export or a file', (t) => {
  const session = started(t);
  const { dir, tracker, world, sent, stateDir } = session;
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  assert.equal(tracker.ships.get(SHIP_ID).title, NAMED, 'the live ship has it, for the log to read');
  assert.equal(tracker.trailLevel(), 1);
  assert.ok(sent.some((update) => update.session), 'the session went out');
  tracker.trail.save();
  assert.doesNotMatch(shown(session), LEAK);
  assert.doesNotMatch(JSON.stringify(tracker.snapshot()), LEAK);
  world.clock.set(T0 + 2 * SEC);
  tracker.stop();
  assert.doesNotMatch(files(stateDir), LEAK);
  assert.equal(fs.existsSync(path.join(stateDir, SETTINGS_FILE)), false, 'no level was set, so no file');
});

test('trail level: at level 2 the title goes with the session everywhere; back at level 1 it goes from all of it at once', (t) => {
  const session = started(t);
  const { dir, tracker, world, sent, stateDir, dayFile } = session;
  assert.equal(tracker.trailLevel(2), 2);
  assert.equal(fs.readFileSync(path.join(stateDir, SETTINGS_FILE), 'utf8'), savedLevel(2));
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  assert.equal(sent.at(-1).session.title, NAMED, 'the name the person gave it, before Claude\'s own');
  assert.equal(tracker.trailView(tracker.projects.get(SLUG), true).sessions[0].title, NAMED);
  assert.match(projectMarkdown(tracker.trail.view(SLUG, tracker.trailRunning(), words.EXPORT), { project: 'demo', now: T0 }),
    /^- Asked: `Named 9b1c for Acme`$/m);
  tracker.trail.save();
  assert.equal(read(dayFile).sessions[0].title, NAMED);

  sent.length = 0;
  assert.equal(tracker.trailLevel(1), 1);
  assert.equal(fs.readFileSync(path.join(stateDir, SETTINGS_FILE), 'utf8'), savedLevel(1));
  assert.deepEqual(sent.map((update) => update.session.title), [null], 'the window is sent the session without its title');
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK, 'the day file is written again at once');
  assert.doesNotMatch(shown(session), LEAK);
  // And titles that come after are not kept.
  appendAndPoll(session, [...titles(), edit(dir, T0 + 2 * SEC, 'toolu_e2')], T0 + 2 * SEC);
  world.clock.set(T0 + 3 * SEC);
  tracker.stop();
  assert.doesNotMatch(shown(session), LEAK);
  assert.doesNotMatch(files(stateDir), LEAK);
});

test('trail level: turning level 2 on titles the session in view at once, and the next run reads the level back', (t) => {
  const session = started(t);
  const { dir, tracker, world, sent } = session;
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  sent.length = 0;
  tracker.trailLevel(2);
  assert.deepEqual(sent.map((update) => update.session.title), [NAMED]);
  world.clock.set(T0 + 2 * SEC);
  tracker.stop();

  const next = world.live({ trail: true });
  assert.equal(next.tracker.trailLevel(), 2);
  next.tracker.trail.load();
  assert.equal(next.tracker.trail.store.list()[0].title, NAMED, 'read back from the day file');
});

test('trail level: a day file that holds a title, read at level 1, is written again without it at the next save', (t) => {
  const session = started(t);
  const { dir, tracker, world, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  // A run whose level file says 1, as one that lost the file does.
  fs.writeFileSync(path.join(session.stateDir, SETTINGS_FILE), savedLevel(1));
  world.clock.set(T0 + 2 * SEC);
  const next = world.live({ trail: true });
  next.tracker.trail.load();
  assert.equal(Object.hasOwn(next.tracker.trail.store.list()[0], 'title'), false);
  next.tracker.trail.save();
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
});

test('trail level: a Tracker not asked to save its log holds its level in memory and writes no file', (t) => {
  const session = startClaude(t);
  const { tracker, world } = session;
  assert.equal(tracker.trailLevel(2), 2);
  assert.equal(tracker.trailLevel(), 2);
  tracker.stop();
  assert.deepEqual(fs.readdirSync(path.dirname(world.statePath)), ['universe-state.json']);
});

test('trail level: a move to level 2 that could not be saved throws and changes nothing in the log', (t) => {
  const session = started(t);
  const { dir, tracker, sent, stateDir } = session;
  fs.mkdirSync(path.join(stateDir, SETTINGS_FILE));
  assert.throws(() => tracker.trailLevel(2));
  assert.equal(tracker.trailLevel(), 1);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  assert.doesNotMatch(shown(session), LEAK);
  assert.doesNotMatch(JSON.stringify(sent), LEAK);
});

test('trail level: a move to level 1 that could not be saved throws, and takes the titles all the same', (t) => {
  const session = started(t);
  const { dir, tracker, world, sent, stateDir, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  assert.match(fs.readFileSync(dayFile, 'utf8'), LEAK);
  fs.rmSync(path.join(stateDir, SETTINGS_FILE));
  fs.mkdirSync(path.join(stateDir, SETTINGS_FILE));
  sent.length = 0;
  assert.throws(() => tracker.trailLevel(1));
  assert.equal(tracker.trailLevel(), 1, 'recording less does not wait on the disk');
  assert.deepEqual(sent.map((update) => update.session.title), [null], 'and the window is told');
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
  // And titles that come after are not kept.
  appendAndPoll(session, [...titles(), edit(dir, T0 + 2 * SEC, 'toolu_e2')], T0 + 2 * SEC);
  world.clock.set(T0 + 3 * SEC);
  tracker.trail.save();
  assert.doesNotMatch(shown(session), LEAK);
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
});

test('trail level: back at level 1 the title goes from every day file that names the session', (t) => {
  const session = started(t);
  const { dir, tracker, stateDir } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  appendAndPoll(session, [edit(dir, T0 + DAY + SEC, 'toolu_e2')], T0 + DAY + SEC);
  tracker.trail.save();
  const days = () => fs.readdirSync(path.join(stateDir, 'trail')).filter((name) => /^\d{4}-\d\d-\d\d\.json$/.test(name))
    .map((name) => fs.readFileSync(path.join(stateDir, 'trail', name), 'utf8'));
  assert.deepEqual(days().map((text) => LEAK.test(text)), [true, true], 'both days name the session, title and all');
  tracker.trailLevel(1);
  assert.deepEqual(days().map((text) => LEAK.test(text)), [false, false]);
});

test('trail level: a session titled before its first work comes into view with its title; one retitled before it warps out keeps the new one', (t) => {
  const world = createWorld(t);
  const { tracker } = world.live();
  tracker.trailLevel(2);
  tracker.scan(true);
  const sent = [];
  tracker.on('trail', (updates) => sent.push(...updates));
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [{ type: 'ai-title', aiTitle: 'First words', sessionId: 's' }, claude.prompt(dir, T0 + SEC)], T0 + SEC);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  const trail = () => tracker.trail.store.list().find((each) => each.session === CLAUDE_SESSION);
  assert.equal(trail().title, 'First words');
  assert.equal(sent.at(-1).session.title, 'First words');

  // A prompt shows work but sends no event: the title it brings is read as the ship warps out.
  appendJsonl(world.claudeFile(), [{ type: 'ai-title', aiTitle: 'Last words', sessionId: 's' }, claude.prompt(dir, T0 + 2 * SEC)], T0 + 2 * SEC);
  world.clock.set(T0 + 2 * SEC);
  tracker.pollFiles();
  assert.equal(tracker.ships.get(SHIP_ID).title, 'Last words');
  sweepAt({ world, tracker, take: () => [] }, T0 + 2 * SEC + 5 * MIN + 1);
  assert.equal(trail().title, 'Last words');
});

test('trail level: a title written after a session\'s last work names it all the same', (t) => {
  const session = started(t);
  const { dir, tracker } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [{ type: 'ai-title', aiTitle: 'First words', sessionId: 's' }, edit(dir, T0 + SEC)], T0 + SEC);
  // No record of work follows the new name.
  appendAndPoll(session, [{ type: 'custom-title', customTitle: 'Renamed after', sessionId: 's' }], T0 + 2 * SEC);
  assert.equal(tracker.ships.get(SHIP_ID).title, 'Renamed after');
  sweepAt(session, T0 + 2 * SEC + 5 * MIN + 1);
  assert.equal(tracker.trail.store.list()[0].title, 'Renamed after', 'read as the ship warps out');
});

test('trail level: a title in a day file that the gate refuses goes from the file at the next save', (t) => {
  const session = started(t);
  const { dir, tracker, world, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  // As another version might have written it: longer than this one keeps.
  const day = read(dayFile);
  day.sessions[0].title = `${NAMED} ${'x'.repeat(300)}`;
  fs.writeFileSync(dayFile, JSON.stringify(day));
  world.clock.set(T0 + 2 * SEC);
  const next = world.live({ trail: true });
  assert.equal(next.tracker.trailLevel(), 2);
  next.tracker.trail.load();
  assert.equal(Object.hasOwn(next.tracker.trail.store.list()[0], 'title'), false);
  next.tracker.trail.save();
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
});

test('trail level: a settings file out of reach at startup costs no saved title: the day files wait, and the level is taken when it can be read', (t) => {
  const session = started(t);
  const { dir, tracker, world, stateDir, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  const before = fs.readFileSync(dayFile, 'utf8');
  assert.match(before, LEAK);
  // Held by another program, as a scanner holds a file on Windows.
  const settingsFile = path.join(stateDir, SETTINGS_FILE);
  let busy = true;
  const lstatSync = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    if (busy && at === settingsFile) throw Object.assign(new Error('held by another program'), { code: 'EBUSY' });
    return lstatSync(at, ...rest);
  });
  const warned = t.mock.method(console, 'warn', () => {});
  world.clock.set(T0 + 2 * SEC);
  const live = world.live({ trail: true });
  const next = live.tracker;
  assert.equal(next.trailLevel(), null, 'no level answered while the saved one is not known');
  next.trail.load();
  next.scan(true);
  assert.doesNotMatch(JSON.stringify(next.snapshot()), /settings file/, 'one miss says nothing to the viewer');
  // The session goes on, under a new name, while the level is not known.
  const renamed = 'Renamed 9b1c later';
  appendAndPoll({ ...session, ...live }, [{ type: 'custom-title', customTitle: renamed, sessionId: 's' }, edit(dir, T0 + 3 * SEC, 'toolu_e2')], T0 + 3 * SEC);
  next.trail.save();
  const held = () => next.trail.store.list().map((each) => [each.crumbs.filter((crumb) => crumb.kind === 'build').length, each.title]);
  assert.deepEqual(held(), [[1, undefined]], 'this run\'s edit alone: no day is read, no title kept');
  assert.equal(fs.readFileSync(dayFile, 'utf8'), before, 'and none is written');
  assert.match(JSON.stringify(next.snapshot()), /could not read its settings file/);
  assert.ok(warned.mock.calls.some((call) => /could not be read \(EBUSY\)/.test(call.arguments[0])));
  busy = false;
  next.trail.save();
  assert.equal(next.trailLevel(), 2);
  assert.deepEqual(held(), [[2, renamed]], 'the day read, the session in view titled');
  next.trail.save();
  assert.equal(read(dayFile).sessions[0].title, renamed);
  next.stop();
});

// At level 1, in a file edited by hand or written by something else.
for (const [which, extra] of [['a session listed again', (kept) => ({ ...kept, title: CANARY })], ['an entry that is not read', () => ({ title: NAMED })]]) {
  test(`trail level: a title on ${which} goes from the file at the next save`, (t) => {
    const session = started(t);
    const { dir, tracker, world, dayFile } = session;
    appendAndPoll(session, [edit(dir, T0 + SEC)], T0 + SEC);
    tracker.trail.save();
    tracker.stop();
    const day = read(dayFile);
    assert.equal(Object.hasOwn(day.sessions[0], 'title'), false);
    day.sessions.push(extra(day.sessions[0]));
    fs.writeFileSync(dayFile, JSON.stringify(day));
    world.clock.set(T0 + 2 * SEC);
    const next = world.live({ trail: true }).tracker;
    next.trail.load();
    next.trail.save();
    assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
    assert.equal(read(dayFile).sessions.length, 1);
    next.stop();
  });
}

test('trail level: at level 2, a session listed again under another title keeps the first, and the other goes from the file', (t) => {
  const session = started(t);
  const { dir, tracker, world, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  const day = read(dayFile);
  day.sessions.push({ ...day.sessions[0], title: CANARY });
  fs.writeFileSync(dayFile, JSON.stringify(day));
  world.clock.set(T0 + 2 * SEC);
  const next = world.live({ trail: true }).tracker;
  next.trail.load();
  next.trail.save();
  const text = fs.readFileSync(dayFile, 'utf8');
  assert.match(text, /9b1c/);
  assert.doesNotMatch(text, /7f3e/);
  next.stop();
});

test('trail level: a forget does not wait for a settings file out of reach, and the log is saved from there on', (t) => {
  const session = started(t);
  const { dir, tracker, world, stateDir, dayFile } = session;
  appendAndPoll(session, [edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  assert.equal(read(dayFile).sessions.length, 1);
  const settingsFile = path.join(stateDir, SETTINGS_FILE);
  const lstatSync = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    if (at === settingsFile) throw Object.assign(new Error('held by another program'), { code: 'EBUSY' });
    return lstatSync(at, ...rest);
  });
  t.mock.method(console, 'warn', () => {});
  world.clock.set(T0 + 2 * SEC);
  const live = world.live({ trail: true });
  const next = live.tracker;
  next.trail.load();
  next.scan(true);
  assert.equal(next.trailLevel(), null);
  next.trail.forgetProjects([SLUG]);
  assert.equal(next.trailLevel(), 1, 'the log goes on at level 1');
  assert.doesNotMatch(JSON.stringify(next.snapshot()), /settings file/, 'and the viewer is told of no wait');
  assert.equal(fs.existsSync(dayFile) ? read(dayFile).sessions.length : 0, 0, 'forgotten on disk at once');
  // What the session does next is saved, and the last save ends the run.
  appendAndPoll({ ...session, ...live }, [edit(dir, T0 + 3 * SEC, 'toolu_e2')], T0 + 3 * SEC);
  next.trail.save();
  assert.deepEqual(read(dayFile).sessions.map((each) => each.crumbs.some((crumb) => crumb.ts === T0 + 3 * SEC)), [true]);
  next.stop();
});

test('trail level: with the settings file out of reach, level 1 can be chosen, and the log is read and saved from then on', (t) => {
  const session = started(t);
  const { dir, tracker, world, stateDir, dayFile } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [...titles(), edit(dir, T0 + SEC)], T0 + SEC);
  tracker.trail.save();
  tracker.stop();
  const settingsFile = path.join(stateDir, SETTINGS_FILE);
  const lstatSync = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    if (at === settingsFile) throw Object.assign(new Error('held by another program'), { code: 'EBUSY' });
    return lstatSync(at, ...rest);
  });
  t.mock.method(console, 'warn', () => {});
  world.clock.set(T0 + 2 * SEC);
  const next = world.live({ trail: true }).tracker;
  next.trail.load();
  assert.equal(next.trailLevel(), null);
  assert.equal(next.trailLevel(1), 1, 'the choice is the level, whatever the file held');
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), savedLevel(1));
  assert.equal(next.trail.store.list().length, 1, 'the days are read');
  assert.doesNotMatch(fs.readFileSync(dayFile, 'utf8'), LEAK);
  next.stop();
});

test('trail level: a session renamed on a later day is renamed in every day file that names it', (t) => {
  const session = started(t);
  const { dir, tracker, stateDir } = session;
  tracker.trailLevel(2);
  appendAndPoll(session, [{ type: 'ai-title', aiTitle: CANARY, sessionId: 's' }, edit(dir, T0 + SEC)], T0 + SEC);
  appendAndPoll(session, [edit(dir, T0 + DAY + SEC, 'toolu_e2')], T0 + DAY + SEC);
  tracker.trail.save();
  const folder = path.join(stateDir, 'trail');
  const titled = () => fs.readdirSync(folder).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .map((name) => read(path.join(folder, name)).sessions.map((each) => each.title));
  assert.deepEqual(titled(), [[CANARY], [CANARY]]);
  appendAndPoll(session, [{ type: 'custom-title', customTitle: NAMED, sessionId: 's' }, edit(dir, T0 + DAY + 2 * SEC, 'toolu_e3')], T0 + DAY + 2 * SEC);
  tracker.trail.save();
  assert.deepEqual(titled(), [[NAMED], [NAMED]]);
});

// As a run that ended between a rename, or a first title, and its save left the files.
for (const [which, spoil] of [
  ['the older day holds the title before', ([older]) => { older.title = CANARY; }],
  ['the older day holds none', ([older]) => { delete older.title; }],
  ['the newer day holds none', ([, newer]) => { delete newer.title; }],
]) {
  test(`trail level: two day files of one session are written again with its title when ${which}`, (t) => {
    const session = started(t);
    const { dir, tracker, world, stateDir } = session;
    tracker.trailLevel(2);
    appendAndPoll(session, [{ type: 'custom-title', customTitle: NAMED, sessionId: 's' }, edit(dir, T0 + SEC)], T0 + SEC);
    appendAndPoll(session, [edit(dir, T0 + DAY + SEC, 'toolu_e2')], T0 + DAY + SEC);
    tracker.trail.save();
    tracker.stop();
    const folder = path.join(stateDir, 'trail');
    const [older, newer] = fs.readdirSync(folder).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().map((name) => path.join(folder, name));
    const days = [read(older), read(newer)];
    spoil(days.map((day) => day.sessions[0]));
    fs.writeFileSync(older, JSON.stringify(days[0]));
    fs.writeFileSync(newer, JSON.stringify(days[1]));
    world.clock.set(T0 + DAY + 2 * SEC);
    const next = world.live({ trail: true }).tracker;
    next.trail.load();
    next.trail.save();
    assert.deepEqual([read(older).sessions[0].title, read(newer).sessions[0].title], [NAMED, NAMED]);
    next.stop();
  });
}
