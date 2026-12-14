'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createLocalGitStatusCollector } = require('../src/main/vcs-status/collector');
const { createGitHubMetadataProvider } = require('../src/main/vcs-status/github-metadata-provider');
const { createProjectVcsStatusService } = require('../src/main/vcs-status/service');
const { tempDir } = require('./support/main-wiring');
const { NEEDS_GIT, NO_MAINTENANCE, collectorEnv, git: fixtureGit, makeRepo } = require('./support/git-fixtures');

function gitAvailable() {
  const result = spawnSync('git', ['--version'], {
    shell: false, windowsHide: true, stdio: 'ignore', timeout: 5_000,
  });
  return result.status === 0;
}

function git(cwd, args) {
  const result = spawnSync('git', [...NO_MAINTENANCE, ...args], {
    cwd, shell: false, windowsHide: true, encoding: 'utf8', timeout: 10_000,
  });
  if (result.status !== 0) {
    throw new Error(`fixture git command failed (${args[0]}): ${result.stderr || result.stdout}`);
  }
}

function createRepository(root, name, options = {}) {
  const repositoryPath = path.join(root, name);
  fs.mkdirSync(repositoryPath, { recursive: true });
  git(repositoryPath, ['init']);
  git(repositoryPath, ['checkout', '-B', 'main']);
  fs.writeFileSync(path.join(repositoryPath, 'tracked.txt'), `${name}\n`, 'utf8');
  git(repositoryPath, ['add', 'tracked.txt']);
  git(repositoryPath, [
    '-c', 'user.name=Agent Universe Fixture',
    '-c', 'user.email=fixture@example.invalid',
    'commit', '-m', 'fixture',
  ]);
  if (options.remote) git(repositoryPath, ['remote', 'add', 'origin', options.remote]);
  if (options.detached) git(repositoryPath, ['checkout', '--detach', 'HEAD']);
  if (options.dirty) {
    fs.appendFileSync(path.join(repositoryPath, 'tracked.txt'), 'uncommitted\n', 'utf8');
    fs.writeFileSync(path.join(repositoryPath, 'untracked.txt'), 'new\n', 'utf8');
  }
  return repositoryPath;
}

function project(id, projectPath, exists = true) {
  return { id, path: projectPath, exists };
}

function graphqlFixture(repositories) {
  const data = {};
  repositories.forEach((repository, index) => {
    const alias = `r${index}`;
    const name = repository.repository;
    data[alias] = name === 'private-project'
      ? null
      : { pullRequests: { totalCount: name === 'clean-project' ? 2 : 0 } };
  });
  return { ok: true, stdout: Buffer.from(JSON.stringify({ data })) };
}

test('a fixture commit starts no background maintenance', NEEDS_GIT, (t) => {
  const repo = makeRepo(path.join(tempDir(t, 'au-quiet-'), 'repo'));
  const trace = path.join(tempDir(t, 'au-trace-'), 'trace.txt');
  fs.writeFileSync(path.join(repo, 'more.txt'), 'more\n');
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'more'], { GIT_TRACE: trace });
  const text = fs.readFileSync(trace, 'utf8');
  assert.match(text, /commit/);
  assert.doesNotMatch(text, /maintenance|\bgc\b/);
});

test('integrates real Git fixtures with batched GitHub metadata states', {
  skip: !gitAvailable() && 'Git is unavailable',
}, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-universe-vcs-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cleanPath = createRepository(root, 'clean', {
    remote: 'https://github.com/example/clean-project.git',
  });
  const dirtyPath = createRepository(root, 'dirty', {
    remote: 'git@github.com:example/dirty-project.git', dirty: true,
  });
  const detachedPath = createRepository(root, 'detached', { detached: true });
  const localPath = createRepository(root, 'local');
  const privatePath = createRepository(root, 'private', {
    remote: 'https://github.com/example/private-project.git',
  });
  let githubReads = 0;
  const githubProvider = createGitHubMetadataProvider({
    clock: () => 500,
    async readBatch(repositories) {
      githubReads++;
      return graphqlFixture(repositories);
    },
  });
  const service = createProjectVcsStatusService({
    collector: createLocalGitStatusCollector(), githubProvider, clock: () => 100,
  });

  const statuses = await service.refresh([
    project('clean', cleanPath),
    project('dirty', dirtyPath),
    project('detached', detachedPath),
    project('local', localPath),
    project('private', privatePath),
    project('missing', path.join(root, 'missing'), false),
  ]);
  const byId = new Map(statuses.map((status) => [status.projectId, status]));

  assert.equal(githubReads, 1);
  assert.equal(byId.get('clean').git.branch, 'main');
  assert.equal(byId.get('clean').git.dirty, false);
  assert.equal(byId.get('clean').github.openPullRequests, 2);
  assert.equal(byId.get('clean').github.state, 'ready');
  assert.equal(byId.get('dirty').git.dirty, true);
  // The tracked change counts; the untracked file does not (status lists no untracked files).
  assert.equal(byId.get('dirty').git.changedFiles, 1);
  assert.equal(byId.get('dirty').github.openPullRequests, 0);
  assert.equal(byId.get('detached').git.detached, true);
  assert.equal(byId.get('detached').git.branch, null);
  assert.equal(byId.get('detached').github, null);
  assert.equal(byId.get('local').git.branch, 'main');
  assert.equal(byId.get('local').github, null);
  assert.equal(byId.get('private').github.state, 'error');
  assert.equal(byId.get('private').github.errorCode, 'REPOSITORY_UNAVAILABLE');
  assert.equal(byId.get('missing').state, 'unavailable');
  assert.equal(byId.get('missing').errorCode, 'PROJECT_UNAVAILABLE');
});

