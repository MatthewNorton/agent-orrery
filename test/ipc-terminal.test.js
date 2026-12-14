'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTerminalIpc } = require('../src/main/ipc/terminal');
const {
  deferred, fakeCtx, fakeTracker, liveProject, setPlatform, tempDir, trustedEvent, untrustedEvent,
} = require('./support/main-wiring');
const { WINDOWS_ONLY, windowsRenamed } = require('./support/windows-names');
const { SHARE, fakeLinks, under, watchPaths } = require('./support/fake-links');

// `next` is called per launch when set, so a test can hand back a pending or failing outcome.
function fakeLauncher() {
  const launcher = { requests: [], next: null };
  launcher.open = async (request) => {
    launcher.requests.push(request);
    return launcher.next ? launcher.next() : { ok: true };
  };
  return launcher;
}

// controlTest lifts the platform gate so the launch path runs on Linux CI too.
function terminalCtx(t, { flags = { controlTest: true }, launcher = fakeLauncher() } = {}) {
  const dir = tempDir(t, 'au-ipc-terminal-');
  const ctx = fakeCtx({
    flags,
    tracker: fakeTracker({ projects: [liveProject('alpha', dir)] }),
    terminalLauncher: launcher,
  });
  ctx.activeSource = ctx.tracker;
  const terminal = createTerminalIpc(ctx);
  return { ctx, terminal, launcher, dir, event: trustedEvent(ctx.win) };
}

test('liveProjectCwd resolves a live project to its canonical directory', (t) => {
  const { ctx, terminal, dir } = terminalCtx(t);
  assert.equal(terminal.liveProjectCwd('alpha'), dir);

  const real = path.join(dir, 'real');
  const link = path.join(dir, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, 'junction');
  ctx.tracker.projects.set('linked', liveProject('linked', link));
  assert.equal(terminal.liveProjectCwd('linked'), real, 'links resolve to their target');
});

test('liveProjectCwd never hands out a folder whose name Windows reads as another', WINDOWS_ONLY, (t) => {
  const { ctx, terminal } = terminalCtx(t);
  const { dotted, spaced, plain } = windowsRenamed(t);
  for (const p of [dotted, spaced]) {
    ctx.tracker.projects.set('renamed', liveProject('renamed', p));
    assert.equal(terminal.liveProjectCwd('renamed'), null, p);
  }
  ctx.tracker.projects.set('plain', liveProject('plain', plain));
  assert.equal(terminal.liveProjectCwd('plain'), plain);
});

test('liveProjectCwd never hands out, nor realpaths, a folder whose path holds a link to a share', (t) => {
  const { ctx, terminal, dir } = terminalCtx(t);
  const shared = path.join(dir, 'share-link');
  fakeLinks(t, { [shared]: SHARE });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  for (const p of [shared, path.join(shared, 'proj')]) {
    ctx.tracker.projects.set('linked', liveProject('linked', p));
    assert.equal(terminal.liveProjectCwd('linked'), null, p);
  }
  assert.deepEqual(under(asked, shared), []);
  assert.equal(terminal.liveProjectCwd('alpha'), dir, 'a local folder still resolves');
});

test('liveProjectCwd never realpaths a root whose walk ends at no folder, though the kernel would reach one', (t) => {
  const { terminal, dir } = terminalCtx(t);
  fakeLinks(t, { [dir]: `${dir}-gone` });
  const asked = watchPaths(t, fs.realpathSync, 'native');
  assert.equal(terminal.liveProjectCwd('alpha'), null);
  assert.deepEqual(under(asked, dir), []);
});

test('liveProjectCwd refuses a folder whose realpath is a network path, or has a link along it by the time it is walked', (t) => {
  const { terminal, dir } = terminalCtx(t);
  const realpath = fs.realpathSync.native;
  let answer = `${SHARE}${path.sep}alpha`;
  t.mock.method(fs.realpathSync, 'native', (p, ...rest) => (String(p) === dir ? answer : realpath(p, ...rest)));
  // The real path's spelling is a share: the spelling rule alone refuses it.
  assert.equal(terminal.liveProjectCwd('alpha'), null);
  // A real path has no link, so a link along it now, even to a local folder, is refused.
  answer = path.join(dir, 'real');
  fs.mkdirSync(answer);
  fakeLinks(t, { [answer]: dir });
  assert.equal(terminal.liveProjectCwd('alpha'), null);
});

