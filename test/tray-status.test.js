'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { countAgents, statusLine, tooltipText, trayMenuTemplate } = require('../src/main/tray/status');
const { needsYou } = require('../src/main/shared/needs-you');

test('every ship runs; only a question or a permission needs you', () => {
  const ships = [
    { attention: null }, { attention: 'question' }, { attention: 'permission' },
    { attention: 'stalled' }, { attention: 'done' }, {},
  ];
  assert.deepEqual(countAgents(ships), { running: 6, needsYou: 2 });
  assert.deepEqual(countAgents([]), { running: 0, needsYou: 0 });
  assert.deepEqual(countAgents(new Map([['a', { attention: 'question' }]]).values()), { running: 1, needsYou: 1 });
});

test('the tray counts as needing you exactly the agents the desktop notification is for', () => {
  for (const attention of ['question', 'permission', 'stalled', 'done', null, undefined]) {
    assert.equal(countAgents([{ attention }]).needsYou, needsYou(attention) ? 1 : 0, String(attention));
  }
});

test('the status line counts in words, singular and plural', () => {
  assert.equal(statusLine({ running: 0, needsYou: 0 }), 'No agents running');
  assert.equal(statusLine({ running: 1, needsYou: 0 }), '1 agent running');
  assert.equal(statusLine({ running: 3, needsYou: 1 }), '3 agents running · 1 needs you');
  assert.equal(statusLine({ running: 3, needsYou: 2 }), '3 agents running · 2 need you');
  assert.equal(tooltipText({ running: 2, needsYou: 0 }), 'Agent Orrery: 2 agents running');
});

test('the menu: a disabled status line, open, the two choices and quit', () => {
  const calls = [];
  const template = trayMenuTemplate({
    counts: { running: 2, needsYou: 1 },
    settings: { keepRunning: true, notify: false },
    open: () => calls.push('open'),
    setSetting: (name, on) => calls.push([name, on]),
    quit: () => calls.push('quit'),
  });
  const items = template.filter((item) => item.type !== 'separator');
  assert.deepEqual(items.map((item) => item.label), [
    '2 agents running · 1 needs you', 'Open Agent Orrery', 'Keep running when the window is closed',
    'Notify me when an agent needs you', 'Quit',
  ]);
  assert.equal(items[0].enabled, false);
  assert.deepEqual(items.slice(2, 4).map((item) => [item.type, item.checked]), [['checkbox', true], ['checkbox', false]]);
  items[1].click();
  items[2].click({ checked: false });
  items[2].click(undefined);
  items[3].click({ checked: true });
  items[4].click();
  assert.deepEqual(calls, ['open', ['keepRunning', false], ['keepRunning', false], ['notify', true], 'quit']);
});

test('with no choices to offer, the menu is the status line, Open and Quit', () => {
  const template = trayMenuTemplate({
    counts: { running: 0, needsYou: 0 }, settings: null, open() {}, setSetting() {}, quit() {},
  });
  assert.deepEqual(template.map((item) => item.label ?? item.type),
    ['No agents running', 'separator', 'Open Agent Orrery', 'separator', 'Quit']);
});
