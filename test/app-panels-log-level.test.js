'use strict';

// src/renderer/app/panels/log-level.js: Settings > Ship's log, the log's recording level as main
// keeps it (AU.trailSettings). The choice shown is main's, asked as Settings opens, and none while
// main has not said; one main could not save says so. The pane keeps no titles: main sends them.

const test = require('node:test');
const assert = require('node:assert/strict');
const { appLayer, logsOf, readRenderer, runApp, turns } = require('./support/renderer-source');
const { fakeDocument } = require('./support/fake-dom');

const IDS = ['log-level-1', 'log-level-2', 'log-level-status', 'settings-dialog'];

// The pane over a bridge whose answers `answer(change)` gives; every call's change is kept.
function loadPane(answer) {
  const document = fakeDocument(IDS);
  const app = appLayer();
  let drawn = 0;
  app.renderShipLog = () => { drawn++; };
  const calls = [];
  const window = { AU: { trailSettings: (...args) => { calls.push(args); return answer(...args); } } };
  const AUR = runApp(['app/panels/log-level.js'], app, { document, window });
  const logs = logsOf({ AUR });
  app.wireLogLevel();
  const $ = (id) => document.getElementById(id);
  const checked = () => [$('log-level-1').checked, $('log-level-2').checked];
  const choose = (level) => {
    $(`log-level-${level}`).checked = true;
    $(`log-level-${level}`).fire('change');
  };
  return { app, S: app.state, $, calls, checked, choose, logs, drawn: () => drawn };
}

test('log level: the choice shown is the level main holds; with no answer, none, and either can still be chosen', async () => {
  const two = loadPane(async () => ({ ok: true, level: 2 }));
  assert.deepEqual(two.checked(), [false, false], 'none until main answers');
  await turns();
  assert.deepEqual([two.checked(), two.calls], [[false, true], [[]]], 'asked with no change');
  for (const answer of [async () => { throw new Error('no main'); }, async () => null, async () => ({ ok: true, level: 3 }), async () => ({ ok: false, code: 'UNAVAILABLE' })]) {
    const pane = loadPane(answer);
    await turns();
    assert.deepEqual(pane.checked(), [false, false]);
  }
  // Main holds level 2 and its first answer was lost: level 1 is still one click away.
  let lost = true;
  const pane = loadPane(async (change) => {
    if (lost) { lost = false; throw new Error('no main'); }
    return { ok: true, level: change ? change.level : 2 };
  });
  await turns();
  pane.choose(1);
  await turns();
  assert.deepEqual([pane.calls, pane.checked(), pane.$('log-level-status').textContent], [[[], [{ level: 1 }]], [true, false], '']);
});

test('log level: Settings opened again asks main for the level it holds now', async () => {
  let held = 1;
  const pane = loadPane(async () => ({ ok: true, level: held }));
  await turns();
  assert.deepEqual(pane.checked(), [true, false]);
  held = 2;
  await pane.app.syncLogLevel();
  assert.deepEqual([pane.checked(), pane.calls], [[false, true], [[], []]]);
});

test('log level: a choice is saved through main, the choices held still until it answers', async () => {
  let release;
  const pane = loadPane((change) => (change ? new Promise((resolve) => { release = resolve; }) : Promise.resolve({ ok: true, level: 1 })));
  await turns();
  pane.choose(2);
  const held = () => [1, 2].map((n) => [pane.$(`log-level-${n}`).getAttribute('aria-disabled'), Boolean(pane.$(`log-level-${n}`).disabled)]);
  // Never disabled, which would drop the keyboard's place in the dialog.
  assert.deepEqual(held(), [['true', false], ['true', false]]);
  pane.choose(1);
  assert.deepEqual(pane.calls, [[], [{ level: 2 }]], 'nothing more is asked while a save is out');
  assert.deepEqual(pane.checked(), [true, false], 'and the choice before stays shown');
  release({ ok: true, level: 2 });
  await turns();
  assert.deepEqual([pane.checked(), held(), pane.$('log-level-status').textContent], [[false, true], [[null, false], [null, false]], '']);
});

test('log level: a choice main could not save says so, and the one before stays chosen', async () => {
  for (const answer of [{ ok: false, code: 'WRITE_FAILED' }, null, { ok: true }]) {
    const pane = loadPane(async (change) => (change ? answer : { ok: true, level: 1 }));
    await turns();
    pane.choose(2);
    await turns();
    const status = pane.$('log-level-status');
    assert.deepEqual([pane.checked(), status.textContent, status.classList.contains('error')],
      [[true, false], "The ship's log setting could not be saved. Nothing changed.", true], JSON.stringify(answer));
  }
  // The next save that works clears the line.
  let saves = 0;
  const again = loadPane(async (change) => (!change ? { ok: true, level: 1 } : ++saves === 1 ? { ok: false, code: 'WRITE_FAILED' } : { ok: true, level: 2 }));
  await turns();
  again.choose(2);
  await turns();
  again.choose(2);
  await turns();
  assert.deepEqual([again.checked(), again.$('log-level-status').textContent, again.$('log-level-status').classList.contains('error')],
    [[false, true], '', false]);
  const thrown = loadPane(async (change) => { if (change) throw new Error('bridge gone'); return { ok: true, level: 1 }; });
  await turns();
  thrown.choose(2);
  await turns();
  assert.deepEqual([thrown.checked(), thrown.logs], [[true, false], ['trailSettings err']]);
});