test('liveProjectCwd refuses anything that is not a present local directory', (t) => {
  const { ctx, terminal, dir } = terminalCtx(t);
  const file = path.join(dir, 'file.txt');
  fs.writeFileSync(file, 'x');
  const projects = ctx.tracker.projects;
  projects.set('missing', liveProject('missing', dir, { exists: false }));
  projects.set('unknown-state', liveProject('unknown-state', dir, { exists: undefined }));
  projects.set('relative', liveProject('relative', path.join('relative', 'dir')));
  projects.set('unc', liveProject('unc', '\\\\server\\share\\project'));
  projects.set('device', liveProject('device', '\\\\?\\C:\\project'));
  projects.set('file', liveProject('file', file));
  projects.set('gone', liveProject('gone', path.join(dir, 'gone')));
  projects.set('no-path', liveProject('no-path', null));

  for (const id of ['nope', 'missing', 'unknown-state', 'relative', 'unc', 'device', 'file', 'gone', 'no-path']) {
    assert.equal(terminal.liveProjectCwd(id), null, id);
  }
  ctx.tracker = null;
  assert.equal(terminal.liveProjectCwd('alpha'), null, 'no tracker');
  ctx.tracker = { projects: {} };
  assert.equal(terminal.liveProjectCwd('alpha'), null, 'projects is not a Map');
});

test('opens the terminal once at the canonical cwd', async (t) => {
  const { terminal, launcher, dir, event } = terminalCtx(t);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  assert.deepEqual(launcher.requests, [{ cwd: dir }]);
});

test('rejects untrusted frames and invalid ids before anything else', async (t) => {
  const { ctx, terminal, launcher, event } = terminalCtx(t);
  ctx.activeSource = ctx.replaySource;
  assert.deepEqual(await terminal.handleOpenTerminal(untrustedEvent(ctx.win), 'alpha'), { ok: false, code: 'INVALID' });
  for (const id of ['', ' ', 'a\nb', 'x'.repeat(257), 7, null]) {
    assert.deepEqual(await terminal.handleOpenTerminal(event, id), { ok: false, code: 'INVALID' }, String(id));
  }
  assert.equal(launcher.requests.length, 0);
});

test('is LIVE-only: refused in replay and while a seek is crossing the boundary', async (t) => {
  const { ctx, terminal, launcher, event } = terminalCtx(t);
  ctx.activeSource = ctx.replaySource;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'REPLAY' });
  ctx.activeSource = ctx.tracker;
  ctx.replay.replayBoundaryOperations = 1;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'REPLAY' });
  assert.equal(launcher.requests.length, 0);
});

test('hosts without a terminal adapter report UNAVAILABLE unless the control harness runs', async (t) => {
  setPlatform(t, 'linux');
  const plain = terminalCtx(t, { flags: {} });
  assert.deepEqual(await plain.terminal.handleOpenTerminal(plain.event, 'alpha'), { ok: false, code: 'UNAVAILABLE' });
  assert.equal(plain.launcher.requests.length, 0);

  const harness = terminalCtx(t, { flags: { controlTest: true } });
  assert.deepEqual(await harness.terminal.handleOpenTerminal(harness.event, 'unknown'), { ok: false, code: 'NOT_FOUND' });
});

test('reports NOT_FOUND for a project without a live cwd and UNAVAILABLE without a launcher', async (t) => {
  const { ctx, terminal, launcher, event } = terminalCtx(t);
  ctx.tracker.projects.get('alpha').exists = false;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'NOT_FOUND' });
  ctx.tracker.projects.get('alpha').exists = true;
  ctx.terminalLauncher = null;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'UNAVAILABLE' });
  ctx.terminalLauncher = {};
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'UNAVAILABLE' });
  assert.equal(launcher.requests.length, 0);
});

