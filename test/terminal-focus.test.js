'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTerminalFocus, registryCandidates } = require('../src/main/terminal/focus');
const { focusMacTerminal } = require('../src/main/terminal/macos');
const { setPlatform, tempDir } = require('./support/main-wiring');

function fixture(t) {
  const cwd = tempDir(t, 'au-terminal-focus-');
  const transcriptPath = path.join(cwd, "session & 'quote'; $(literal).jsonl");
  fs.writeFileSync(transcriptPath, '{}\n');
  const registryDirectory = path.join(cwd, 'sessions');
  fs.mkdirSync(registryDirectory);
  const session = { cwd, transcriptPath, registryDirectory, provider: 'claude', sessionId: 'exact-session' };
  return { session, record(pid, extra = {}) {
    fs.writeFileSync(path.join(registryDirectory, `${pid}.json`), JSON.stringify({
      pid, cwd, sessionId: session.sessionId, startedAt: 1_000, ...extra,
    }));
  } };
}

test('registry selection matches the exact session, project, filename and bounded metadata', (t) => {
  const { session, record } = fixture(t);
  record(41);
  record(42, { sessionId: 'different-session' });
  record(43, { cwd: path.dirname(session.cwd) });
  record(44, { pid: 99 });
  record(45, { startedAt: null });
  record(46, { extra: 'x'.repeat(17_000) });
  fs.writeFileSync(path.join(session.registryDirectory, '47.json'), '{partial');
  assert.deepEqual(registryCandidates(session, fs), [{ pid: 41, startedAt: 1_000 }]);
  assert.deepEqual(registryCandidates({ ...session, provider: 'codex' }, fs), []);
  assert.deepEqual(registryCandidates({ ...session, registryDirectory: '\\\\server\\share' }, fs), []);
});

/** A registry of `{ pid: cwd }` entries for the session `exact-session`, and every path it was asked about. */
function injectedRegistry(entries) {
  const asked = [];
  const file = (p) => Number(path.basename(p, '.json'));
  return { asked, fsImpl: {
    readdirSync(p) { asked.push(p); return Object.keys(entries).map((pid) => `${pid}.json`); },
    statSync(p) { asked.push(p); return { size: 100 }; },
    readFileSync(p) {
      asked.push(p);
      return JSON.stringify({ pid: file(p), cwd: entries[file(p)], sessionId: 'exact-session', startedAt: 1_000 });
    },
  } };
}

test('a registry entry is kept for the real folder or the project\'s own spelling of it, each held to the rule', async (t) => {
  const host = process.platform;
  for (const [platform, real, spelled, other, refused] of [
    ['win32', 'D:\\real\\proj', 'C:\\Users\\alice\\proj', 'C:\\Users\\alice\\other', 'C:\\Users\\alice\\proj.'],
    ['darwin', '/Volumes/data/proj', '/Users/alice/proj', '/Users/alice/other', '/net/host/proj'],
  ]) await t.test(platform, (st) => {
    setPlatform(st, platform);
    const registryDirectory = platform === 'win32' ? 'C:\\Users\\alice\\.claude\\sessions' : '/Users/alice/.claude/sessions';
    const session = { provider: 'claude', sessionId: 'exact-session', cwd: real, projectPath: spelled, registryDirectory,
      transcriptPath: `${registryDirectory}${platform === 'win32' ? '\\' : '/'}s.jsonl` };
    const { asked, fsImpl } = injectedRegistry({ 41: spelled, 42: real, 43: other, 44: refused });
    assert.deepEqual(registryCandidates(session, fsImpl).map((c) => c.pid), [41, 42], platform);
    assert.equal(asked.some((p) => p.startsWith(spelled) || p.startsWith(real)), false, `${platform}: nothing is read for either folder`);
    // A spelling the rule refuses keeps nothing, not even an entry that spells it the same way.
    assert.deepEqual(registryCandidates({ ...session, projectPath: refused }, fsImpl).map((c) => c.pid), [42], platform);
    assert.deepEqual(registryCandidates({ ...session, projectPath: undefined }, fsImpl).map((c) => c.pid), [42], platform);
  });
  assert.equal(process.platform, host, 'each platform is put back');
});

