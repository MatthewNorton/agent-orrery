'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createGitRunner, buildGitSpec, findGit, NO_HOOKS } = require('../src/main/vcs-status/runner');
const { tempDir } = require('./support/main-wiring');
const { NO_GIT } = require('./support/git-fixtures');

// An absolute path no test runs: the runner's tests hand spawn a fake child.
const FAKE_GIT = path.join(path.parse(process.cwd()).root, 'fake', process.platform === 'win32' ? 'git.exe' : 'git');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kills = [];
  child.kill = (signal) => { child.kills.push(signal); return true; };
  return child;
}

// A disk holding git at `files` only, for findGit.
function diskWith(files) {
  const missing = (p) => Object.assign(new Error(p), { code: 'ENOENT' });
  return {
    asked: [],
    statSync(p) { this.asked.push(p); if (!files.includes(p)) throw missing(p); return { isFile: () => true }; },
    accessSync(p) { if (!files.includes(p)) throw missing(p); },
  };
}

test('runner enforces the output limit and kills the Git child without waiting for close', async () => {
  const child = fakeChild();
  const runner = createGitRunner({
    gitCommand: FAKE_GIT,
    spawnImpl() {
      process.nextTick(() => child.stdout.emit('data', Buffer.alloc(4_097)));
      return child;
    },
    maxOutputBytes: 4_096,
    timeoutMs: 1_000,
    env: {},
  });

  const result = await runner(path.resolve('project'), ['status']);

  assert.deepEqual(result, { ok: false, code: 'OUTPUT_LIMIT' });
  assert.deepEqual(child.kills, ['SIGKILL']);
});

test('runner returns bounded stdout and stderr without exposing a shell', async () => {
  const child = fakeChild();
  let captured = null;
  const runner = createGitRunner({
    gitCommand: FAKE_GIT,
    spawnImpl(command, args, options) {
      captured = { command, args, options };
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from('ok\0'));
        child.stderr.emit('data', Buffer.from('note'));
        child.emit('close', 0, null);
      });
      return child;
    },
    env: { PATH: 'fixed' },
  });

  const result = await runner(path.resolve('project & safe'), ['status']);

  assert.equal(result.ok, true);
  assert.equal(result.stdout.toString(), 'ok\0');
  assert.equal(result.stderr.toString(), 'note');
  assert.equal(captured.options.shell, false);
  assert.equal(captured.args[captured.args.indexOf('-C') + 1], path.resolve('project & safe'));
});

test('every git run gets no pager, no fsmonitor, no discovered bare repository, no transport, no hooks folder and no configured file', () => {
  const dir = path.resolve('C:\\workspace\\project & name');
  const spec = buildGitSpec(FAKE_GIT, dir, ['status', '--porcelain=v2'], { PATH: 'fixed' });
  const settings = spec.args.slice(0, spec.args.indexOf('-C'));

  assert.equal(spec.command, FAKE_GIT);
  assert.deepEqual([spec.options.shell, spec.options.windowsHide, spec.options.cwd], [false, true, path.parse(dir).root]);
  assert.deepEqual(spec.options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.deepEqual(spec.args.slice(spec.args.indexOf('-C')), ['-C', dir, 'status', '--porcelain=v2']);
  assert.deepEqual(settings, [
    '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-c', 'safe.bareRepository=explicit', '-c', 'protocol.allow=never', '-c', `core.hooksPath=${NO_HOOKS}`,
    '-c', 'core.attributesFile=/dev/null', '-c', 'core.excludesFile=/dev/null', '-c', 'diff.orderFile=/dev/null',
  ]);
  assert.deepEqual([fs.existsSync(NO_HOOKS), fs.statSync(path.dirname(NO_HOOKS)).isFile()], [false, true]);
  assert.deepEqual(
    ['GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_NO_LAZY_FETCH', 'PATH'].map((name) => spec.options.env[name]),
    ['0', '0', 'Never', '1', 'fixed'],
  );
});

test('git looks only in the folder it is given: inherited repository variables are dropped, in any casing on Windows', () => {
  const inherited = {
    GIT_DIR: 'a', GIT_COMMON_DIR: 'b', GIT_INDEX_FILE: 'c', GIT_OBJECT_DIRECTORY: 'd',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: 'e', git_dir: 'f', Git_No_Lazy_Fetch: '0', KEEP: 'yes',
    GIT_WORK_TREE: 'g', Git_Ceiling_Directories: 'h', GIT_CONFIG: 'i', GIT_REFERENCE_BACKEND: 'j', GIT_GRAFT_FILE: 'k',
    GIT_SHALLOW_FILE: 'l', Git_Redirect_Stdin: 'm', GIT_REDIRECT_STDOUT: 'n', GIT_REDIRECT_STDERR: 'o',
  };
  const windows = buildGitSpec(FAKE_GIT, path.resolve('project'), ['status'], inherited, { platform: 'win32' }).options.env;
  assert.deepEqual(Object.keys(windows).filter((name) => !/^(GIT_OPTIONAL_LOCKS|GIT_TERMINAL_PROMPT|GCM_INTERACTIVE)$/.test(name)).sort(),
    ['GIT_NO_LAZY_FETCH', 'KEEP']);
  const posix = buildGitSpec(FAKE_GIT, path.resolve('project'), ['status'], inherited, { platform: 'linux' }).options.env;
  // POSIX names keep their case: git reads only the upper-case ones.
  assert.deepEqual([posix.GIT_DIR, posix.git_dir, posix.Git_No_Lazy_Fetch, posix.GIT_NO_LAZY_FETCH], [undefined, 'f', '0', '1']);
});

// A runner whose every run is recorded and closes at once with no output.
function recordingRunner(env) {
  const runs = [];
  const runner = createGitRunner({
    gitCommand: FAKE_GIT,
    env,
    spawnImpl(command, args, options) {
      runs.push({ args, env: options.env });
      const child = fakeChild();
      process.nextTick(() => child.emit('close', 0, null));
      return child;
    },
  });
  return { runs, runner };
}

test('configuration pairs reach git as GIT_CONFIG_KEY and VALUE, numbered after the count the app already holds', async () => {
  const config = [['filter.x=y.clean', ''], ['hook.lint.enabled', 'false']];
  const own = recordingRunner({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '12' });
  await own.runner(path.resolve('project'), ['status'], { config });
  const fresh = recordingRunner({});
  await fresh.runner(path.resolve('project'), ['status'], { config });
  await fresh.runner(path.resolve('project'), ['config', '--list']);

  const configOf = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('GIT_CONFIG_')));
  assert.deepEqual(configOf(own.runs[0].env), {
    GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '12',
    GIT_CONFIG_KEY_1: 'filter.x=y.clean', GIT_CONFIG_VALUE_1: '', GIT_CONFIG_KEY_2: 'hook.lint.enabled', GIT_CONFIG_VALUE_2: 'false',
  });
  assert.deepEqual(configOf(fresh.runs[0].env), {
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'filter.x=y.clean', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'hook.lint.enabled', GIT_CONFIG_VALUE_1: 'false',
  });
  assert.deepEqual(configOf(fresh.runs[1].env), {});
  // The settings ride in the environment, never in -c, which would split `x=y` at its `=`.
  assert.equal(fresh.runs[0].args.some((arg) => arg.startsWith('filter.')), false);
});

