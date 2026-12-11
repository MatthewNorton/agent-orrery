'use strict';

// src/renderer/app/chrome-hud.js: a click on the desktop notification an agent raises when it comes to
// need you (app/store.js wires it). It brings the app forward, follows that agent, and asks for its
// terminal the way a Needs you row and Shift N do (A.openShipTerminal).

const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');

const FAILED = 'Could not open the terminal. Try again.';
const cockpitOf = (page) => page.document.getElementById('agent-focus-action-status').textContent;

/** A click on Claude-3's notification, on a page showing project q, and the order things happened in. */
function clicked(ships = [agent('Claude-3', 'p')], more = {}) {
  const page = needsYouPage({ ships, view: 'system', projectId: 'q', more });
  const order = [];
  const focus = page.window.focus;
  page.window.focus = () => { order.push('focus'); focus(); };
  const follow = page.app.enterAgentFocus;
  page.app.enterAgentFocus = (id) => { order.push('follow'); return follow(id); };
  const openTerminal = page.AU.openTerminal;
  page.AU.openTerminal = (id) => { order.push('ask'); return openTerminal(id); };
  return { ...page, order, click: () => page.app.answerNeedsYouNotification({ id: 'Claude-3', name: 'Claude-3' }) };
}

/** A follow that opens no cockpit (the agent's system could not show it), as app/agent-focus.js may. */
const NO_COCKPIT = { app: { async enterAgentFocus() {} } };

test('notification: a click brings the app forward, follows its agent, then asks for that agent\'s terminal', async () => {
  const page = clicked();
  const done = page.click();
  await turns();
  assert.deepEqual([page.order, page.asked.map((a) => a.id), page.state.agentFocus.shipId],
    [['focus', 'follow', 'ask'], ['Claude-3'], 'Claude-3']);
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await done;
  assert.deepEqual([cockpitOf(page), page.toasts], [NOT_FOUND, []],
    'a failure is told once, in the cockpit the click opened, as for Shift N');
});

test('notification: a click while the app already follows its agent does not leave the cockpit', async () => {
  const page = clicked(undefined, { state: { agentFocus: { shipId: 'Claude-3' } } });
  page.click();
  await turns();
  assert.deepEqual([page.order, page.state.agentFocus.shipId], [['focus', 'ask'], 'Claude-3']);
});

test('notification: a click after its agent left follows nothing, asks nothing, and a toast names it', async () => {
  const page = clicked();
  page.state.store.ships.delete('Claude-3');
  await page.click();
  assert.deepEqual([page.order, page.toasts], [['focus'], ['Claude-3 · This project or agent is unavailable.']]);
});

test('notification: a click in history follows its agent and asks for no terminal; a toast says why', async () => {
  const page = clicked();
  page.state.playback.mode = 'replay';
  await page.click();
  assert.deepEqual([page.order, page.toasts], [['focus', 'follow'], ['Claude-3 · Return to LIVE to open a terminal.']]);
});

test('notification: a click while another terminal request is out asks nothing more, and that request still lands', async () => {
  const page = clicked([agent('Claude-3', 'p'), agent('Codex-1', 'q')]);
  const card = page.app.requestProjectTerminal('q');
  await page.click();
  assert.deepEqual([page.asked.map((a) => a.id), page.toasts], [['q'], ['Claude-3 · A terminal request is already in progress.']]);
  page.asked[0].held.resolve({ ok: true });
  assert.deepEqual(await card, { ok: true, code: null });
});

test('notification: a follow that throws still asks for the terminal, then passes its error on', async () => {
  const page = clicked(undefined, { app: { async enterAgentFocus() { throw new Error('no scene'); } } });
  const done = page.click();
  await turns();
  assert.deepEqual(page.asked.map((a) => a.id), ['Claude-3']);
  page.asked[0].held.resolve({ ok: true });
  await assert.rejects(done, /no scene/);
  assert.deepEqual(page.toasts, []);
});

test('notification: a refusal with no cockpit on screen is a toast that names the agent', async () => {
  const page = clicked(undefined, NO_COCKPIT);
  const done = page.click();
  await turns();
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await done;
  assert.deepEqual(page.toasts, ['Claude-3 · ' + NOT_FOUND]);
});

test('notification: a terminal request that throws with no cockpit on screen is a toast that names the agent', async () => {
  const page = clicked(undefined, NO_COCKPIT);
  const done = page.click();
  await turns();
  page.asked[0].held.reject(new Error('main is away'));
  await done;
  assert.deepEqual(page.toasts, ['Claude-3 · ' + FAILED]);
});

test('notification: a terminal request that throws under the cockpit the click opened is told there', async () => {
  const page = clicked();
  const done = page.click();
  await turns();
  page.asked[0].held.reject(new Error('main is away'));
  await done;
  assert.deepEqual([cockpitOf(page), page.toasts], [FAILED, []]);
});