test('Windows uses a fixed hidden helper with session data only on stdin', async (t) => {
  const { session, record } = fixture(t);
  record(41);
  const calls = [];
  const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' },
    run: async (...args) => { calls.push(args); return 'FOCUSED'; } });
  assert.deepEqual(await focus.focus(session), { ok: true });
  assert.equal(calls[0][0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(calls[0][1].slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File']);
  assert.equal(path.basename(calls[0][1][4]), 'windows.ps1');
  assert.equal(calls[0][1].includes(session.transcriptPath), false);
  assert.deepEqual(JSON.parse(calls[0][2]), { transcriptPath: session.transcriptPath,
    provider: 'claude', candidates: [{ pid: 41, startedAt: 1_000 }] });
});

test('a SystemRoot that is no local drive path leaves focus unavailable, and no helper runs', async (t) => {
  const { session, record } = fixture(t);
  record(41);
  const calls = [];
  for (const root of ['/??/UNC/h/s', '\\\\h\\s', 'Windows', '', undefined]) {
    const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: root }, run: async (...args) => { calls.push(args); return 'FOCUSED'; } });
    assert.deepEqual(await focus.focus(session), { ok: false, code: 'UNAVAILABLE' }, String(root));
  }
  assert.deepEqual(calls, []);
});

test('missing, blocked, ambiguous, invalid and timed-out focus results never fall back to a new terminal', async (t) => {
  const { session } = fixture(t);
  for (const [result, code] of [['NOT_FOUND', 'TERMINAL_NOT_FOUND'], ['BLOCKED', 'TERMINAL_BLOCKED'],
    ['AMBIGUOUS', 'AMBIGUOUS'], ['private error C:\\secret', 'TERMINAL_NOT_FOUND']]) {
    const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: async () => result });
    assert.deepEqual(await focus.focus(session), { ok: false, code });
  }
  const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' },
    run: async () => { throw new Error('private timeout'); } });
  assert.deepEqual(await focus.focus(session), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.deepEqual(await focus.focus({ ...session, transcriptPath: '\\\\server\\share\\x' }), { ok: false, code: 'INVALID' });
  assert.deepEqual(await focus.focus({ ...session, sessionId: '../not-a-session' }), { ok: false, code: 'INVALID' });
  fs.unlinkSync(session.transcriptPath);
  assert.deepEqual(await focus.focus(session), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  const linux = createTerminalFocus({ platform: 'linux', run() { assert.fail('must not run'); } });
  assert.deepEqual(await linux.focus(session), { ok: false, code: 'UNAVAILABLE' });
});

test('macOS maps the exact transcript owner to a TTY, then selects that existing tab', async () => {
  const calls = [];
  const session = { provider: 'codex', transcriptPath: "/Users/me/Orbit ' &/session.jsonl" };
  const run = async (command, args) => {
    calls.push([command, args]);
    if (command === '/usr/sbin/lsof') return '42\n42\n77';
    if (args.includes('comm=')) return args[1] === '42' ? '/usr/local/bin/codex' : 'Electron';
    if (args.includes('tty=')) return 'ttys003';
    return 'FOCUSED';
  };
  assert.equal(await focusMacTerminal(session, [], run), 'FOCUSED');
  assert.deepEqual(calls[0], ['/usr/sbin/lsof', ['-t', '--', session.transcriptPath]]);
  assert.equal(calls.at(-1)[0], '/usr/bin/osascript');
  assert.equal(calls.at(-1)[1][1], '/dev/ttys003');
});

