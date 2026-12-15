'use strict';

// src/renderer/app/chrome-hud.js: a click on the desktop notification main raised for an agent that
// needs you (src/main/attention-notifier.js brings the window forward; app/store.js passes the click
// on). The page follows that agent and asks for its terminal the way a Needs you row and Shift N do
// (A.openShipTerminal).

const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND, TERMINAL_FAILED: FAILED } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');

/** A click on Claude-3's notification, on a page showing project q, and the order things happened in (a
 * window focus from the page would show as 'focus': main brings the window forward, not the page). */
function clicked({ ships = [agent('Claude-3', 'p')], more = {} } = {}) {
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

test('notification: a click follows its agent, then asks for that agent\'s terminal', async () => {
  const page = clicked();
  const done = page.click();
  await turns();
  assert.deepEqual([page.order, page.asked.map((a) => a.id), page.state.agentFocus.shipId],
    [['follow', 'ask'], ['Claude-3'], 'Claude-3']);
  page.asked[0].held.resolve({ ok: true });
  await done;
  assert.deepEqual([page.cockpit(), page.toasts], ['Terminal opened', []]);
});

test('notification: a click while the app already follows its agent does not leave the cockpit', async () => {
  const page = clicked({ more: { state: { agentFocus: { shipId: 'Claude-3' } } } });
  page.click();
  await turns();
  assert.deepEqual([page.order, page.state.agentFocus.shipId], [['ask'], 'Claude-3']);
});

test('notification: a click after its agent left follows nothing, asks nothing, and a toast names it', async () => {
  const page = clicked();
  page.state.store.ships.delete('Claude-3');
  await page.click();
  assert.deepEqual([page.order, page.toasts], [[], ['Claude-3 · This project or agent is unavailable.']]);
});

test('notification: a click whose agent\'s ID now names another agent follows nothing, asks nothing, and a toast names it', async () => {
  const page = clicked({ ships: [{ ...agent('Claude-3', 'p'), name: 'Claude-7' }] });
  const requested = [];
  page.app.requestProjectTerminal = (...args) => { requested.push(args); return Promise.resolve({ ok: true }); };
  await page.click();
  assert.deepEqual([page.order, requested, page.toasts], [[], [], ['Claude-3 · This project or agent is unavailable.']]);
});

test('notification: an ID that passes to another agent while the follow opens asks for no terminal', async () => {
  const page = clicked({ more: { app: { async enterAgentFocus(id) {
    page.state.store.ships.set(id, { ...agent(id, 'p'), name: 'Claude-7' });
  } } } });
  await page.click();
  assert.deepEqual([page.order, page.toasts], [['follow'], ['Claude-3 · This project or agent is unavailable.']]);
});

test('openShipTerminal: an agent whose ID now names another agent is not found, and no terminal is asked for', async () => {
  const page = needsYouPage({ ships: [{ ...agent('Claude-3', 'p'), name: 'Claude-7' }], view: 'system', projectId: 'q' });
  await page.app.openShipTerminal({ id: 'Claude-3', name: 'Claude-3' }, 'toast');
  assert.deepEqual([page.asked, page.toasts], [[], ['Claude-3 · This project or agent is unavailable.']]);
});

test('notification: a click in history follows nothing and asks nothing; a toast says why, also for an agent history lacks', async () => {
  for (const ships of [[agent('Claude-3', 'p')], []]) {
    const page = clicked({ ships });
    page.state.playback.mode = 'replay';
    await page.click();
    assert.deepEqual([page.order, page.toasts], [[], ['Claude-3 · Return to LIVE to open a terminal.']], String(ships.length));
  }
});

test('notification: a click under a modal dialog opens no cockpit under it, still asks, and a failure waits for it to close', async () => {
  const page = clicked();
  const dialog = page.document.body.appendChild(page.document.createElement('dialog'));
  dialog.showModal(); // Settings, say
  const done = page.click();
  await turns();
  assert.deepEqual([page.order, page.state.agentFocus.shipId], [['ask'], null]);
  page.asked[0].held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' });
  await done;
  assert.deepEqual(page.toasts, []);
  dialog.close();
  page.document.runTasks();
  assert.deepEqual(page.toasts, ['Claude-3 · ' + NOT_FOUND]);
});

test('notification: a click while a follow of another agent is still opening does nothing', async () => {
  const page = clicked({ more: { state: { agentFocus: { shipId: null, pendingShipId: 'Codex-1' } } } });
  page.click();
  await turns();
  assert.deepEqual([page.order, page.toasts], [[], []]);
});

test('notification: a click while its own agent\'s follow is opening asks for the terminal without a second follow', async () => {
  const page = clicked({ more: { state: { agentFocus: { shipId: null, pendingShipId: 'Claude-3' } } } });
  page.click();
  await turns();
  assert.deepEqual(page.order, ['ask']);
});

test('notification: a click while another terminal request is out asks nothing more, and that request still lands', async () => {
  const page = clicked({ ships: [agent('Claude-3', 'p'), agent('Codex-1', 'q')] });
  const card = page.app.requestProjectTerminal('q');
  await page.click();
  assert.deepEqual([page.asked.map((a) => a.id), page.toasts], [['q'], ['Claude-3 · A terminal request is already in progress.']]);
  page.asked[0].held.resolve({ ok: true });
  assert.deepEqual(await card, { ok: true, code: null });
});

test('notification: a follow that throws still asks for the terminal, then passes its error on', async () => {
  const page = clicked({ more: { app: { async enterAgentFocus() { throw new Error('no scene'); } } } });
  const done = page.click();
  await turns();
  assert.deepEqual(page.asked.map((a) => a.id), ['Claude-3']);
  page.asked[0].held.resolve({ ok: true });
  await assert.rejects(done, /no scene/);
  assert.deepEqual(page.toasts, []);
});

// How main's answer goes wrong, and what the viewer is told.
const FAILURES = [
  { how: 'a refusal', answer: (held) => held.resolve({ ok: false, code: 'TERMINAL_NOT_FOUND' }), text: NOT_FOUND },
  { how: 'a terminal request that throws', answer: (held) => held.reject(new Error('main is away')), text: FAILED },
];

for (const { how, answer, text } of FAILURES) {
  /** What the cockpit and the toasts say after the click's request failed. */
  const told = async (page) => {
    const done = page.click();
    await turns();
    answer(page.asked[0].held);
    await done;
    return [page.cockpit(), page.toasts];
  };

  test(`notification: ${how} under the cockpit the click opened is told there, once`, async () => {
    assert.deepEqual(await told(clicked()), [text, []]);
  });

  test(`notification: ${how} with no cockpit on screen is a toast that names the agent`, async () => {
    assert.deepEqual(await told(clicked({ more: NO_COCKPIT })), ['', ['Claude-3 · ' + text]]);
  });
}