test('integrates a real repository with rate-limit stale-count fallback', {
  skip: !gitAvailable() && 'Git is unavailable',
}, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-universe-rate-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repositoryPath = createRepository(root, 'rate-limited', {
    remote: 'https://github.com/example/rate-limited.git',
  });
  let now = 1_000;
  let rateLimited = false;
  const githubProvider = createGitHubMetadataProvider({
    clock: () => now,
    async readBatch() {
      return rateLimited
        ? { ok: false, code: 'RATE_LIMITED' }
        : { ok: true, stdout: Buffer.from(JSON.stringify({
          data: { r0: { pullRequests: { totalCount: 4 } } },
        })) };
    },
  });
  const service = createProjectVcsStatusService({
    collector: createLocalGitStatusCollector(), githubProvider, clock: () => now,
  });

  const ready = await service.refreshProject(project('rate', repositoryPath));
  rateLimited = true;
  now += 1;
  const stale = await service.refreshProject(project('rate', repositoryPath), { forceGithub: true });

  assert.equal(ready.github.state, 'ready');
  assert.equal(ready.github.openPullRequests, 4);
  assert.equal(stale.github.state, 'stale');
  assert.equal(stale.github.openPullRequests, 4);
  assert.equal(stale.github.errorCode, 'RATE_LIMITED');
});

test('collecting status does not modify the repository index', {
  skip: !gitAvailable() && 'Git is unavailable',
}, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-universe-read-only-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repositoryPath = createRepository(root, 'read-only');
  // A tracked file whose time moved on: a status that may take locks rewrites the index.
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(path.join(repositoryPath, 'tracked.txt'), later, later);
  const indexPath = path.join(repositoryPath, '.git', 'index');
  const beforeBytes = fs.readFileSync(indexPath);
  const beforeStat = fs.statSync(indexPath, { bigint: true });

  const result = await createLocalGitStatusCollector().read(repositoryPath);

  const afterStat = fs.statSync(indexPath, { bigint: true });
  assert.equal(result.ok, true);
  assert.deepEqual(fs.readFileSync(indexPath), beforeBytes);
  assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs);
  assert.equal(fs.existsSync(`${indexPath}.lock`), false);
});

test('ordinary repositories read as before; one with only new files reads clean', NEEDS_GIT, async (t) => {
  const dir = tempDir(t, 'au-ordinary-');
  const read = (at) => createLocalGitStatusCollector({ env: collectorEnv() }).read(at);
  const summary = (result) => (result.ok
    ? [result.git.branch, result.git.detached, result.git.changedFiles] : [result.code]);

  const clean = makeRepo(path.join(dir, 'clean'), { 'a.txt': 'a\n', 'deep/b.txt': 'b\n' });
  assert.deepEqual(summary(await read(clean)), ['main', false, 0]);
  // A project in a subfolder reads its repository's status, and keeps its own path.
  const deeper = await read(path.join(clean, 'deep'));
  assert.deepEqual([summary(deeper), deeper.projectPath], [['main', false, 0], path.join(clean, 'deep')]);

  const changed = makeRepo(path.join(dir, 'changed'), { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  fs.writeFileSync(path.join(changed, 'a.txt'), 'changed\n');
  fixtureGit(changed, ['mv', 'b.txt', 'c.txt']);
  fs.writeFileSync(path.join(changed, 'new.txt'), 'new\n');
  assert.deepEqual(summary(await read(changed)), ['main', false, 2]);

  const fresh = makeRepo(path.join(dir, 'fresh'));
  fs.writeFileSync(path.join(fresh, 'new.txt'), 'new\n');
  assert.deepEqual(summary(await read(fresh)), ['main', false, 0]);

  const detached = makeRepo(path.join(dir, 'detached'));
  fixtureGit(detached, ['checkout', '-q', '--detach']);
  assert.deepEqual(summary(await read(detached)), [null, true, 0]);

  // A linked worktree: a .git file and a commondir, both local.
  fixtureGit(clean, ['worktree', 'add', '-q', '-b', 'side', path.join(dir, 'linked')]);
  fs.writeFileSync(path.join(dir, 'linked', 'a.txt'), 'changed\n');
  assert.deepEqual(summary(await read(path.join(dir, 'linked'))), ['side', false, 1]);

  // A repository git cannot read is a failed read, not a folder with no repository.
  const broken = makeRepo(path.join(dir, 'broken'));
  fs.appendFileSync(path.join(broken, '.git', 'config'), '[core\n');
  assert.deepEqual(summary(await read(broken)), ['GIT_FAILED']);
  const headless = makeRepo(path.join(dir, 'headless'));
  fs.writeFileSync(path.join(headless, '.git', 'HEAD'), 'no ref\n');
  assert.deepEqual(summary(await read(headless)), ['GIT_FAILED']);
});
