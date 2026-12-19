'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { createTrailLog } = require('../src/main/trail/log');
const { PANEL, panelId } = require('../src/main/trail/words');
const { edit, ref } = require('./support/trail');
const { T0 } = require('./support/transcripts');

function fixture() {
  let root = '/srv/code/orion';
  const log = createTrailLog({ dir: null, shipRecord: () => undefined, projectPath: () => root,
    forgotten: () => ({}), now: () => T0 });
  const { store } = log;
  const session = store.session(ref());
  store.enter(session, T0);
  return { log, store, session, move: (path) => { root = path; },
    read: () => log.orbitalHistory(session.project, panelId(session)) };
}

test('the timeline projects only recorded edits in one visible session, preserving folded count and time', () => {
  const { log, store, session, read } = fixture();
  const other = store.session(ref('s-2'));
  store.build(other, edit(T0, 'src/other.js'));
  store.build(session, edit(T0 + 1, 'src/a.js'));
  store.work(session, T0 + 2, 'Exploring');
  store.build(session, edit(T0 + 3, 'src/a.js'));
  store.build(session, edit(T0 + 4, '.claude/worktrees/old/docs/start.md'));
  store.build(session, edit(T0 + 5, '../refused'));
  const view = log.view(session.project, () => false);
  assert.equal(view.sessions[0].id, panelId(session));
  assert.equal('edits' in view.sessions[0], false);
  assert.deepEqual(read(), { cut: false, edits: [
    { ts: T0 + 1, until: T0 + 3, count: 2, key: 'src', bucket: 'src', file: 'src/a.js' },
    { ts: T0 + 4, until: T0 + 4, count: 1, key: 'docs', bucket: 'docs', file: 'docs/start.md' },
  ] });
  assert.equal(log.orbitalHistory('other', panelId(session)), null);
  assert.equal(log.orbitalHistory(session.project, session.session), null);
});

test('unavailable names stay anonymous and protected or forgotten projects refuse the request', () => {
  const { log, store, session, read, move } = fixture();
  store.build(session, { ...edit(T0, 'src/a'), file: null });
  store.build(session, edit(T0 + 1, 'src/' + 'a'.repeat(200)));
  store.build(session, edit(T0 + 2, 'src/unsafe\u202ename'));
  const { edits } = read();
  assert.deepEqual(edits.map((e) => e.file), [null, null, null]);
  assert.equal(edits[0].key, null);
  assert.equal(edits[0].bucket, 'Off the map');
  move(os.homedir());
  assert.equal(read(), null);
  move(null);
  assert.equal(read(), null);
  move('/srv/code/orion');
  log.forgetProjects([session.project]);
  assert.equal(read(), null);
});

test('each response is bounded before retention runs and only the current panel sessions qualify', () => {
  const { store, session, read } = fixture();
  const { perSession } = store.limits;
  for (let i = 0; i <= perSession; i++) store.build(session, edit(T0 + i, 'src/' + i));
  const snapshot = read();
  assert.equal(snapshot.cut, true);
  assert.equal(snapshot.edits.length, perSession);
  assert.equal(snapshot.edits[0].file, 'src/1');
  assert.equal(snapshot.edits.at(-1).file, 'src/' + perSession);
  store.retain();
  assert.equal(read().cut, true);
  for (let i = 0; i < PANEL.sessions; i++) store.enter(store.session(ref('later-' + i)), T0 + perSession + i + 1);
  assert.equal(read(), null);
});
