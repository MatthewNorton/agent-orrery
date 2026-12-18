'use strict';

// src/main/live/claude-source.js and tracker.js: where a session's helpers' (subagents') transcripts
// are read from. Only `<session>/subagents/agent-<hex>.jsonl`, while the folder is where its name
// says and the transcript is a plain file: no symbolic link or junction is followed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SEC, MIN, T0, SLUG, appendJsonl, createWorld, ofType, claude } = require('./support/transcripts');
const { startClaude, appendAndPoll, pollAt } = require('./support/live-session');
const { edit, buildsOf, withHelper, fileLink } = require('./support/helper-session');

test('helper: no link is followed: not a session folder, a `subagents` or a transcript that is one', async (t) => {
  // Each case puts a helper's edit outside where Claude Code writes it, and a link to it there.
  const cases = {
    'subagents folder': (world, elsewhere) => {
      fs.mkdirSync(path.dirname(path.dirname(world.helperFile())), { recursive: true });
      fs.symlinkSync(elsewhere, path.dirname(world.helperFile()), 'junction');
    },
    'session folder': (world, elsewhere) => {
      fs.mkdirSync(path.join(elsewhere, 'subagents'));
      fs.renameSync(path.join(elsewhere, path.basename(world.helperFile())), path.join(elsewhere, 'subagents', path.basename(world.helperFile())));
      fs.symlinkSync(elsewhere, path.dirname(path.dirname(world.helperFile())), 'junction');
    },
    transcript: (world, elsewhere, st) => {
      fs.mkdirSync(path.dirname(world.helperFile()), { recursive: true });
      if (fileLink(path.join(elsewhere, path.basename(world.helperFile())), world.helperFile())) return true;
      st.skip('no file links here');
      return false;
    },
  };
  for (const [name, link] of Object.entries(cases)) {
    await t.test(name, (st) => {
      const session = startClaude(st);
      const elsewhere = path.join(session.world.root, 'elsewhere');
      appendJsonl(path.join(elsewhere, path.basename(session.world.helperFile())),
        [edit(session.dir, T0 + SEC, 'toolu_h', path.join(session.dir, 'src', 'a.js'))], T0 + SEC);
      if (link(session.world, elsewhere, st) === false) return;
      session.world.clock.set(T0 + SEC);
      session.tracker.scan(false);
      session.tracker.pollFiles();
      assert.deepEqual([...session.tracker.files.keys()], [session.file]);
      assert.equal(session.tracker.snapshot().projects[0].totalBuilds, 0);
    });
  }
});

test('helper: a transcript swapped for a link after it was tailed is no longer read', (t) => {
  const helper = withHelper(t);
  const elsewhere = path.join(helper.world.root, 'elsewhere.jsonl');
  appendJsonl(elsewhere, [edit(helper.dir, T0 + SEC, 'toolu_h', path.join(helper.dir, 'src', 'a.js'))], T0 + SEC);
  fs.rmSync(helper.file);
  if (!fileLink(elsewhere, helper.file)) return t.skip('no file links here');
  pollAt(helper, T0 + SEC);
  assert.equal(helper.tracker.files.has(helper.file), false);
  assert.equal(helper.tracker.snapshot().projects[0].totalBuilds, 0);
});

// Where a test run cannot make a link to a file: lstat says the helper's transcript is one.
function lstatSaysLink(t, file) {
  const real = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    const st = real(at, ...rest);
    return at === file ? Object.assign(st, { isFile: () => false, isSymbolicLink: () => true }) : st;
  });
}