test('single-flight: a second request while one is launching is BUSY', async (t) => {
  const { terminal, launcher, event } = terminalCtx(t);
  const pending = deferred();
  launcher.next = () => pending.promise;
  const first = terminal.handleOpenTerminal(event, 'alpha');
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'BUSY' });
  pending.resolve({ ok: false, code: 'FAILED' });
  assert.deepEqual(await first, { ok: false, code: 'FAILED' });

  launcher.next = null;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true }, 'a failure leaves no cooldown');
  assert.equal(launcher.requests.length, 2);
});

test('a successful launch starts a 750 ms cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { terminal, launcher, event } = terminalCtx(t);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  t.mock.timers.tick(749);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'BUSY' });
  t.mock.timers.tick(1);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  assert.equal(launcher.requests.length, 2);
});

test('launcher failures map onto the terminal failure codes and release the flight', async (t) => {
  const { terminal, launcher, event } = terminalCtx(t);
  const cases = [
    [{ ok: false, code: 'UNAVAILABLE' }, 'UNAVAILABLE'],
    [{ ok: false, code: 'NOT_A_CODE' }, 'FAILED'],
    [{ ok: false }, 'FAILED'],
    [{ ok: 'yes' }, 'FAILED'],
    [null, 'FAILED'],
  ];
  for (const [outcome, code] of cases) {
    launcher.next = () => outcome;
    assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code });
  }
  for (const next of [() => Promise.reject(new Error('spawn failed')), () => { throw new Error('sync'); }]) {
    launcher.next = next;
    assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'FAILED' });
  }
  assert.equal(launcher.requests.length, cases.length + 2, 'no case left the launch in flight');
});

test('reset clears an in-flight launch and the cooldown', async (t) => {
  const { terminal, launcher, event } = terminalCtx(t);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  terminal.reset();
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true }, 'cooldown cleared');

  launcher.next = () => new Promise(() => {});
  terminal.handleOpenTerminal(event, 'alpha');
  terminal.reset();
  launcher.next = null;
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true }, 'flight cleared');
});

function addSession(ctx, dir, session, provider = 'claude', extra = {}) {
  const id = provider === 'claude' ? `ship:alpha:${session}` : `ship:${provider}:${session}`;
  const ship = { id, name: session, project: 'alpha', provider, kind: 'main', ...extra };
  ctx.tracker.ships.set(id, ship);
  ctx.tracker.files ||= new Map();
  ctx.tracker.files.set(path.join(dir, `${session}.jsonl`), { project: 'alpha', session, provider });
  ctx.tracker.model = { claudeProjectsDir: path.join(dir, '.claude', 'projects') };
  return ship;
}

test('focuses the sole live session instead of opening a fresh terminal', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  const ship = addSession(ctx, dir, 'first');
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request); return { ok: true }; } };
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  assert.equal(launcher.requests.length, 0);
  assert.deepEqual(focused, [{ cwd: dir, projectPath: dir, provider: 'claude', sessionId: ship.name,
    transcriptPath: path.join(dir, 'first.jsonl'), registryDirectory: path.join(dir, '.claude', 'sessions') }]);
});

test('a session in a project reached through a junction is looked up by the real folder and the project\'s own spelling', async (t) => {
  const { ctx, terminal, dir, event } = terminalCtx(t);
  const [real, link] = [path.join(dir, 'real'), path.join(dir, 'link')];
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, 'junction');
  ctx.tracker.projects.set('alpha', liveProject('alpha', link));
  addSession(ctx, dir, 'first');
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request); return { ok: true }; } };
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: true });
  assert.deepEqual([focused[0].cwd, focused[0].projectPath], [fs.realpathSync.native(real), link]);
});

test('two agents in the same project require a selection and the exact ship selects its own session', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  addSession(ctx, dir, 'first');
  const second = addSession(ctx, dir, 'second', 'codex');
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request); return { ok: true }; } };
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'AMBIGUOUS' });
  assert.equal(focused.length, 0);
  assert.deepEqual(await terminal.handleOpenTerminal(event, second.id), { ok: true });
  assert.equal(focused[0].sessionId, 'second');
  assert.equal(focused[0].provider, 'codex');
  assert.equal(focused[0].registryDirectory, null);
  assert.equal(launcher.requests.length, 0);
});