test('log level: a move to level 1 main could not save is shown as held, with what that means; Settings closed takes the message away', async () => {
  // Main holds level 1 all the same (src/main/trail/settings.js): the pane asks what it holds.
  let held = 2;
  const pane = loadPane(async (change) => {
    if (!change) return { ok: true, level: held };
    held = 1;
    return { ok: false, code: 'WRITE_FAILED' };
  });
  await turns();
  pane.choose(1);
  await turns();
  const status = pane.$('log-level-status');
  assert.deepEqual(pane.calls, [[], [{ level: 1 }], []]);
  assert.deepEqual([pane.checked(), status.classList.contains('error')], [[true, false], true]);
  assert.match(status.textContent, /^The ship's log records signals only now, but the choice could not be saved/);
  assert.deepEqual([pane.$('log-level-1').hasAttribute('aria-disabled'), pane.$('log-level-2').hasAttribute('aria-disabled')], [false, false]);
  pane.$('settings-dialog').fire('close');
  assert.deepEqual([status.textContent, status.classList.contains('error')], ['', false]);
});

test('log level: the pane holds no titles and draws no list: main sends each session a change of level retitles', async () => {
  const pane = loadPane(async (change) => (change ? { ok: true, level: change.level } : { ok: true, level: 2 }));
  await turns();
  const log = pane.S.shipLog;
  log.trail = { rev: 3, total: 1, sessions: [{ id: 'a', title: 'Add a CSV export' }] };
  pane.choose(1);
  await turns();
  assert.deepEqual([log.trail.sessions[0].title, pane.drawn(), pane.checked()], ['Add a CSV export', 0, [true, false]]);
});

test('log level: every word on the pane is set as text', () => {
  assert.doesNotMatch(readRenderer('app/panels/log-level.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('log level: in history, where main sends no trail event, a change of level has the log read again', async () => {
  const pane = loadPane(async (change) => (change ? { ok: true, level: change.level } : { ok: true, level: 2 }));
  let reloads = 0;
  pane.app.reloadShipLog = async () => { reloads++; };
  await turns();
  pane.choose(1);
  await turns();
  assert.equal(reloads, 0, 'LIVE: main sends the sessions it changed');
  pane.S.playback.mode = 'replay';
  pane.choose(2);
  await turns();
  assert.deepEqual([reloads, pane.checked()], [1, [false, true]]);
  // A choice that changed no level reads nothing.
  const failing = loadPane(async (change) => (change ? { ok: false, code: 'WRITE_FAILED' } : { ok: true, level: 1 }));
  failing.app.reloadShipLog = async () => { reloads++; };
  failing.S.playback.mode = 'replay';
  await turns();
  failing.choose(2);
  await turns();
  assert.equal(reloads, 1);
});

test('log level: a save that failed, with no word from main of the level it holds, claims nothing and shows no choice', async () => {
  let asked = 0;
  // Main took the move to level 1, could not save it, and then could not be asked.
  const pane = loadPane(async (change) => {
    if (change) return { ok: false, code: 'WRITE_FAILED' };
    if (asked++ === 0) return { ok: true, level: 2 };
    throw new Error('no main');
  });
  await turns();
  pane.choose(1);
  await turns();
  const said = pane.$('log-level-status').textContent;
  assert.match(said, /is not known yet\. Choose again in a moment\.$/);
  assert.doesNotMatch(said, /Open Settings/, 'Settings opened again would show no choice either');
  assert.doesNotMatch(said, /Nothing changed/);
  assert.deepEqual(pane.checked(), [false, false]);
});

test('log level: a move to level 2 that failed while main already held 2 is not called a move to signals only', async () => {
  let lost = true;
  const pane = loadPane(async (change) => {
    if (change) return { ok: false, code: 'WRITE_FAILED' };
    if (lost) { lost = false; return null; }
    return { ok: true, level: 2 };
  });
  await turns();
  pane.choose(2);
  await turns();
  assert.deepEqual([pane.checked(), pane.$('log-level-status').textContent], [[false, true], "The ship's log setting could not be saved. Nothing changed."]);
});

test('log level: the choices held still look it: the style keys on aria-disabled, which the pane sets', () => {
  const css = readRenderer('styles/settings.css');
  assert.match(css, /\.log-level:has\(input\[aria-disabled="true"\]\) \{[^}]*opacity/);
  assert.doesNotMatch(css, /\.log-level[^{]*:disabled/);
});