test('helper: a transcript lstat finds to be a link is not read, found by a scan or polled', async (t) => {
  await t.test('found by a scan', (st) => {
    const session = startClaude(st);
    const file = session.world.helperFile();
    appendJsonl(file, [edit(session.dir, T0 + SEC, 'toolu_h', path.join(session.dir, 'src', 'a.js'))], T0 + SEC);
    lstatSaysLink(st, file);
    session.world.clock.set(T0 + SEC);
    session.tracker.scan(false);
    assert.equal(session.tracker.files.has(file), false);
    assert.equal(session.tracker.model.claudeTails.has(file), false);
  });
  await t.test('polled', (st) => {
    const helper = withHelper(st);
    lstatSaysLink(st, helper.file);
    appendAndPoll(helper, [edit(helper.dir, T0 + SEC, 'toolu_h', path.join(helper.dir, 'src', 'a.js'))], T0 + SEC);
    assert.deepEqual([helper.tracker.files.has(helper.file), buildsOf(helper.tracker)], [false, [0, 0]]);
  });
});

test('helper: a session folder swapped for a junction after its helper was tailed is no longer read', (t) => {
  const helper = withHelper(t);
  const { world, tracker, dir } = helper;
  const sessionDir = path.dirname(path.dirname(helper.file));
  const elsewhere = path.join(world.root, 'elsewhere');
  const outside = path.join(elsewhere, 'subagents', path.basename(helper.file));
  appendJsonl(outside, [claude.helper(claude.prompt(dir, T0))], T0);
  fs.renameSync(sessionDir, `${sessionDir}.moved`);
  fs.symlinkSync(elsewhere, sessionDir, 'junction');
  appendJsonl(outside, [edit(dir, T0 + SEC, 'toolu_out', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  tracker.scan(false);
  tracker.pollFiles();
  assert.equal(tracker.files.has(helper.file), false);
  assert.deepEqual(buildsOf(tracker), [0, 0]);
});

test('helper: a folder out of place for one poll reads on from where it stopped once back', (t) => {
  const helper = withHelper(t);
  const { dir, tracker } = helper;
  appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  // One poll cannot resolve the folder (a sharing violation, say).
  const folder = path.dirname(helper.file);
  const real = fs.realpathSync.native;
  const busy = t.mock.method(fs.realpathSync, 'native', (at, ...rest) => {
    if (at === folder) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real(at, ...rest);
  });
  pollAt(helper, T0 + 2 * SEC);
  assert.equal(tracker.files.has(helper.file), false);
  busy.mock.restore();
  tracker.scan(false);
  const events = appendAndPoll(helper, [edit(dir, T0 + 3 * SEC, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 3 * SEC);
  assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'b.js')]);
  assert.deepEqual(buildsOf(tracker), [2, 2], 'the earlier edit counted once');
});

test('helper: one poll that cannot lstat its transcript keeps its tail, so no edit counts twice', (t) => {
  const helper = withHelper(t);
  const { dir, tracker } = helper;
  appendAndPoll(helper, [edit(dir, T0 + SEC, 'toolu_h1', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  // One poll cannot look at the file (a sharing violation, say).
  const real = fs.lstatSync;
  const busy = t.mock.method(fs, 'lstatSync', (at, ...rest) => {
    if (at === helper.file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real(at, ...rest);
  });
  pollAt(helper, T0 + 2 * SEC);
  assert.equal(tracker.files.has(helper.file), false);
  busy.mock.restore();
  tracker.scan(false);
  const events = appendAndPoll(helper, [edit(dir, T0 + 3 * SEC, 'toolu_h2', path.join(dir, 'src', 'b.js'))], T0 + 3 * SEC);
  assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'b.js')]);
  assert.deepEqual(buildsOf(tracker), [2, 2], 'the earlier edit counted once');
});

test('helper: one whose transcript is gone is forgotten, and one made again there is read from its start', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  const before = tracker.model.claudeTails.size;
  const fileOf = (i) => world.helperFile(`a${String(i).padStart(16, '0')}`);
  for (let i = 1; i <= 5; i++) {
    appendJsonl(fileOf(i), [claude.helper(claude.prompt(dir, T0 + i * SEC))], T0 + i * SEC);
    world.clock.set(T0 + i * SEC);
    tracker.scan(false);
    tracker.pollFiles();
    assert.equal(tracker.files.has(fileOf(i)), true);
    fs.rmSync(fileOf(i));
    tracker.pollFiles();
  }
  assert.equal(tracker.model.claudeTails.size, before, 'made and removed, they leave no tail behind');
  appendJsonl(fileOf(1), [edit(dir, T0 + 6 * SEC, 'toolu_again', path.join(dir, 'src', 'a.js'))], T0 + 6 * SEC);
  world.clock.set(T0 + 6 * SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual(buildsOf(tracker), [1, 1]);
});

// A session and its helper on disk at startup, the session written `ago` before it and the helper a
// minute later; `method` fails (a sharing violation, say) on the helper's folder or transcript
// (`failing`) in the startup scan alone.
function startupFails(t, ago, [owner, name], failing) {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 - ago)], T0 - ago);
  const file = world.helperFile();
  appendJsonl(file, [edit(dir, T0 - ago + MIN, 'toolu_old', path.join(dir, 'src', 'old.js'))], T0 - ago + MIN);
  const session = { world, file, dir, ...world.live() };
  const failed = failing === 'folder' ? path.dirname(file) : file;
  const real = owner[name];
  const busy = t.mock.method(owner, name, (at, ...rest) => {
    if (at === failed) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real.call(owner, at, ...rest);
  });
  session.tracker.scan(true);
  busy.mock.restore();
  return session;
}