test('a Codex thread with several rollouts in flight is looked up by its newest local one, whichever was tailed first', async (t) => {
  const { ctx, terminal, dir, event } = terminalCtx(t);
  const thread = '019f0000-0000-7000-8000-000000000201';
  const ship = addSession(ctx, dir, thread, 'codex');
  const first = path.join(dir, '21', `rollout-2026-07-21T12-00-00-${thread}.jsonl`);
  const later = path.join(dir, '22', `rollout-2026-07-22T09-30-00-${thread}_019f0000-0000-7000-8000-000000000299.jsonl`);
  // Its name sorts after both on Windows and on POSIX, and it is a local path on neither.
  const refused = `/srv/zz\\rollout-2026-07-23T00-00-00-${thread}_019f0000-0000-7000-8000-000000000300.jsonl`;
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request.transcriptPath); return { ok: true }; } };
  for (const tailed of [[first, later], [later, first], [refused, first, later]]) {
    ctx.tracker.files.clear();
    for (const file of tailed) ctx.tracker.files.set(file, { project: 'alpha', session: thread, provider: 'codex' });
    terminal.reset();
    assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: true });
  }
  assert.deepEqual(focused, [later, later, later]);
});

test('a Codex thread\'s newest rollout is the one whose own UUIDv7 id is newest, not the one whose local-time name sorts last', async (t) => {
  const { ctx, terminal, dir, event } = terminalCtx(t);
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request.transcriptPath); return { ok: true }; } };
  const lookUp = async (shipId, session, tailed) => {
    ctx.tracker.files.clear();
    for (const file of tailed) ctx.tracker.files.set(file, { project: 'alpha', session, provider: 'codex' });
    terminal.reset();
    focused.length = 0;
    const result = await terminal.handleOpenTerminal(event, shipId);
    return result.ok ? focused[0] : result.code;
  };
  // Each rollout of `wins` is chosen over each of `loses`, whichever was tailed first.
  const ranks = async (shipId, session, wins, loses) => {
    for (const winner of wins) {
      for (const loser of loses) {
        for (const tailed of [[winner, loser], [loser, winner]]) {
          assert.equal(await lookUp(shipId, session, tailed), winner, tailed.map((f) => path.basename(f)).join(', '));
        }
      }
    }
  };
  const v7Thread = '019f0000-0000-7000-8000-000000000201';
  const v4Thread = '9d5c1a2e-4b6f-4c3d-9e8f-0a1b2c3d4e5f';
  // Made an hour after the thread's first rollout, after the wall clock went back an hour.
  const hourLater = '019f0036-ee80-7000-8000-000000000299';
  // An id dated in the year 10889, which no rollout made so far has.
  const farFuture = 'ffffffff-ffff-7fff-bfff-ffffffffffff';
  for (const thread of [v7Thread, v4Thread]) {
    const ship = addSession(ctx, dir, thread, 'codex');
    const first = path.join(dir, `rollout-2026-11-01T01-50-00-${thread}.jsonl`);
    const later = path.join(dir, `rollout-2026-11-01T01-20-00-${thread}_${hourLater}.jsonl`);
    const planted = path.join(dir, `rollout-9999-12-31T23-59-59-${thread}_${farFuture}.jsonl`);
    await ranks(ship.id, thread, [later], [first, planted]);
    await ranks(ship.id, thread, [first], [planted]);
    for (const tailed of [[planted, first, later], [first, later, planted], [later, planted, first]]) {
      assert.equal(await lookUp(ship.id, thread, tailed), later, `${thread}: ${tailed.map((f) => path.basename(f)).join(', ')}`);
    }
    for (const only of [first, later, planted]) assert.equal(await lookUp(ship.id, thread, [only]), only);
    assert.equal(await lookUp(ship.id, thread, []), 'TERMINAL_NOT_FOUND');
  }

  // Ids that are not UUIDv7s rank by name, as the name starts with the time the rollout was made.
  const v4Ship = addSession(ctx, dir, v4Thread, 'codex');
  const v4First = path.join(dir, `rollout-2026-11-01T01-50-00-${v4Thread}.jsonl`);
  const v4Later = path.join(dir, `rollout-2026-11-01T02-10-00-${v4Thread}_c3d4e5f6-0718-4a2b-9c3d-4e5f60718293.jsonl`);
  await ranks(v4Ship.id, v4Thread, [v4Later], [v4First]);
  // So do ids dated more than 24 h past the clock, among themselves (terminal-target.test.js).
  const futureThread = 'fff00000-0000-7000-8000-000000000001';
  const futureShip = addSession(ctx, dir, futureThread, 'codex');
  const futureFirst = path.join(dir, `rollout-2026-11-01T01-50-00-${futureThread}.jsonl`);
  const futureLater = path.join(dir, `rollout-2026-11-01T02-10-00-${futureThread}_fff00000-0000-7000-8000-000000000002.jsonl`);
  await ranks(futureShip.id, futureThread, [futureLater], [futureFirst]);
  // One rollout under two folders: the full path decides.
  const leaf = `rollout-2026-11-01T01-50-00-${v4Thread}.jsonl`;
  await ranks(v4Ship.id, v4Thread, [path.join(dir, 'b', leaf)], [path.join(dir, 'a', leaf)]);
});

