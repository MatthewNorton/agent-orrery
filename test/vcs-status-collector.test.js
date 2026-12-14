'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  createLocalGitStatusCollector,
  parsePorcelainV2,
  githubIdentity,
  selectGithubRemote,
} = require('../src/main/vcs-status/collector');
const { createGitRunner } = require('../src/main/vcs-status/runner');
const { parseConfigList, remotesOf } = require('../src/main/vcs-status/config-list');
const { SHARE, virtualDisk } = require('./support/fake-links');

// What `git config --list --null --show-scope` prints for [scope, key, value] rows.
const listing = (rows) => rows.map(([scope, key, value]) => `${scope}\0${key}\n${value}\0`).join('');

// A path this host reads as local: C:\workspace\... on Windows, /workspace/... elsewhere.
const hostPath = (...names) => path.join(path.parse(process.cwd()).root, 'workspace', ...names);

// Whether `at` lies inside `root`; a repository fake holds nothing there but `.git`.
const inside = (root, at) => at.startsWith(root + path.sep) && at !== path.join(root, '.git');

// Folder listings with nothing in them, as the walks of the git folders read them.
const emptyDirSync = () => ({ readSync: () => null, closeSync() {} });
const emptyDir = async () => ({ read: async () => null, close: async () => {} });

function fakeFs(realPath = hostPath('project'), isDirectory = true) {
  return {
    // The root walk (path-safety.js) asks these: no link anywhere, every folder but a file project
    // is one, and the project is a repository with an empty `.git` folder.
    lstatSync: (at) => (inside(realPath, at) ? undefined
      : { isSymbolicLink: () => false, isDirectory: () => at !== realPath || isDirectory }),
    readlinkSync() { throw new Error('no link here'); },
    opendirSync: emptyDirSync,
    statSync: () => undefined,
    promises: {
      async realpath() { return realPath; },
      async stat() { return { isDirectory: () => isDirectory }; },
      opendir: emptyDir,
    },
  };
}

function gitResult(stdout, overrides = {}) {
  return { ok: true, code: null, stdout: Buffer.from(stdout), ...overrides };
}

test('parses porcelain v2 branch and counts tracked, untracked, conflicted, and renamed files', () => {
  const output = [
    '# branch.oid abc123',
    '# branch.head feat/github-status',
    '1 .M N... 100644 100644 100644 abc abc src/app.js',
    '2 R. N... 100644 100644 100644 abc def R100 src/new.js',
    'src/old.js',
    'u UU N... 100644 100644 100644 100644 abc def ghi conflict.js',
    '? new-file.js',
    '',
  ].join('\0');

  assert.deepEqual(parsePorcelainV2(output), {
    branch: 'feat/github-status',
    detached: false,
    dirty: true,
    changedFiles: 4,
  });
});

test('keeps detached clean state distinct from a named branch', () => {
  assert.deepEqual(parsePorcelainV2('# branch.oid abc\0# branch.head (detached)\0'), {
    branch: null,
    detached: true,
    dirty: false,
    changedFiles: 0,
  });
});

