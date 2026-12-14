'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  createTerminalLauncher,
  buildTerminalSpec,
  buildMacTerminalSpec,
  resolveMacOpen,
} = require('../src/main/terminal/launcher');
const { virtualDisk } = require('./support/fake-links');

const MAC_CWD = "/Users/coder/Projects/Orbit & (Mission) O'Brien";

// The launcher's own probes, and a disk where every path but a link in `links` is a folder.
function fakeFs(present, links = {}) {
  return {
    ...virtualDisk(links).fsImpl,
    constants: { F_OK: 0 },
    accessSync(candidate) {
      if (!present.includes(candidate)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
    },
  };
}

test('the Windows Terminal spec refuses a cwd holding a semicolon, where wt.exe would start another command', async () => {
  const LOCAL = 'C:\\Users\\coder\\AppData\\Local';
  const terminalPath = `${LOCAL}\\Microsoft\\WindowsApps\\wt.exe`;
  assert.deepEqual(buildTerminalSpec({ terminalPath, cwd: 'C:\\Work\\x' }).args, ['-d', 'C:\\Work\\x']);
  for (const cwd of ['C:\\Work\\x;calc', 'C:\\Work\\a;b\\c', 'C:\\Work\\x;']) {
    assert.throws(() => buildTerminalSpec({ terminalPath, cwd }), (error) => error.code === 'INVALID', cwd);
  }
  let spawned = 0;
  const launcher = createTerminalLauncher({
    platform: 'win32', env: { LOCALAPPDATA: LOCAL }, fsImpl: fakeFs([terminalPath]), spawnImpl() { spawned += 1; return { unref() {} }; },
  });
  assert.deepEqual([await launcher.open({ cwd: 'C:\\Work\\x;calc' }), spawned], [{ ok: false, code: 'INVALID' }, 0]);
});

test('a LOCALAPPDATA that is no local drive path leaves the terminal unavailable, with nothing probed or started', async () => {
  for (const local of ['\\\\h\\s\\AppData\\Local', '\\??\\UNC\\h\\s', '/??/UNC/h/s', 'AppData\\Local', '', 'C:\\Users\\coder\\NUL']) {
    const probed = [];
    let spawned = 0;
    const launcher = createTerminalLauncher({
      platform: 'win32', env: { LOCALAPPDATA: local }, fsImpl: { ...fakeFs([]), accessSync(p) { probed.push(p); } },
      spawnImpl() { spawned += 1; return { unref() {} }; },
    });
    assert.deepEqual([await launcher.open({ cwd: 'C:\\Work\\x' }), probed, spawned], [{ ok: false, code: 'UNAVAILABLE' }, [], 0], local);
  }
});

test('macOS spec opens Terminal through the fixed system launcher with one opaque cwd', () => {
  const spec = buildMacTerminalSpec({ cwd: MAC_CWD });
  assert.deepEqual(spec, {
    command: '/usr/bin/open',
    args: ['-a', 'Terminal', MAC_CWD],
    options: { cwd: MAC_CWD, shell: false, detached: true, stdio: 'ignore', windowsHide: false },
  });
  for (const cwd of ['relative', '', '/Users/coder/../root', 'C:\\Windows', null]) {
    assert.throws(() => buildMacTerminalSpec({ cwd }), (error) => error.code === 'INVALID');
  }
});

test('macOS launcher spawns exactly once, unrefs, and reports a bounded result', async () => {
  const calls = [];
  const child = new EventEmitter();
  let unrefCount = 0;
  child.unref = () => { unrefCount += 1; };
  const launcher = createTerminalLauncher({
    platform: 'darwin',
    env: {},
    fsImpl: fakeFs(['/usr/bin/open']),
    spawnImpl(command, args, options) {
      calls.push({ command, args, options });
      return child;
    },
  });
  const result = await launcher.open({ cwd: MAC_CWD });
  assert.deepEqual(result, { ok: true, terminal: 'macos-terminal' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/usr/bin/open');
  assert.deepEqual(calls[0].args, ['-a', 'Terminal', MAC_CWD]);
  assert.equal(unrefCount, 1);
  assert.equal(child.listenerCount('exit'), 0);
});

test('macOS launcher fails closed without the system launcher or with a bad cwd', async () => {
  let spawned = 0;
  const launcher = createTerminalLauncher({
    platform: 'darwin', env: {}, fsImpl: fakeFs([]), spawnImpl() { spawned += 1; return null; },
  });
  assert.deepEqual(await launcher.open({ cwd: MAC_CWD }), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await launcher.open({ cwd: 'C:\\Work' }), { ok: false, code: 'INVALID' });
  assert.equal(spawned, 0);
  assert.throws(() => resolveMacOpen({ fsImpl: fakeFs([]) }), (error) => error.code === 'UNAVAILABLE');
});

test('Linux stays unavailable and never probes the filesystem', async () => {
  let probes = 0;
  const launcher = createTerminalLauncher({
    platform: 'linux',
    env: {},
    fsImpl: { constants: { F_OK: 0 }, accessSync() { probes += 1; } },
    spawnImpl() { throw new Error('must not spawn'); },
  });
  assert.deepEqual(await launcher.open({ cwd: MAC_CWD }), { ok: false, code: 'UNAVAILABLE' });
  assert.deepEqual(await launcher.open({ cwd: 'C:\\Work' }), { ok: false, code: 'UNAVAILABLE' });
  assert.equal(probes, 0);
});

test('the folder is walked again just before the terminal starts, so one swapped for any link is refused', async () => {
  const LOCAL = 'C:\\Users\\coder\\AppData\\Local';
  const open = async (platform, cwd, swapTo) => {
    const links = {};
    const fsImpl = fakeFs(platform === 'darwin' ? ['/usr/bin/open'] : [`${LOCAL}\\Microsoft\\WindowsApps\\wt.exe`], links);
    const access = fsImpl.accessSync;
    // The swap lands after the request's own check, while the launcher looks for the terminal.
    fsImpl.accessSync = (p) => { if (swapTo) links[cwd] = swapTo; return access(p); };
    let spawned = 0;
    const launcher = createTerminalLauncher({
      platform, env: { LOCALAPPDATA: LOCAL }, fsImpl, spawnImpl() { spawned += 1; return { unref() {} }; },
    });
    return [(await launcher.open({ cwd })).ok, spawned];
  };
  assert.deepEqual(await open('win32', 'C:\\Work\\project', null), [true, 1]);
  assert.deepEqual(await open('win32', 'C:\\Work\\project', '\\\\host\\share'), [false, 0]);
  // A mapped network drive, and an SMB mount on macOS, are spelled local: only the link refuses them.
  assert.deepEqual(await open('win32', 'C:\\Work\\project', 'Z:\\x'), [false, 0]);
  assert.deepEqual(await open('darwin', MAC_CWD, null), [true, 1]);
  assert.deepEqual(await open('darwin', MAC_CWD, '/net/host/share'), [false, 0]);
  assert.deepEqual(await open('darwin', MAC_CWD, '/Volumes/share'), [false, 0]);
});