test('a drone targets its parent session, and missing parents or sessions never open a shell', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  const parent = addSession(ctx, dir, 'parent');
  const drone = { id: 'drone:tool-use', name: 'drone', project: 'alpha', provider: 'claude',
    kind: 'drone', parentName: parent.name };
  ctx.tracker.ships.set(drone.id, drone);
  const focused = [];
  ctx.terminalFocus = { focus: async (request) => { focused.push(request); return { ok: false, code: 'TERMINAL_NOT_FOUND' }; } };
  assert.deepEqual(await terminal.handleOpenTerminal(event, drone.id), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.equal(focused[0].sessionId, 'parent');
  ctx.tracker.ships.delete(parent.id);
  assert.deepEqual(await terminal.handleOpenTerminal(event, drone.id), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.equal(focused.length, 1);
  assert.equal(launcher.requests.length, 0);
});

test('a found terminal the system keeps in the background reports TERMINAL_BLOCKED, not a fresh shell', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  const ship = addSession(ctx, dir, 'first');
  ctx.terminalFocus = { focus: async () => ({ ok: false, code: 'TERMINAL_BLOCKED' }) };
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'TERMINAL_BLOCKED' });
  assert.equal(launcher.requests.length, 0);
});

test('stale, replay, spoofed, and unsupported session targets cannot invoke a terminal', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  const ship = addSession(ctx, dir, 'first');
  ctx.terminalFocus = { focus() { assert.fail('must not focus'); } };
  assert.deepEqual(await terminal.handleOpenTerminal(untrustedEvent(ctx.win), ship.id), { ok: false, code: 'INVALID' });
  assert.deepEqual(await terminal.handleOpenTerminal(event, { pid: 123, cwd: dir }), { ok: false, code: 'INVALID' });
  ctx.activeSource = ctx.replaySource;
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'REPLAY' });
  ctx.activeSource = ctx.tracker;
  ctx.tracker.files.clear();
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  ctx.tracker.files.set('\\\\server\\share\\session.jsonl', { provider: 'claude', project: 'alpha', session: 'first' });
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  ctx.tracker.ships.clear();
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'NOT_FOUND' });
  const signal = addSession(ctx, dir, 'signal', 'signal');
  assert.deepEqual(await terminal.handleOpenTerminal(event, signal.id), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.equal(launcher.requests.length, 0);
});

test('focus requests share the same in-flight and cooldown guard as shell launches', async (t) => {
  const { ctx, terminal, launcher, dir, event } = terminalCtx(t);
  const ship = addSession(ctx, dir, 'first');
  const pending = deferred();
  ctx.terminalFocus = { focus: () => pending.promise };
  const first = terminal.handleOpenTerminal(event, ship.id);
  assert.deepEqual(await terminal.handleOpenTerminal(event, 'alpha'), { ok: false, code: 'BUSY' });
  pending.resolve({ ok: true });
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await terminal.handleOpenTerminal(event, ship.id), { ok: false, code: 'BUSY' });
  assert.equal(launcher.requests.length, 0);
});
