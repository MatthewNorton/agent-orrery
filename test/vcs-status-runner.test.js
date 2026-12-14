'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createGitRunner, buildGitSpec, findGit, NO_HOOKS } = require('../src/main/vcs-status/runner');
const { tempDir } = require('./support/main-wiring');
const { NO_GIT, answeringVersion } = require('./support/git-fixtures');

// A program file that exists, as the runner asks of the git it keeps, and that no test runs: the
// runner's tests hand spawn a fake child.
const FAKE_GIT = process.execPath;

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
    spawnImpl: answeringVersion(() => {
      process.nextTick(() => child.stdout.emit('data', Buffer.alloc(4_097)));
      return child;
    }),
    maxOutputBytes: 4_096,
    timeoutMs: 1_000,
    env: {},
  });

  const result = await runner(path.resolve('project'), ['status']);

  assert.deepEqual(result, { ok: false, code: 'OUTPUT_LIMIT' });
  assert.deepEqual(child.kills, ['SIGKILL']);
});

test('runner returns bounded stdout, and no stderr, without exposing a shell', async () => {
  const child = fakeChild();
  let captured = null;
  const runner = createGitRunner({
    gitCommand: FAKE_GIT,
    spawnImpl: answeringVersion((command, args, options) => {
      captured = { command, args, options };
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from('ok\0'));
        child.stderr.emit('data', Buffer.from('note'));
        child.emit('close', 0, null);
      });
      return child;
    }),
    env: { PATH: 'fixed' },
  });

  const result = await runner(path.resolve('project & safe'), ['status']);

  assert.deepEqual(result, { ok: true, code: null, stdout: Buffer.from('ok\0') });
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
    spawnImpl: answeringVersion((command, args, options) => {
      runs.push({ args, env: options.env });
      const child = fakeChild();
      process.nextTick(() => child.emit('close', 0, null));
      return child;
    }),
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

test('a Windows PATH entry in double quotes is the folder inside them, held to the same rule; elsewhere quotes are part of the name', () => {
  const windows = diskWith(['C:\\Program Files\\Git\\cmd\\git.exe']);
  const list = '"";"cmd";"\\\\host\\share\\bin";""C:\\Git\\cmd"";"C:\\Program Files\\Git\\cmd"';
  assert.equal(findGit({ Path: list }, { platform: 'win32', fsImpl: windows }), 'C:\\Program Files\\Git\\cmd\\git.exe');
  assert.deepEqual(windows.asked, ['C:\\Program Files\\Git\\cmd\\git.exe']);
  const posix = diskWith(['/usr/bin/git', '"/usr/bin"/git']);
  assert.equal(findGit({ PATH: '"/usr/bin"' }, { platform: 'linux', fsImpl: posix }), null);
});

const GIT_NAME = process.platform === 'win32' ? 'git.exe' : 'git';

/** A program file named git in `folder`, for findGit to find. */
function plantGit(folder) {
  const found = path.join(folder, GIT_NAME);
  fs.writeFileSync(found, '');
  fs.chmodSync(found, 0o755);
  return found;
}

/**
 * A spawn that records each run's program and subcommand. `git version` answers the first of
 * `versions` left, the last one once it is the only one, and exits with `versionExit`; a run
 * `fail` answers true for cannot start.
 */
function startRecorder({ versions = ['git version 2.54.0\n'], versionExit = 0, fail = () => false } = {}) {
  const runs = [];
  const spawnImpl = (command, args) => {
    const subcommand = args[args.indexOf('-C') + 2];
    runs.push([command, subcommand]);
    const child = fakeChild();
    process.nextTick(() => {
      if (fail(command, subcommand)) return child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      const version = subcommand === 'version' && (versions.length > 1 ? versions.shift() : versions[0]);
      if (version) child.stdout.emit('data', Buffer.from(version));
      return child.emit('close', subcommand === 'version' ? versionExit : 0, null);
    });
    return child;
  };
  return { runs, spawnImpl };
}