test('reads the remotes from the configuration listing and prefers origin when multiple GitHub remotes exist', () => {
  const remotes = remotesOf(parseConfigList(listing([
    ['local', 'remote.upstream.url', 'git@github.com:openai/codex.git'],
    ['global', 'remote.origin.url', 'https://github.com/MatthewNorton/agent-universe-lite.git'],
    ['local', 'remote.mirror.url', 'https://gitlab.com/example/mirror.git'],
    ['local', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
  ])));
  const selected = selectGithubRemote(remotes);

  assert.equal(remotes.length, 3);
  assert.deepEqual(selected, {
    remoteName: 'origin',
    owner: 'MatthewNorton',
    repository: 'agent-universe-lite',
    nameWithOwner: 'MatthewNorton/agent-universe-lite',
    url: 'https://github.com/MatthewNorton/agent-universe-lite',
  });
});

test('normalizes supported GitHub URLs and rejects credential-bearing or non-GitHub URLs', () => {
  assert.equal(githubIdentity('git@github.com:openai/codex.git').nameWithOwner, 'openai/codex');
  assert.equal(
    githubIdentity('ssh://git@github.com/MatthewNorton/agent-universe-lite.git').url,
    'https://github.com/MatthewNorton/agent-universe-lite'
  );
  assert.equal(githubIdentity('https://token@github.com/example/private.git'), null);
  assert.equal(githubIdentity('https://gitlab.com/example/project.git'), null);
});

test('collects branch, worktree, and sanitized GitHub remote in two bounded commands', async () => {
  const projectPath = hostPath('project');
  const calls = [];
  const results = [
    gitResult(listing([['local', 'remote.origin.url', 'git@github.com:example/project.git']])),
    gitResult('# branch.oid abc\0# branch.head main\0? new.txt\0'),
  ];
  const collector = createLocalGitStatusCollector({
    fsImpl: fakeFs(projectPath),
    async runGit(realPath, args, options) {
      calls.push({ realPath, args, options });
      return results.shift();
    },
  });

  const result = await collector.read(projectPath);

  assert.equal(result.ok, true);
  assert.equal(result.projectPath, projectPath);
  assert.deepEqual(result.git, {
    state: 'ready', branch: 'main', detached: false, dirty: true, changedFiles: 1,
  });
  assert.deepEqual(result.github, {
    remoteName: 'origin', owner: 'example', repository: 'project',
    nameWithOwner: 'example/project', url: 'https://github.com/example/project', state: 'unknown',
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['config', '--list', '--null', '--show-scope']);
  assert.deepEqual(calls[1].args, [
    'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no', '--ignore-submodules=dirty',
  ]);
  assert.deepEqual(calls.map(({ realPath, options }) => [realPath, options]), [
    [projectPath, { workTree: projectPath }], [projectPath, { workTree: projectPath, config: [] }],
  ]);
});

test('treats missing remotes as a valid local-only repository', async () => {
  const projectPath = hostPath('local-only');
  const results = [
    gitResult(listing([['global', 'user.name', 'Fixture']])),
    gitResult('# branch.oid abc\0# branch.head main\0'),
  ];
  const collector = createLocalGitStatusCollector({
    fsImpl: fakeFs(projectPath),
    async runGit() { return results.shift(); },
  });

  const result = await collector.read(projectPath);

  assert.equal(result.ok, true);
  assert.equal(result.github, null);
  assert.equal(result.git.dirty, false);
});

test('fails closed for invalid, unavailable, non-repository, timed-out, and oversized projects', async () => {
  let runs = 0;
  const unavailableFs = { ...fakeFs(), promises: { async realpath() { throw new Error('missing'); } } };
  const unavailable = createLocalGitStatusCollector({
    fsImpl: unavailableFs,
    async runGit() { runs++; return gitResult(''); },
  });
  assert.deepEqual(await unavailable.read('relative'), { ok: false, code: 'INVALID_PATH' });
  assert.deepEqual(await unavailable.read(path.resolve('missing')), {
    ok: false, code: 'PROJECT_UNAVAILABLE',
  });
  assert.equal(runs, 0);

  for (const [source, expected] of [
    // Git runs only where the walk found a .git, so its fatal exit is a failed read there.
    [{ ok: false, code: 'GIT_FAILED' }, 'GIT_FAILED'],
    [{ ok: false, code: 'TIMEOUT' }, 'TIMEOUT'],
    [{ ok: false, code: 'OUTPUT_LIMIT' }, 'OUTPUT_LIMIT'],
  ]) {
    const collector = createLocalGitStatusCollector({
      fsImpl: fakeFs(),
      async runGit() { return source; },
    });
    assert.deepEqual(await collector.read(path.resolve('project')), { ok: false, code: expected });
  }
});

/**
 * A runner over a spawn that logs ['spawn', subcommand] and ['close', subcommand] in `events`: it
 * answers `git version` with 2.54 and any other run with nothing, once `plan(subcommand)`'s `wait`
 * settled; a `fail` run cannot start.
 */
function loggingRunner(events, plan = () => ({})) {
  const spawnImpl = (command, args) => {
    const subcommand = args[args.indexOf('-C') + 2];
    const { wait = null, fail = false } = plan(subcommand);
    events.push(['spawn', subcommand]);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    Promise.resolve(wait).then(() => {
      if (fail) return child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      if (subcommand === 'version') child.stdout.emit('data', Buffer.from('git version 2.54.0\n'));
      events.push(['close', subcommand]);
      return child.emit('close', 0, null);
    });
    return child;
  };
  // A file that is there, so its stat holds and the runner keeps it; the spawn never starts it.
  return createGitRunner({ gitCommand: process.execPath, env: {}, spawnImpl });
}

const spawned = (events) => events.filter(([kind]) => kind === 'spawn').map(([, name]) => name);

test('reads started together share one version run, and each runs the git it kept', async () => {
  const projectPath = hostPath('project');
  const events = [];
  const collector = createLocalGitStatusCollector({ fsImpl: fakeFs(projectPath), runGit: loggingRunner(events) });
  const results = await Promise.all([collector.read(projectPath), collector.read(projectPath)]);
  assert.deepEqual(results.map((result) => result.ok), [true, true]);
  assert.deepEqual(spawned(events).sort(), ['config', 'config', 'status', 'status', 'version']);
});

test('a read runs only the git it was given: once another read\'s run cannot start it, the read starts no other', async () => {
  const projectPath = hostPath('project');
  const index = path.join(projectPath, '.git', 'index');
  for (const [held, next] of [['config', 'ls-files'], ['ls-files', 'status']]) {
    const events = [];
    let failing = false;
    let release = () => {};
    let started = () => {};
    const heldRun = new Promise((resolve) => { started = resolve; });
    // The first read's run waits until the second read's config, which cannot start, is done.
    const runGit = loggingRunner(events, (subcommand) => {
      if (failing) return { fail: subcommand === 'config' };
      if (subcommand !== held) return {};
      failing = true;
      started();
      return { wait: new Promise((resolve) => { release = resolve; }) };
    });
    // An index, so the read lists it.
    const fsImpl = { ...fakeFs(projectPath), statSync: (at) => (at === index ? { size: 1n, mtimeNs: 1n, ctimeNs: 1n, ino: 1n } : undefined) };
    const collector = createLocalGitStatusCollector({ fsImpl, runGit });
    const first = collector.read(projectPath);
    await heldRun;
    assert.deepEqual(await collector.read(projectPath), { ok: false, code: 'GIT_UNAVAILABLE' }, held);
    release();
    assert.deepEqual(await first, { ok: false, code: 'GIT_UNAVAILABLE' }, held);
    assert.deepEqual([spawned(events).includes(next), spawned(events).filter((name) => name === 'version')], [false, ['version']], held);
  }
});

test('a read whose git stops being kept just as ready answers starts no run, and asks no version again', async () => {
  const projectPath = hostPath('project');
  const events = [];
  let release = () => {};
  const real = loggingRunner(events, (subcommand) => (subcommand === 'status' && !events.some(([, name]) => name === 'config')
    ? { wait: new Promise((resolve) => { release = resolve; }), fail: true } : {}));
  await real.ready();
  // Another read's run, which cannot start the git kept, ends as this read's ready answers.
  const other = real(hostPath('other'), ['status']);
  const runGit = Object.assign((dir, args, options) => real(dir, args, options), {
    async ready() { const kept = await real.ready(); release(); await other; return kept; },
  });
  const collector = createLocalGitStatusCollector({ fsImpl: fakeFs(projectPath), runGit });
  assert.deepEqual(await collector.read(projectPath), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.deepEqual(spawned(events), ['version', 'status']);
});

test('a read whose version run fails answers that failure and starts nothing more', async () => {
  const projectPath = hostPath('project');
  const events = [];
  let versions = 0;
  const runGit = loggingRunner(events, (subcommand) => ({ fail: subcommand === 'version' && ++versions === 1 }));
  const collector = createLocalGitStatusCollector({ fsImpl: fakeFs(projectPath), runGit });
  assert.deepEqual(await collector.read(projectPath), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.deepEqual(spawned(events), ['version']);
});

test('git\'s version is asked before the look that precedes the first run, which starts with nothing awaited after that look', async () => {
  const projectPath = hostPath('project');
  const events = [];
  const fsImpl = fakeFs(projectPath);
  const lstat = fsImpl.lstatSync;
  // A look's turn ends at the first await after it, when a microtask queued at the look runs.
  let look = { ended: true };
  fsImpl.lstatSync = (at) => {
    const current = { ended: false };
    queueMicrotask(() => { current.ended = true; });
    look = current;
    events.push(['look']);
    return lstat(at);
  };
  let sameTurn = null;
  const runGit = loggingRunner(events, (subcommand) => {
    if (subcommand === 'config') sameTurn = !look.ended;
    return {};
  });
  assert.equal((await createLocalGitStatusCollector({ fsImpl, runGit }).read(projectPath)).ok, true);
  const config = events.findIndex(([kind, name]) => kind === 'spawn' && name === 'config');
  const lastLook = events.slice(0, config).map(([kind]) => kind).lastIndexOf('look');
  const versionClosed = events.findIndex(([kind, name]) => kind === 'close' && name === 'version');
  assert.ok(versionClosed >= 0 && versionClosed < lastLook, `version closed at ${versionClosed}, last look at ${lastLook}`);
  assert.equal(sameTurn, true);
});

test('a project folder on a share, or whose path holds a link to one, is unavailable before realpath or git reach it', async () => {
  const projectPath = hostPath('linked', 'project');
  const linkAt = path.dirname(projectPath);
  const asked = [];
  let runs = 0;
  const fsImpl = {
    ...fakeFs(projectPath),
    lstatSync: (at) => ({ isSymbolicLink: () => at === linkAt, isDirectory: () => true }),
    readlinkSync: () => SHARE,
    promises: { async realpath(p) { asked.push(p); return p; }, async stat() { return { isDirectory: () => true }; } },
  };
  const collector = createLocalGitStatusCollector({ fsImpl, async runGit() { runs++; return gitResult(''); } });
  for (const p of [linkAt, projectPath, `${SHARE}${path.sep}project`]) {
    assert.deepEqual(await collector.read(p), { ok: false, code: 'PROJECT_UNAVAILABLE' }, p);
  }
  assert.deepEqual([asked.length, runs], [0, 0]);
});

test('a project folder whose walk ends at no folder is unavailable before realpath or git reach it', async () => {
  const projectPath = hostPath('gone');
  const asked = [];
  let runs = 0;
  const fsImpl = {
    ...fakeFs(projectPath),
    lstatSync: (at) => (at === projectPath ? undefined : { isSymbolicLink: () => false, isDirectory: () => true }),
    promises: { async realpath(p) { asked.push(p); return p; }, async stat() { return { isDirectory: () => true }; } },
  };
  const collector = createLocalGitStatusCollector({ fsImpl, async runGit() { runs++; return gitResult(''); } });
  assert.deepEqual(await collector.read(projectPath), { ok: false, code: 'PROJECT_UNAVAILABLE' });
  assert.deepEqual([asked, runs], [[], 0]);
});

test('a project folder whose realpath is a network path is unavailable, and git never starts', async () => {
  const projectPath = hostPath('mapped');
  let runs = 0;
  const fsImpl = { ...fakeFs(projectPath), promises: { async realpath() { return `${SHARE}${path.sep}mapped`; }, async stat() { return { isDirectory: () => true }; } } };
  const collector = createLocalGitStatusCollector({ fsImpl, async runGit() { runs++; return gitResult(''); } });
  assert.deepEqual(await collector.read(projectPath), { ok: false, code: 'PROJECT_UNAVAILABLE' });
  assert.equal(runs, 0);
});

// A read of a root with no link on a virtual disk: what git was asked to run, and what the disk was asked.
async function readOnDisk(projectPath, { links = {}, real = {}, onGit = () => {}, onRealpath = () => {} } = {}) {
  const disk = virtualDisk(links, { real });
  // Each root is a repository with an empty `.git` folder and nothing else.
  const roots = [projectPath, ...Object.values(real)];
  const lstat = disk.fsImpl.lstatSync;
  disk.fsImpl.lstatSync = (at, options) => (roots.some((root) => inside(root, at)) ? undefined : lstat(at, options));
  Object.assign(disk.fsImpl, { opendirSync: emptyDirSync, statSync: () => undefined });
  disk.fsImpl.promises.opendir = emptyDir;
  const realpath = disk.fsImpl.promises.realpath;
  disk.fsImpl.promises.realpath = async (p) => { const answer = await realpath(p); onRealpath(links); return answer; };
  const calls = [];
  const collector = createLocalGitStatusCollector({
    fsImpl: disk.fsImpl,
    async runGit(realPath, args) {
      calls.push([realPath, args[0]]);
      onGit(links);
      return args[0] === 'status' ? gitResult('# branch.oid abc\0# branch.head main\0') : gitResult('');
    },
  });
  return { result: (await collector.read(projectPath)).ok || 'refused', calls, seen: disk.seen };
}

test('the collector asks realpath through a promise, never realpathSync, for a root with no link', async () => {
  const projectPath = hostPath('project');
  const { result, calls, seen } = await readOnDisk(projectPath);
  assert.deepEqual([result, calls.map(([, name]) => name)], [true, ['config', 'status']]);
  assert.deepEqual([seen.realpath, seen.promised], [[], [projectPath]]);
});

// A folder a link could lead to that is spelled local: a mapped network drive, an SMB mount on macOS.
const ELSEWHERE = process.platform === 'win32' ? 'Z:\\x' : '/Volumes/share';

test('the folder is walked again before the second git starts, so one swapped for any link gets no second git', async () => {
  const projectPath = hostPath('project');
  assert.deepEqual((await readOnDisk(projectPath)).calls.length, 2);
  for (const target of [SHARE, ELSEWHERE]) {
    const { result, calls } = await readOnDisk(projectPath, { onGit: (links) => { links[projectPath] = target; } });
    assert.deepEqual([result, calls.map(([, name]) => name)], ['refused', ['config']], target);
  }
});

test('the real path realpath answers is walked with no link allowed, so one swapped for any link gets no git', async () => {
  const projectPath = hostPath('project');
  const realPath = hostPath('real', 'project');
  const real = { [projectPath]: realPath };
  assert.deepEqual((await readOnDisk(projectPath, { real })).calls[0], [realPath, 'config']);
  // The swap lands after realpath answered, before the walk of the real path.
  for (const target of [SHARE, ELSEWHERE]) {
    const { result, calls } = await readOnDisk(projectPath, { real, onRealpath: (links) => { links[realPath] = target; } });
    assert.deepEqual([result, calls], ['refused', []], target);
  }
});

