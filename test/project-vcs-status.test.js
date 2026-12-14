'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const statusUi = require('../src/renderer/components/project-vcs-status');

test('in a page, the component says which script it needs when search-core.js has not loaded', () => {
  const { runRenderer } = require('./support/renderer-source');
  for (const window of [{}, { AUR: {} }]) {
    assert.throws(() => runRenderer('components/project-vcs-status.js', { window, module: undefined }),
      /search-core\.js must load before components\/project-vcs-status\.js/);
  }
  const window = {};
  runRenderer('search-core.js', { window, module: undefined });
  runRenderer('components/project-vcs-status.js', { window, module: undefined });
  assert.equal(typeof window.AUR.ProjectVcsStatus.matchesSearch, 'function');
});

test('normalizes GitHub HTTPS and SSH remotes without mutating source data', () => {
  const httpsInput = {
    id: 'one', name: 'One',
    git: { branch: 'main', dirty: false, changedFiles: 0 },
    github: { url: 'https://github.com/octocat/Hello-World.git', openPullRequests: 2 },
  };
  const sshInput = {
    id: 'two', name: 'Two',
    git: { branch: 'feat/status', dirty: true, changedFiles: 3 },
    github: { url: 'git@github.com:openai/codex.git', openPullRequests: 0 },
  };

  const first = statusUi.normalize(httpsInput);
  const second = statusUi.normalize(sshInput);

  assert.equal(first.nameWithOwner, 'octocat/Hello-World');
  assert.equal(first.hasGitHub, true);
  assert.equal(first.openPullRequests, 2);
  assert.equal(second.nameWithOwner, 'openai/codex');
  assert.equal(second.dirty, true);
  assert.equal(second.changedFiles, 3);
  assert.equal(sshInput.github.nameWithOwner, undefined);
});

test('keeps unknown GitHub data distinct from zero open pull requests', () => {
  const unknown = statusUi.normalize({
    name: 'Unknown', git: { branch: 'main' },
    github: { url: 'https://github.com/example/unknown' },
  });
  const zero = statusUi.normalize({
    name: 'Zero', git: { branch: 'main' },
    github: { url: 'https://github.com/example/zero', openPullRequests: 0 },
  });

  assert.equal(unknown.openPullRequests, null);
  assert.equal(unknown.githubState, 'unknown');
  assert.equal(zero.openPullRequests, 0);
  assert.equal(zero.githubState, 'ready');
});

test('reports detached and dirty local repositories without requiring GitHub', () => {
  const status = statusUi.normalize({
    id: 'local', name: 'Local only',
    git: { detached: true, dirty: false, changedFiles: 1 },
  });

  assert.equal(status.branchLabel, 'Detached HEAD');
  assert.equal(status.dirty, true);
  assert.equal(status.hasGitHub, false);
  assert.equal(status.githubState, 'absent');
});

test('filters by GitHub presence and searches project, branch, path, or repository', () => {
  const projects = [
    {
      id: 'github', name: 'Agent Universe', path: 'C:\\work\\agent-universe',
      git: { branch: 'feat/status' },
      github: { url: 'https://github.com/example/agent-universe' },
    },
    {
      id: 'local', name: 'Local Notes', path: 'C:\\work\\notes',
      git: { branch: 'main' },
    },
  ];

  assert.deepEqual(
    statusUi.filterProjects(projects, { filter: statusUi.FILTERS.GITHUB }).map((p) => p.id),
    ['github']
  );
  assert.deepEqual(
    statusUi.filterProjects(projects, { filter: statusUi.FILTERS.LOCAL }).map((p) => p.id),
    ['local']
  );
  assert.deepEqual(
    statusUi.filterProjects(projects, { filter: statusUi.FILTERS.ALL, query: 'feat/status' }).map((p) => p.id),
    ['github']
  );
  assert.deepEqual(
    statusUi.filterProjects(projects, { filter: statusUi.FILTERS.ALL, query: 'example/agent' }).map((p) => p.id),
    ['github']
  );
});