test('macOS rejects headless and ambiguous processes and checks registry PID reuse', async () => {
  const session = { provider: 'claude', transcriptPath: '/session.jsonl' };
  for (const tty of ['??', 'not a tty', 'ttys001']) {
    const run = async (command, args) => {
      assert.notEqual(command, '/usr/bin/osascript');
      if (args.includes('lstart=')) return 'Thu Jan 01 00:01:00 1970';
      if (command === '/usr/sbin/lsof') return '42\n43';
      if (args.includes('comm=')) return '/usr/local/bin/claude';
      return tty === 'ttys001' && args[1] === '43' ? 'ttys002' : tty;
    };
    assert.equal(await focusMacTerminal(session, [{ pid: 41, startedAt: 1_000 }], run),
      tty === 'ttys001' ? 'AMBIGUOUS' : 'NOT_FOUND');
  }
});

test('macOS does not mistake a generic Node transcript reader for a Codex agent', async () => {
  const result = await focusMacTerminal({ provider: 'codex', transcriptPath: '/rollout.jsonl' }, [],
    async (command, args) => {
      if (command === '/usr/sbin/lsof') return '42';
      assert.deepEqual(args, ['-p', '42', '-o', 'comm=']);
      return '/usr/local/bin/node';
    });
  assert.equal(result, 'NOT_FOUND');
});

// A disk that records each path it is asked about: a transcript that is no file, an empty folder.
function diskSpy() {
  const asked = [];
  const fsImpl = {
    statSync(p) { asked.push(p); return { isFile: () => false }; },
    readdirSync(p) { asked.push(p); return []; },
  };
  return { asked, fsImpl };
}

test('a session whose folder or transcript Windows reads as another one is refused before any lookup', async (t) => {
  setPlatform(t, 'win32');
  const { asked, fsImpl } = diskSpy();
  const session = {
    provider: 'claude', sessionId: 'exact-session', cwd: 'C:\\work\\proj',
    transcriptPath: 'C:\\work\\proj\\s.jsonl', registryDirectory: 'C:\\work\\sessions',
  };
  const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, fsImpl, run: async () => 'NOT_FOUND' });
  for (const changed of [{ transcriptPath: `${session.transcriptPath}.` }, { cwd: `${session.cwd}\\x.` }, { cwd: `${session.cwd}:s` }]) {
    assert.deepEqual(await focus.focus({ ...session, ...changed }), { ok: false, code: 'INVALID' }, JSON.stringify(changed));
  }
  assert.deepEqual(registryCandidates({ ...session, registryDirectory: `${session.registryDirectory}.` }, fsImpl), []);
  assert.deepEqual(asked, []);
  // The same session spelled plainly gets past the check and is looked up.
  assert.deepEqual(await focus.focus(session), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.deepEqual(registryCandidates(session, fsImpl), []);
  assert.deepEqual(asked, [session.transcriptPath, session.registryDirectory]);
});

// A colon, a trailing dot and a trailing space: ordinary names on macOS and Linux.
const POSIX_SESSION = {
  provider: 'claude', sessionId: 'exact-session', cwd: '/home/alice/notes:2024/app',
  transcriptPath: '/Users/sam/v1./s.jsonl', registryDirectory: '/srv/a /sessions',
};

test('on a Windows host a POSIX-spelled session is refused before any lookup', async (t) => {
  setPlatform(t, 'win32');
  const { asked, fsImpl } = diskSpy();
  const focus = createTerminalFocus({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, fsImpl, run: async () => 'NOT_FOUND' });
  assert.deepEqual(await focus.focus(POSIX_SESSION), { ok: false, code: 'INVALID' });
  assert.deepEqual(registryCandidates(POSIX_SESSION, fsImpl), []);
  assert.deepEqual(asked, []);
});

test('on macOS a session under a colon, a trailing dot or a trailing space is looked up as spelled', async (t) => {
  setPlatform(t, 'darwin');
  const { asked, fsImpl } = diskSpy();
  const focus = createTerminalFocus({ platform: 'darwin', fsImpl, run: async () => 'NOT_FOUND' });
  assert.deepEqual(await focus.focus(POSIX_SESSION), { ok: false, code: 'TERMINAL_NOT_FOUND' });
  assert.deepEqual(registryCandidates(POSIX_SESSION, fsImpl), []);
  assert.deepEqual(asked, [POSIX_SESSION.transcriptPath, POSIX_SESSION.registryDirectory]);
});
