'use strict';

// src/renderer/app/chrome-hud.js: a click on the desktop notification an agent raises when it comes to
// need you (app/store.js wires it). It brings the app forward, follows that agent, and asks for its
// terminal the way a Needs you row and Shift N do (A.openShipTerminal).

const test = require('node:test');
const assert = require('node:assert/strict');
const { agent, needsYouPage, TERMINAL_NOT_FOUND: NOT_FOUND, TERMINAL_FAILED: FAILED } = require('./support/needs-you-page');
const { turns } = require('./support/renderer-source');

/** A click on Claude-3's notification, on a page showing project q, and the order things happened in. */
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

test('notification: a click brings the app forward, follows its agent, then asks for that agent\'s terminal', async () => {
  const page = clicked();
  const done = page.click();
  await turns();
  assert.deepEqual([page.order, page.asked.map((a) => a.id), page.state.agentFocus.shipId],
    [['focus', 'follow', 'ask'], ['Claude-3'], 'Claude-3']);
  page.asked[0].held.resolve({ ok: true });
  await done;
  assert.deepEqual([page.cockpit(), page.toasts], ['Terminal opened', []]);
});

test('notification: a click while the app already follows its agent does not leave the cockpit', async () => {
  const page = clicked({ more: { state: { agentFocus: { shipId: 'Claude-3' } } } });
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