test('search matches a real name and branch, never the placeholder label of a project without one', () => {
  const none = { id: 'none', name: 'Plain', path: 'C:\\work\\plain' };
  const detached = { id: 'detached', name: 'Pinned', path: 'C:\\work\\pinned', git: { detached: true } };
  assert.equal(statusUi.normalize(none).branchLabel, 'Branch unavailable');
  for (const query of ['branch', 'unavailable', 'detached', 'head']) {
    assert.equal(statusUi.matchesSearch(none, query), false, query);
    assert.equal(statusUi.matchesSearch(detached, query), false, query);
  }
  assert.equal(statusUi.matchesSearch({ ...detached, git: { detached: true, branch: 'fix/head' } }, 'fix/head'), true);
  const nameless = { id: 'nameless', path: 'C:\\work\\x' };
  assert.equal(statusUi.normalize(nameless).projectName, 'Unnamed project');
  assert.equal(statusUi.matchesSearch(nameless, 'unnamed'), false);
  assert.equal(statusUi.matchesSearch(none, 'plain'), true);
  assert.deepEqual(statusUi.searchTexts(detached), ['Pinned', 'C:\\work\\pinned', '', '']);
  const full = { ...nameless, git: { branch: 'main' }, github: { nameWithOwner: 'acme/pin' } };
  assert.deepEqual(statusUi.searchTexts(full), ['', 'C:\\work\\x', 'main', 'acme/pin']);
  assert.deepEqual(statusUi.otherSearchTexts(full), ['C:\\work\\x', 'main', 'acme/pin'],
    'Go to and PROJECTS rank the name themselves and read these after it');
  assert.deepEqual(statusUi.otherSearchTexts(detached), ['C:\\work\\pinned', '', '']);
  assert.deepEqual(statusUi.otherSearchTexts(null), ['', '', '']);
});

test('search folds case letter by letter, as the app\'s own search does (search-core.js lowerOf)', () => {
  const izmir = { id: 'i', name: 'İzmir-tools', path: 'C:\\work\\izmir' };
  const greek = { id: 'g', name: 'Οδυσσέας', path: 'C:\\work\\greek' };
  assert.equal(statusUi.matchesSearch(izmir, 'izmir-t'), true, 'a plain i finds İ');
  assert.equal(statusUi.matchesSearch(izmir, 'İZMİR'), true);
  assert.equal(statusUi.matchesSearch(greek, 'ΟΔΥΣ'), true, 'capitals find the final sigma');
  assert.equal(statusUi.matchesSearch(greek, 'οδυσσέασ'), true);
  assert.deepEqual(statusUi.filterProjects([izmir, greek], { query: 'IZMIR' }).map((p) => p.id), ['i']);
});

test('reads the live renderer project shape with status nested under vcs', () => {
  const project = {
    id: 'nested', name: 'Nested Status', path: 'C:\\work\\nested',
    vcs: {
      git: { branch: 'feat/live-status', dirty: true, changedFiles: 2 },
      github: {
        nameWithOwner: 'example/nested', url: 'https://github.com/example/nested',
        state: 'ready', openPullRequests: 1,
      },
    },
  };

  const status = statusUi.normalize(project);
  assert.equal(status.projectId, 'nested');
  assert.equal(status.branch, 'feat/live-status');
  assert.equal(status.dirty, true);
  assert.equal(status.nameWithOwner, 'example/nested');
  assert.equal(status.openPullRequests, 1);
  assert.equal(statusUi.matchesFilter(project, statusUi.FILTERS.GITHUB), true);
  assert.equal(statusUi.matchesSearch(project, 'feat/live'), true);
});

// The card's rows as [label, value, the value's title, tone] and the directory markers' labels.
function shown(project) {
  const { fakeDocument, textOf, withClass } = require('./support/fake-dom');
  const document = fakeDocument();
  document.createElementNS = (namespace, tag) => document.createElement(tag);
  const details = statusUi.createDetails(project, { document });
  const rows = withClass(details, 'project-vcs-detail-row').map((row) => {
    const [value] = withClass(row, 'project-vcs-detail-value');
    return [textOf(withClass(row, 'project-vcs-detail-label')[0]), textOf(value), value.title,
      row.className.replace('project-vcs-detail-row', '').trim()];
  });
  const markers = withClass(statusUi.createMarkers(project, { document }), 'project-vcs-marker')
    .map((marker) => marker.getAttribute('aria-label'));
  const badges = withClass(details, 'project-vcs-connection').map(textOf);
  return { rows, badges, text: textOf(details), markers };
}