test('git takes the work tree it is given and looks for no repository above it; at a filesystem root, nowhere else either', async () => {
  const { runs, runner } = recordingRunner({ GIT_CEILING_DIRECTORIES: path.resolve('elsewhere'), GIT_WORK_TREE: path.resolve('other') });
  const project = path.resolve('parent', 'project');
  const root = path.parse(project).root;
  await runner(project, ['status'], { workTree: project });
  await runner(root, ['status'], { workTree: root });
  await runner(project, ['status']);
  const of = (env) => [env.GIT_WORK_TREE, env.GIT_CEILING_DIRECTORIES];
  assert.deepEqual(runs.map(({ env }) => of(env)), [[project, path.resolve('parent')], [root, undefined], [undefined, undefined]]);
});

test('a count the environment holds that is no number gets no git run', async () => {
  const { runs, runner } = recordingRunner({ GIT_CONFIG_COUNT: 'two' });
  assert.deepEqual(await runner(path.resolve('project'), ['status'], { config: [['hook.x.enabled', 'false']] }), { ok: false, code: 'GIT_FAILED' });
  assert.equal(runs.length, 0);
});

test('git is found by an absolute path on PATH: empty, relative, share and device entries are skipped', () => {
  const posix = diskWith(['/usr/bin/git']);
  assert.equal(findGit({ PATH: ':.:bin:./x://host/share:/usr/bin' }, { platform: 'linux', fsImpl: posix }), '/usr/bin/git');
  assert.deepEqual(posix.asked, ['/usr/bin/git']);

  const windows = diskWith(['C:\\Program Files\\Git\\cmd\\git.exe']);
  const list = ';.;cmd;\\\\host\\share\\bin;\\\\?\\C:\\Git\\cmd;\\??\\C:\\x;/??/C:/x;C:\\Program Files\\Git\\cmd';
  // A copy of the environment keeps Windows' own casing of the name, `Path`.
  assert.equal(findGit({ Path: list }, { platform: 'win32', fsImpl: windows }), 'C:\\Program Files\\Git\\cmd\\git.exe');
  assert.deepEqual(windows.asked, ['C:\\Program Files\\Git\\cmd\\git.exe']);
  assert.equal(findGit({ PATH: 'C:\\Windows' }, { platform: 'win32', fsImpl: windows }), null);
});

test('the runner spawns the git it found once, ignores a bare command name, and without git spawns nothing', async (t) => {
  const bin = tempDir(t, 'au-bin-');
  const found = path.join(bin, process.platform === 'win32' ? 'git.exe' : 'git');
  fs.writeFileSync(found, '');
  fs.chmodSync(found, 0o755);
  const commands = [];
  const spawnImpl = (command) => {
    commands.push(command);
    const child = fakeChild();
    process.nextTick(() => child.emit('close', 0, null));
    return child;
  };
  const runner = createGitRunner({ gitCommand: 'git', env: { PATH: bin }, spawnImpl });
  await runner(path.resolve('project'), ['status']);
  fs.rmSync(found);
  await runner(path.resolve('project'), ['status']);
  assert.deepEqual(commands, [found, found]);

  const none = createGitRunner({ env: { PATH: bin }, spawnImpl });
  assert.deepEqual(await none(path.resolve('project'), ['status']), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.equal(commands.length, 2);
});

test('on Windows a git.exe planted in the folder git starts in never runs', {
  skip: (process.platform !== 'win32' && 'only Windows searches the working folder for a program') || (NO_GIT && 'git is not on PATH'),
}, async (t) => {
  const planted = tempDir(t, 'au-planted-');
  try {
    fs.linkSync(process.execPath, path.join(planted, 'git.exe'));
  } catch {
    fs.copyFileSync(process.execPath, path.join(planted, 'git.exe'));
  }
  // An app started from a shortcut has no such variable; with it unset Windows looks in the working folder first.
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => { if (saved !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved; });
  const runner = createGitRunner({ spawnImpl: (command, args, options) => spawn(command, args, { ...options, cwd: planted }) });

  const result = await runner(planted, ['version']);

  assert.equal(result.ok, true, String(result.stderr));
  assert.match(String(result.stdout), /^git version /);
});