test('helper: where the startup scan could not look, the first scan that can notes where each one ends', async (t) => {
  const cases = {
    'folder not resolved': [[fs.realpathSync, 'native'], 'folder'],
    'folder not listed': [[fs, 'readdirSync'], 'folder'],
    'transcript not lstat\'ed': [[fs, 'lstatSync'], 'file'],
  };
  for (const [name, [method, failing]] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const session = startupFails(t, 2 * MIN, method, failing);
      const { dir, tracker, world } = session;
      world.clock.set(T0 + SEC);
      tracker.scan(false);
      const events = appendAndPoll(session, [edit(dir, T0 + 2 * SEC, 'toolu_new', path.join(dir, 'src', 'a.js'))], T0 + 2 * SEC);
      assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'a.js')]);
      assert.deepEqual(buildsOf(tracker), [1, 1], 'its edit from before startup is not counted');
      assert.equal(tracker.model.claudeHelpersUnnoted.size, 0);
    });
  }
});

test('helper: beside a quiet session, a folder the startup scan could not look in is looked in until a scan can', (t) => {
  const session = startupFails(t, 60 * MIN, [fs.realpathSync, 'native'], 'folder');
  const { dir, tracker, world } = session;
  const folder = path.dirname(session.file);
  const listed = t.mock.method(fs, 'readdirSync');
  const looksIn = (at) => {
    world.clock.set(at);
    listed.mock.resetCalls();
    tracker.scan(false);
    return listed.mock.calls.some((call) => call.arguments[0] === folder);
  };
  assert.equal(looksIn(T0 + SEC), true);
  assert.equal(looksIn(T0 + 2 * SEC), false, 'and no more once it has');
  // The helper and its session resume: only the edit since then counts.
  appendJsonl(session.file, [edit(dir, T0 + MIN, 'toolu_new', path.join(dir, 'src', 'a.js'))], T0 + MIN);
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 + MIN)], T0 + MIN);
  world.clock.set(T0 + MIN);
  tracker.scan(false);
  tracker.pollFiles();
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 1);
});

test('helper: where the startup scan could not look, one written again before a scan can is read from that scan\'s look on', (t) => {
  const session = startupFails(t, 2 * MIN, [fs.realpathSync, 'native'], 'folder');
  const { dir, tracker, world } = session;
  appendJsonl(session.file, [edit(dir, T0 + SEC, 'toolu_between', path.join(dir, 'src', 'b.js'))], T0 + SEC);
  world.clock.set(T0 + 2 * SEC);
  tracker.scan(false);
  const events = appendAndPoll(session, [edit(dir, T0 + 3 * SEC, 'toolu_last', path.join(dir, 'src', 'c.js'))], T0 + 3 * SEC);
  assert.deepEqual(ofType(events, 'build').map((event) => event.file), [path.join('src', 'c.js')]);
  assert.deepEqual(buildsOf(tracker), [1, 1], 'none of its edits from before that look count');
});