const ready = (git) => ({ id: 'p', name: 'P', vcs: { state: 'ready', git, github: null, errorCode: null } });

test('a status git could not be read for shows as unavailable: no "Clean", no count, no remote claim, on the card or the marker', () => {
  for (const errorCode of ['PROJECT_UNAVAILABLE', 'GIT_UNAVAILABLE', 'GIT_FAILED', 'TIMEOUT', 'OUTPUT_LIMIT']) {
    // A git or GitHub part left on an unavailable status is not read either.
    const leftover = [{ branch: 'main', dirty: true, changedFiles: 3 }, { nameWithOwner: 'acme/x', state: 'ready', openPullRequests: 2 }];
    for (const [git, github] of [[null, null], leftover]) {
      const project = { id: 'p', name: 'P', vcs: { state: 'unavailable', git, github, errorCode } };
      const { rows, badges, text, markers } = shown(project);
      assert.deepEqual(rows[1], ['WORKTREE', 'Status unavailable', 'Status unavailable', ''], errorCode);
      assert.equal(rows[0][1], 'Branch unavailable', errorCode);
      // The remote is unknown: no GITHUB or LOCAL ONLY badge, and pull requests are not fetched.
      assert.deepEqual(rows[2], ['PULL REQUESTS', 'Not fetched', 'Not fetched', ''], errorCode);
      assert.deepEqual(badges, [], errorCode);
      assert.doesNotMatch(text, /Clean|uncommitted|\d|LOCAL ONLY|No GitHub remote|acme/, errorCode);
      assert.deepEqual(markers, [], errorCode);
      assert.equal(statusUi.normalize(project).unavailable, true);
      // The status itself, given as it comes from the main process, reads the same.
      assert.equal(shown({ id: 'p', name: 'P', ...project.vcs }).rows[1][1], 'Status unavailable', errorCode);
    }
  }
});

test('a read status still shows "Clean" or its count, and a folder that is no repository reads as before', () => {
  const clean = shown(ready({ branch: 'main', dirty: false, changedFiles: 0 }));
  assert.deepEqual(clean.rows, [
    ['BRANCH', 'main', 'main', ''], ['WORKTREE', 'Clean', 'Clean', 'is-clean'],
    ['PULL REQUESTS', 'No GitHub remote', 'No GitHub remote', ''],
  ]);
  assert.deepEqual(clean.badges, ['LOCAL ONLY']);
  const remote = { nameWithOwner: 'acme/x', state: 'ready', openPullRequests: 2 };
  const hosted = shown({ id: 'p', name: 'P', vcs: { state: 'ready', git: { branch: 'main' }, github: remote, errorCode: null } });
  assert.deepEqual([hosted.badges, hosted.rows[2][1]], [['GITHUB'], '2 open']);
  const dirty = shown(ready({ branch: 'main', dirty: true, changedFiles: 2 }));
  assert.deepEqual(dirty.rows[1], ['WORKTREE', '2 uncommitted', '2 uncommitted', 'is-dirty']);
  assert.deepEqual(dirty.markers, ['2 uncommitted changes']);
  const none = { id: 'p', name: 'P', vcs: { state: 'unavailable', git: null, github: null, errorCode: 'NOT_REPOSITORY' } };
  assert.deepEqual(shown(none), shown({ id: 'p', name: 'P' }));
  assert.equal(statusUi.normalize(none).unavailable, false);
});

test('labels stale pull-request counts without discarding the last known value', () => {
  const status = statusUi.normalize({
    name: 'Stale',
    github: {
      nameWithOwner: 'example/stale', state: 'stale', openPullRequests: 5,
    },
  });

  assert.equal(statusUi.pullRequestLabel(status), '5 open · stale');
});