test('the runner spawns the git it found, its version read once, ignores a bare command name, and without git spawns nothing', async (t) => {
  const bin = tempDir(t, 'au-bin-');
  const found = plantGit(bin);
  const { runs, spawnImpl } = startRecorder();
  const runner = createGitRunner({ gitCommand: 'git', env: { PATH: bin }, spawnImpl });
  await runner(path.resolve('project'), ['status']);
  await runner(path.resolve('project'), ['status']);
  assert.deepEqual(runs, [[found, 'version'], [found, 'status'], [found, 'status']]);
  // Gone from its path, the git kept is not started again, by a run given no git either.
  fs.rmSync(found);
  assert.deepEqual(await runner(path.resolve('project'), ['status']), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.equal(runs.length, 3);

  const none = createGitRunner({ env: { PATH: bin }, spawnImpl });
  assert.deepEqual(await none(path.resolve('project'), ['status']), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.equal(runs.length, 3);
});

test('the runner asks the version in git\'s own folder, and with a git kept starts a run with nothing awaited first', async (t) => {
  const bin = tempDir(t, 'au-bin-');
  plantGit(bin);
  const started = [];
  const spawnImpl = (command, args) => {
    const subcommand = args[args.indexOf('-C') + 2];
    started.push([subcommand, args[args.indexOf('-C') + 1]]);
    const child = fakeChild();
    process.nextTick(() => {
      if (subcommand === 'version') child.stdout.emit('data', Buffer.from('git version 2.54.0\n'));
      child.emit('close', 0, null);
    });
    return child;
  };
  const runner = createGitRunner({ env: { PATH: bin }, spawnImpl });
  const project = path.resolve('project');
  const token = await runner.ready();
  assert.deepEqual([token.ok, started], [undefined, [['version', bin]]]);
  // The spawn has happened by the time the call returns: nothing stands between a look and it.
  const pending = runner(project, ['status'], { token });
  assert.deepEqual(started, [['version', bin], ['status', project]]);
  await pending;
  assert.equal(await runner.ready(), token);
  assert.equal(started.length, 2);
});

test('calls to ready while the version run is under way share it, and get the same git', async () => {
  const { runs, spawnImpl } = startRecorder();
  const runner = createGitRunner({ gitCommand: FAKE_GIT, env: {}, spawnImpl });
  const [first, second] = await Promise.all([runner.ready(), runner.ready()]);
  assert.deepEqual([first === second, first.ok, runs.length], [true, undefined, 1]);
});

test('a git whose stat fails is asked no version and started for no run, given a git or not', async (t) => {
  const { runs, spawnImpl } = startRecorder();
  // The spawn here is a fake that answers for any path, so only the stat keeps this git from a run.
  const runner = createGitRunner({ gitCommand: path.join(tempDir(t, 'au-bin-'), GIT_NAME), env: {}, spawnImpl });
  const unavailable = { ok: false, code: 'GIT_UNAVAILABLE' };
  assert.deepEqual(await runner.ready(), unavailable);
  assert.deepEqual(await runner(path.resolve('project'), ['status']), unavailable);
  assert.deepEqual(runs, []);
});

test('a run given a git that is no longer kept starts nothing, and asks no version', async (t) => {
  const project = path.resolve('project');
  const { runs, spawnImpl } = startRecorder({ fail: (command, subcommand) => subcommand === 'config' });
  const runner = createGitRunner({ gitCommand: plantGit(tempDir(t, 'au-bin-')), env: {}, spawnImpl });
  const token = await runner.ready();
  // Another read's run cannot start the git kept, which is then looked for again.
  assert.equal((await runner(project, ['config'], { token })).code, 'GIT_UNAVAILABLE');
  assert.deepEqual(await runner(project, ['status'], { token }), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.deepEqual(runs.map(([, subcommand]) => subcommand), ['version', 'config']);
  // A run with no git given finds one again.
  assert.equal((await runner(project, ['status'])).ok, true);
  assert.deepEqual(runs.map(([, subcommand]) => subcommand), ['version', 'config', 'version', 'status']);
});

test('a git older than 2.38, whose version line does not read as one, or whose version run fails, gets no run; Apple\'s and Windows\' lines read', async () => {
  const status = async (version) => {
    const { runs, spawnImpl } = startRecorder({ versions: [version] });
    const runner = createGitRunner({ gitCommand: FAKE_GIT, env: {}, spawnImpl });
    const results = [];
    for (const args of [['config', '--list'], ['ls-files', '--stage'], ['status']]) {
      results.push((await runner(path.resolve('project'), args)).code);
    }
    return [results, runs.map(([, subcommand]) => subcommand).filter((name) => name !== 'version')];
  };
  const refused = [['GIT_UNAVAILABLE', 'GIT_UNAVAILABLE', 'GIT_UNAVAILABLE'], []];
  for (const line of ['git version 2.37.1 (Apple Git-137.1)\n', 'git version 2.31.1\n', 'git version 1.99.0\n', 'git version two\n', 'version 2.54.0\n', '']) {
    assert.deepEqual(await status(line), refused, line);
  }
  const ran = [[null, null, null], ['config', 'ls-files', 'status']];
  for (const line of ['git version 2.39.5 (Apple Git-154)\n', 'git version 2.54.0.windows.1\n', 'git version 2.38.0\n', 'git version 3.0.0\n']) {
    assert.deepEqual(await status(line), ran, line);
  }

  // A version run that fails answers its own failure, whatever it printed.
  const { runs, spawnImpl } = startRecorder({ versionExit: 1 });
  const runner = createGitRunner({ gitCommand: FAKE_GIT, env: {}, spawnImpl });
  assert.equal((await runner(path.resolve('project'), ['status'])).code, 'GIT_FAILED');
  assert.deepEqual(runs.map(([, subcommand]) => subcommand), ['version']);
});

test('the git a runner keeps says whether it refuses a submodule git folder inside another\'s: 2.54 and newer do', async () => {
  const refuses = async (version) => {
    const { spawnImpl } = startRecorder({ versions: [version] });
    const kept = await createGitRunner({ gitCommand: FAKE_GIT, env: {}, spawnImpl }).ready();
    return 'ok' in kept ? kept.code : kept.nestedModulesRefused;
  };
  assert.equal(await refuses('git version 2.53.9\n'), false);
  assert.equal(await refuses('git version 2.54.0.windows.1\n'), true);
  assert.equal(await refuses('git version 3.0.0\n'), true);
  assert.equal(await refuses('git version 2.37.1\n'), 'GIT_UNAVAILABLE');
});

test('a git replaced at its path is asked its version again, by its size, time or file alone, and one whose stat fails is dropped: reads under way stop', async (t) => {
  const bin = tempDir(t, 'au-bin-');
  const found = plantGit(bin);
  const at = (file, seconds) => fs.utimesSync(file, seconds, seconds);
  at(found, 1_600_000_000);
  const { runs, spawnImpl } = startRecorder();
  const runner = createGitRunner({ gitCommand: found, env: {}, spawnImpl });
  const versions = () => runs.filter(([, subcommand]) => subcommand === 'version').length;
  const kept = [await runner.ready()];
  assert.deepEqual([await runner.ready() === kept[0], versions()], [true, 1]);
  // Its size alone, then its modified time alone, then another file of the same size and time.
  const changes = [
    () => { fs.writeFileSync(found, 'x'); at(found, 1_600_000_000); },
    () => at(found, 1_600_000_100),
    () => { const other = path.join(bin, 'other'); fs.writeFileSync(other, 'x'); at(other, 1_600_000_100); fs.renameSync(other, found); },
  ];
  for (const change of changes) {
    change();
    kept.push(await runner.ready());
    assert.equal(await runner.ready(), kept.at(-1));
  }
  assert.deepEqual([new Set(kept).size, versions()], [4, 4]);
  // A read holding an earlier git starts nothing.
  assert.deepEqual(await runner(path.resolve('project'), ['status'], { token: kept[0] }), { ok: false, code: 'GIT_UNAVAILABLE' });
  fs.rmSync(found);
  // Gone, it is dropped and asked nothing more: the spawn here is a fake that answers for any path.
  assert.deepEqual([await runner.ready(), versions()], [{ ok: false, code: 'GIT_UNAVAILABLE' }, 4]);
  assert.equal(runs.some(([, subcommand]) => subcommand === 'status'), false);
});

test('a run given a git replaced at its path since ready starts nothing, with no ready call in between', async (t) => {
  const found = plantGit(tempDir(t, 'au-bin-'));
  fs.utimesSync(found, 1_600_000_000, 1_600_000_000);
  const { runs, spawnImpl } = startRecorder();
  const runner = createGitRunner({ gitCommand: found, env: {}, spawnImpl });
  const subcommands = () => runs.map(([, subcommand]) => subcommand);
  const token = await runner.ready();
  assert.equal((await runner(path.resolve('project'), ['config'], { token })).ok, true);
  fs.utimesSync(found, 1_600_000_100, 1_600_000_100);
  assert.deepEqual(await runner(path.resolve('project'), ['status'], { token }), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.deepEqual(subcommands(), ['version', 'config']);
  assert.notEqual(await runner.ready(), token);
  assert.deepEqual(subcommands(), ['version', 'config', 'version']);
});

test('a git replaced while its version run is under way is asked again on the next call', async (t) => {
  const found = plantGit(tempDir(t, 'au-bin-'));
  const recorder = startRecorder();
  const spawnImpl = (command, args, options) => {
    if (recorder.runs.length === 0) fs.writeFileSync(found, 'replaced');
    return recorder.spawnImpl(command, args, options);
  };
  const runner = createGitRunner({ gitCommand: found, env: {}, spawnImpl });
  const first = await runner.ready();
  const second = await runner.ready();
  assert.deepEqual([second === first, await runner.ready() === second, recorder.runs.length], [false, true, 2]);
});

test('a run given no git starts none replaced at its path while its version was asked', async (t) => {
  const found = plantGit(tempDir(t, 'au-bin-'));
  const recorder = startRecorder();
  const spawnImpl = (command, args, options) => {
    if (recorder.runs.length === 0) fs.writeFileSync(found, 'replaced');
    return recorder.spawnImpl(command, args, options);
  };
  const runner = createGitRunner({ gitCommand: found, env: {}, spawnImpl });
  const subcommands = () => recorder.runs.map(([, subcommand]) => subcommand);
  assert.deepEqual(await runner(path.resolve('project'), ['status']), { ok: false, code: 'GIT_UNAVAILABLE' });
  assert.deepEqual(subcommands(), ['version']);
  assert.equal((await runner(path.resolve('project'), ['status'])).ok, true);
  assert.deepEqual(subcommands(), ['version', 'version', 'status']);
});

test('a git replaced by a file whose 64-bit file number differs past what a double holds is asked again', async (t) => {
  let ino = 2n ** 60n;
  t.mock.method(fs, 'statSync', (p, options) => {
    const big = Boolean(options && options.bigint);
    return { mtimeMs: 1, mtimeNs: 1_000_000n, size: big ? 1n : 1, ino: big ? ino : Number(ino) };
  });
  const { runs, spawnImpl } = startRecorder();
  const runner = createGitRunner({ gitCommand: FAKE_GIT, env: {}, spawnImpl });
  const first = await runner.ready();
  ino += 1n;
  assert.notEqual(await runner.ready(), first);
  assert.equal(runs.length, 2);
});

test('a git not found, too old, or that could not start is looked for again on the next run; one that passed is kept', async (t) => {
  const first = tempDir(t, 'au-bin-');
  const second = tempDir(t, 'au-bin-');
  const env = { PATH: [first, second].join(path.delimiter) };
  const project = path.resolve('project');
  const notFound = startRecorder();
  const runner = createGitRunner({ env, spawnImpl: notFound.spawnImpl });
  assert.equal((await runner(project, ['status'])).code, 'GIT_UNAVAILABLE');
  const later = plantGit(second);
  assert.equal((await runner(project, ['status'])).ok, true);
  assert.deepEqual(notFound.runs, [[later, 'version'], [later, 'status']]);

  // The first git found cannot start, for its version or after it passed; the next run finds the second.
  for (const failed of ['version', 'status']) {
    const gone = plantGit(first);
    const failing = startRecorder({ fail: (command, subcommand) => command === gone && subcommand === failed });
    const restarting = createGitRunner({ env, spawnImpl: failing.spawnImpl });
    assert.equal((await restarting(project, ['status'])).code, 'GIT_UNAVAILABLE');
    fs.rmSync(gone);
    assert.equal((await restarting(project, ['status'])).ok, true);
    const before = failed === 'version' ? [[gone, 'version']] : [[gone, 'version'], [gone, 'status']];
    assert.deepEqual(failing.runs, [...before, [later, 'version'], [later, 'status']], failed);
  }

  // Too old, then updated in place.
  const updating = startRecorder({ versions: ['git version 2.30.2\n', 'git version 2.43.0\n'] });
  const updated = createGitRunner({ env: { PATH: second }, spawnImpl: updating.spawnImpl });
  assert.equal((await updated(project, ['status'])).code, 'GIT_UNAVAILABLE');
  assert.equal((await updated(project, ['status'])).ok, true);
  assert.equal((await updated(project, ['status'])).ok, true);
  assert.deepEqual(updating.runs.map(([, subcommand]) => subcommand), ['version', 'version', 'status', 'status']);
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

  assert.equal(result.ok, true, String(result.code));
  assert.match(String(result.stdout), /^git version /);
});
