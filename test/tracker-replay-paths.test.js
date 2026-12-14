'use strict';

// Feeds Claude transcripts to the live Tracker (src/main/tracker.js) and to the history
// ReplaySource: a project's path is the one its key names (path-rule.js keyedProjectPath).
// "agree:" as in tracker-replay-parity.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { SEC, T0, appendJsonl, createWorld, claude } = require('./support/transcripts');

// One transcript per cwd, each in its own slug folder a second after the last; live scans after
// each. Answers the live projects after each scan and the history projects at the end, as
// [id, path] pairs.
async function runSlugs(t, cwds) {
  const world = createWorld(t);
  const live = world.live();
  const seen = [];
  cwds.forEach((cwd, i) => {
    world.clock.set(T0 + i * SEC);
    appendJsonl(world.claudeFile(`slug-${i}`), [claude.prompt(cwd, T0 + i * SEC)], T0 + i * SEC);
    live.tracker.scan(i === 0);
    live.tracker.pollFiles();
    seen.push(live.tracker.snapshot().projects.map((p) => [p.id, p.path]));
  });
  const replay = world.replay();
  await replay.source.index();
  await replay.source.seek(T0);
  await replay.source.advanceTo(T0 + cwds.length * SEC);
  return { seen, history: replay.source.snapshot().projects.map((p) => [p.id, p.path]) };
}

test('agree: a Claude cwd with a trailing space never moves a known project to its sibling folder', async (t) => {
  const { seen, history } = await runSlugs(t, ['/srv/proj', '/srv/proj ']);
  assert.deepEqual(seen, [[['slug-0', '/srv/proj']], [['slug-0', '/srv/proj']]]);
  assert.deepEqual(history, [['slug-0', '/srv/proj']]);
});

test('agree: a project from a Claude cwd with whitespace around it is made at the trimmed path', async (t) => {
  const { seen, history } = await runSlugs(t, ['  /srv/new  ']);
  assert.deepEqual([seen.at(-1), history], [[['slug-0', '/srv/new']], [['slug-0', '/srv/new']]]);
});

test('agree: a drive path ending in a space is the folder Win32 reads, so it names the known project', async (t) => {
  const { seen, history } = await runSlugs(t, ['C:\\work\\proj', 'C:\\work\\proj ']);
  assert.deepEqual([seen.at(-1), history], [[['slug-0', 'C:\\work\\proj']], [['slug-0', 'C:\\work\\proj']]]);
});

test('agree: a Claude cwd its key spells another way never re-points the known project', async (t) => {
  for (const [known, other] of [['C:\\work\\proj', 'C:/Work/Proj'], ['/srv/proj', '/srv//proj']]) {
    await t.test(other, async (st) => {
      const { seen, history } = await runSlugs(st, [known, other]);
      assert.deepEqual([seen.at(-1), history], [[['slug-0', known]], [['slug-0', known]]]);
    });
  }
});
