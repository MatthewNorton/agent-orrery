'use strict';

// Real git repositories for the collector's tests, made offline in a temporary folder. A fixture
// command runs with no hooks, no signing and no global or system configuration, so making one
// never starts anything. A marker is a shell line git runs as a filter, hook or transport program:
// it appends to a file the test reads, and `cat` passes a filter's input through. Git runs such a
// line through its own shell (Git for Windows brings one); a test that shows a marker never fires
// needs that shell to work, so it skips (NEEDS_SHELL) unless a marker git runs here does fire.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { tempDir } = require('./main-wiring');
const { createLocalGitStatusCollector } = require('../../src/main/vcs-status/collector');

const NO_GIT = spawnSync('git', ['--version'], { shell: false, windowsHide: true, stdio: 'ignore', timeout: 10_000 }).status !== 0;
const NEEDS_GIT = { skip: NO_GIT && 'git is not on PATH' };

/** Whether git here runs a marker: a shell alias (`!`) git starts as it would a filter. */
function markerRuns() {
  if (NO_GIT) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'au-marker-'));
  try {
    const log = path.join(dir, 'probe.txt');
    spawnSync('git', ['-c', `alias.au-probe=!${marker(log, 'probe', { exit: 0 })}`, 'au-probe'], {
      cwd: dir, env: fixtureEnv(), shell: false, windowsHide: true, stdio: 'ignore', timeout: 20_000,
    });
    return markers(log).includes('probe');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const NEEDS_SHELL = { skip: NO_GIT ? 'git is not on PATH' : !markerRuns() && 'git cannot run a shell line here' };

// A hooks folder nothing makes.
const NO_FIXTURE_HOOKS = path.join(__dirname, 'no-fixture-hooks');
// A commit or a fetch starts `git maintenance run --auto --detach`, which on POSIX outlives the
// command and can write into a `.git` a test has since removed.
const NO_MAINTENANCE = ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0'];
const FIXTURE_FLAGS = [
  ...NO_MAINTENANCE,
  '-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', '-c', 'init.defaultBranch=main',
  '-c', 'protocol.file.allow=always',
];

function fixtureEnv() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  // Git for Windows reads /dev/null as its null device too.
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
}

/**
 * The environment a collector under test runs git with: no inherited GIT_ variable and no global
 * or system configuration, so the machine's own settings do not change what a test sees.
 * @param {Record<string, string>} [extra]
 */
function collectorEnv(extra = {}) {
  return { ...fixtureEnv(), ...extra };
}

/** Runs fixture git in `cwd`, with `env` over the fixture's; throws when it fails. */
function git(cwd, args, env = {}) {
  const result = spawnSync('git', [...FIXTURE_FLAGS, '-c', `core.hooksPath=${NO_FIXTURE_HOOKS}`, ...args], {
    cwd, shell: false, windowsHide: true, encoding: 'utf8', timeout: 20_000, env: { ...fixtureEnv(), ...env },
  });
  if (result.status !== 0) throw new Error(`fixture git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

/** Sets `key` in the config file `file`, which may be outside any repository. */
function setConfig(file, key, value) {
  const result = spawnSync('git', ['config', '--file', file, key, value], {
    shell: false, windowsHide: true, encoding: 'utf8', timeout: 20_000, env: fixtureEnv(),
  });
  if (result.status !== 0) throw new Error(`fixture config ${key} failed: ${result.stderr}`);
}

/** A committed repository at `dir` (made if missing) holding `files`. */
function makeRepo(dir, files = { 'tracked.txt': 'tracked\n' }) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
  writeFiles(dir, files);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fixture']);
  return dir;
}

function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

/** A repository in a fresh temporary folder. */
function tempRepo(t, files) {
  return makeRepo(path.join(tempDir(t, 'au-git-'), 'repo'), files);
}

/** A file's modification time moved on, its content kept: git must look at it again. */
function touch(file) {
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(file, later, later);
}

/**
 * A shell line that records `tag` in the marker file, then passes stdin through (a filter) or exits.
 * @param {string} file
 * @param {string} tag
 * @param {{ exit?: number }} [options]
 */
function marker(file, tag, { exit } = {}) {
  const at = file.split(path.sep).join('/');
  return `echo ${tag} >> "${at}"; ${exit === undefined ? 'cat' : `exit ${exit}`}`;
}

function markers(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

/** The subcommand of a run the git runner starts: the word after `-C <folder>`. */
function subcommandOf(args) {
  return args[args.indexOf('-C') + 2];
}

/** A child that writes `stdout`, then exits 0. */
function fakeGitChild(stdout = '') {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  process.nextTick(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    child.emit('close', 0, null);
  });
  return child;
}

/**
 * `spawnImpl` with the `git version` run a runner starts before its first run answered here with
 * `line` (by default a git new enough for the runner), never reaching `spawnImpl`.
 * @param {Function} spawnImpl
 * @param {string} [line]
 */
function answeringVersion(spawnImpl, line = 'git version 2.54.0\n') {
  return (command, args, options) => (subcommandOf(args) === 'version' ? fakeGitChild(line) : spawnImpl(command, args, options));
}

/**
 * A spawn that records every run and starts real git only for the subcommands in `allow`; any
 * other run gets a child that exits at once with no output, so a run the test says must not
 * happen never reaches a path the repository names. The runner's `git version` run is answered
 * with `version` (answeringVersion) and not recorded.
 * @param {string[]} allow
 * @param {string} [version]
 */
function spawnSpy(allow, version) {
  /** @type {{ command: string, args: string[], options: any }[]} */
  const runs = [];
  const spawnImpl = answeringVersion((command, args, options) => {
    runs.push({ command, args: [...args], options });
    return allow.includes(subcommandOf(args)) ? spawn(command, args, options) : fakeGitChild();
  }, version);
  const subcommands = () => runs.map(({ args }) => subcommandOf(args));
  return { runs, spawnImpl, subcommands };
}

/** Reads `repo` with only the git subcommands in `allow` started for real (spawnSpy). */
async function readWith(repo, allow = []) {
  const spy = spawnSpy(allow);
  const collector = createLocalGitStatusCollector({ env: collectorEnv(), spawnImpl: spy.spawnImpl });
  return { result: await collector.read(repo), runs: spy.subcommands() };
}

/** readWith's answer as a pair: true or the failure, and the runs. */
async function readOutcome(repo, allow = []) {
  const { result, runs } = await readWith(repo, allow);
  return [result.ok || result, runs];
}

module.exports = {
  NO_GIT, NEEDS_GIT, NEEDS_SHELL, NO_MAINTENANCE, collectorEnv, git, setConfig, makeRepo, writeFiles, tempRepo, touch, marker, markers,
  answeringVersion, spawnSpy, readWith, readOutcome,
};