test('helper: a folder that resolves elsewhere at startup is not looked in again beside a quiet session', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(world.claudeFile(), [claude.prompt(dir, T0 - 60 * MIN)], T0 - 60 * MIN);
  const subagents = path.dirname(world.helperFile());
  const elsewhere = path.join(world.root, 'elsewhere');
  appendJsonl(path.join(elsewhere, path.basename(world.helperFile())), [claude.helper(claude.prompt(dir, T0 - 60 * MIN))], T0 - 60 * MIN);
  fs.mkdirSync(path.dirname(subagents), { recursive: true });
  fs.symlinkSync(elsewhere, subagents, 'junction');
  const { tracker } = world.live();
  tracker.scan(true);
  assert.equal(tracker.model.claudeHelpersUnnoted.size, 0);
  const spies = [t.mock.method(fs, 'readdirSync'), t.mock.method(fs.realpathSync, 'native')];
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  const asked = spies.flatMap((spy) => spy.mock.calls.map((call) => String(call.arguments[0])));
  assert.equal(asked.includes(subagents), false);
});

test('helper: a session the startup scan could not look beside is dropped from the list once its transcript is gone', (t) => {
  const session = startupFails(t, 60 * MIN, [fs.realpathSync, 'native'], 'folder');
  const { tracker, world } = session;
  assert.equal(tracker.model.claudeHelpersUnnoted.size, 1);
  fs.rmSync(world.claudeFile());
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  assert.equal(tracker.model.claudeHelpersUnnoted.size, 0);
});

test('helper: the projects folder not resolved, no helper folder is asked after', (t) => {
  const session = startClaude(t);
  const { tracker, world } = session;
  appendJsonl(world.helperFile(), [claude.helper(claude.prompt(session.dir, T0 + SEC))], T0 + SEC);
  const real = fs.realpathSync.native;
  const busy = t.mock.method(fs.realpathSync, 'native', (at, ...rest) => {
    if (at === world.claudeRoot) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real(at, ...rest);
  });
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  assert.deepEqual(busy.mock.calls.map((call) => call.arguments[0]), [world.claudeRoot]);
  assert.equal(tracker.files.has(world.helperFile()), false);
});

test('helper: a session folder deleted while its helper is polled takes the helper\'s tail with it', (t) => {
  const helper = withHelper(t);
  const { tracker } = helper;
  assert.equal(tracker.model.claudeTails.has(helper.file), true);
  fs.rmSync(path.dirname(path.dirname(helper.file)), { recursive: true });
  pollAt(helper, T0 + SEC);
  assert.equal(tracker.model.claudeTails.has(helper.file), false);
});

test('helper: one whose transcript a poll finds replaced by a folder is forgotten', (t) => {
  const helper = withHelper(t);
  const { tracker } = helper;
  fs.rmSync(helper.file);
  fs.mkdirSync(helper.file);
  pollAt(helper, T0 + SEC);
  assert.equal(tracker.model.claudeTails.has(helper.file), false);
});

test('helper: one kept while its session folder resolves elsewhere is forgotten once its session\'s transcript is gone', (t) => {
  const helper = withHelper(t);
  const { tracker, world } = helper;
  const sessionDir = path.dirname(path.dirname(helper.file));
  fs.rmSync(sessionDir, { recursive: true });
  fs.mkdirSync(path.join(world.root, 'elsewhere', 'subagents'), { recursive: true });
  fs.symlinkSync(path.join(world.root, 'elsewhere'), sessionDir, 'junction');
  pollAt(helper, T0 + SEC);
  assert.equal(tracker.model.claudeTails.has(helper.file), true, 'kept while the folder is elsewhere');
  fs.rmSync(sessionDir);
  fs.rmSync(world.claudeFile());
  tracker.pollFiles();
  tracker.scan(false);
  assert.equal(tracker.model.claudeTails.has(helper.file), false);
});

test('helper: one being read is read no more once a scan finds its session\'s transcript gone', (t) => {
  const helper = withHelper(t);
  const { dir, tracker, world } = helper;
  fs.rmSync(world.claudeFile());
  tracker.scan(false);
  assert.equal(tracker.files.has(helper.file), false);
  assert.equal(tracker.model.claudeTails.has(helper.file), false);
  appendJsonl(helper.file, [edit(dir, T0 + SEC, 'toolu_gone', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  pollAt(helper, T0 + SEC);
  assert.equal(tracker.snapshot().projects[0].totalBuilds, 0);
});

test('helper: only a transcript named as Claude Code names a helper\'s is read', (t) => {
  const session = startClaude(t);
  const { dir, tracker, world } = session;
  const folder = path.dirname(world.helperFile());
  const names = ['agent-acompact-1.jsonl', 'notes.jsonl', 'agent-.jsonl', 'agent-A1B2.jsonl', path.basename(world.helperFile())];
  names.forEach((name, index) => {
    appendJsonl(path.join(folder, name), [edit(dir, T0 + SEC, `toolu_${index}`, path.join(dir, 'src', `${index}.js`))], T0 + SEC);
  });
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual([...tracker.files.keys()], [session.file, world.helperFile()]);
  assert.deepEqual(buildsOf(tracker), [1, 1]);
});

test('helper: a session file named `...jsonl` takes no folder beside its slug for its helpers', (t) => {
  const world = createWorld(t);
  const dir = world.projectDir;
  appendJsonl(path.join(world.claudeRoot, SLUG, '...jsonl'), [claude.prompt(dir, T0)], T0);
  const { tracker } = world.live();
  tracker.scan(true);
  // `<projects>/subagents` is another slug's folder, here holding a transcript named as a helper's
  // that edits this project.
  const planted = path.join(world.claudeRoot, 'subagents', 'agent-a0000000000000003.jsonl');
  appendJsonl(planted, [edit(path.join(world.root, 'workspace', 'other'), T0 + SEC, 'toolu_p', path.join(dir, 'src', 'a.js'))], T0 + SEC);
  world.clock.set(T0 + SEC);
  tracker.scan(false);
  tracker.pollFiles();
  assert.deepEqual([...tracker.model.claudeTails.values()].filter((tail) => tail.helperOf), []);
  assert.equal(tracker.snapshot().projects.find((project) => project.id === SLUG).totalBuilds, 0);
});

test('helper: a `subagents` junction spelled by volume id, which lstat takes for a folder, is not read', {
  skip: process.platform !== 'win32' && 'a Windows junction',
}, (t) => {
  const session = startClaude(t);
  const subagents = path.dirname(session.world.helperFile());
  fs.mkdirSync(path.dirname(subagents), { recursive: true });
  const elsewhere = path.join(session.world.root, 'elsewhere');
  appendJsonl(path.join(elsewhere, path.basename(session.world.helperFile())),
    [edit(session.dir, T0 + SEC, 'toolu_v', path.join(session.dir, 'src', 'a.js'))], T0 + SEC);
  try {
    const volume = execFileSync('mountvol', [`${elsewhere.slice(0, 2)}\\`, '/L'], { encoding: 'utf8' }).trim();
    execFileSync('cmd', ['/c', 'mklink', '/J', subagents, volume + elsewhere.slice(3)], { stdio: 'ignore' });
  } catch {
    return t.skip('no volume-id junction here');
  }
  assert.equal(fs.lstatSync(subagents).isSymbolicLink(), false, 'lstat takes it for a folder');
  session.world.clock.set(T0 + SEC);
  session.tracker.scan(false);
  session.tracker.pollFiles();
  assert.deepEqual([session.tracker.files.has(session.world.helperFile()), buildsOf(session.tracker)[0]], [false, 0]);
});
