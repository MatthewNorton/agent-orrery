'use strict';

// src/renderer/app/settings-tabs.js: Settings in tabs. A click or a key chooses a tab and shows its
// pane; the keys step only onto tabs the page shows (the web demo hides some with CSS).

const test = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./support/renderer-source');

const KEYS = ['graphics', 'panels', 'keys', 'projects', 'backup', 'log'];

// A tab as the page has it: rendered (an offset parent) unless hidden.
function tab(key, state) {
  const attributes = new Map([['aria-controls', `pane-${key}`], ['aria-selected', 'false']]);
  const listeners = new Map();
  return {
    key, dataset: { tab: key }, tabIndex: -1, offsetParent: {},
    setAttribute: (name, value) => attributes.set(name, String(value)),
    getAttribute: (name) => attributes.get(name) ?? null,
    addEventListener: (type, fn) => listeners.set(type, fn),
    focus() { state.focused = key; },
    click: () => listeners.get('click')(),
    // Whether the key was taken (its default prevented).
    press(pressed) {
      let taken = false;
      listeners.get('keydown')({ key: pressed, preventDefault: () => { taken = true; } });
      return taken;
    },
  };
}

function loadTabs() {
  const state = { focused: null };
  const tabs = KEYS.map((key) => tab(key, state));
  const panes = new Map(KEYS.map((key) => [`pane-${key}`, { hidden: true }]));
  const document = {
    querySelectorAll: (selector) => (selector === '#settings-tabs [role="tab"]' ? tabs : []),
    getElementById: (id) => panes.get(id) || null,
  };
  const app = {};
  runApp(['app/settings-tabs.js'], app, { document });
  app.wireSettingsTabs();
  app.showSettingsTab('graphics');
  const by = (key) => tabs.find((each) => each.key === key);
  const chosen = () => tabs.filter((each) => each.getAttribute('aria-selected') === 'true').map((each) => each.key);
  const shown = () => KEYS.filter((key) => !panes.get(`pane-${key}`).hidden);
  return { app, by, chosen, shown, state };
}

test('settings tabs: a click or a key chooses one tab, shows its pane alone, and the keys wrap', () => {
  const { by, chosen, shown, state } = loadTabs();
  assert.deepEqual([chosen(), shown(), by('graphics').tabIndex, by('panels').tabIndex], [['graphics'], ['graphics'], 0, -1]);
  by('keys').click();
  assert.deepEqual([chosen(), shown(), state.focused], [['keys'], ['keys'], null], 'a click moves no focus');
  for (const [from, key, to] of [['keys', 'ArrowRight', 'projects'], ['projects', 'ArrowLeft', 'keys'], ['keys', 'End', 'log'],
    ['log', 'ArrowRight', 'graphics'], ['graphics', 'ArrowLeft', 'log'], ['log', 'Home', 'graphics']]) {
    assert.equal(by(from).press(key), true);
    assert.deepEqual([chosen(), shown(), state.focused], [[to], [to], to], `${key} from ${from}`);
  }
  assert.equal(by('graphics').press('a'), false, 'another key is left alone');
  assert.deepEqual(chosen(), ['graphics']);
});

test('settings tabs: the keys step over a tab the page does not show; opening on one by name still works', () => {
  const { app, by, chosen, shown, state } = loadTabs();
  // As the web demo hides them: not rendered.
  for (const key of ['projects', 'backup', 'log']) by(key).offsetParent = null;
  for (const [from, key, to] of [['graphics', 'End', 'keys'], ['keys', 'ArrowRight', 'graphics'], ['graphics', 'ArrowLeft', 'keys'], ['keys', 'Home', 'graphics']]) {
    assert.equal(by(from).press(key), true);
    assert.deepEqual([chosen(), shown(), state.focused], [[to], [to], to], `${key} from ${from}`);
  }
  // Settings closed, no tab is rendered: the app still opens it on a tab by name.
  for (const key of KEYS) by(key).offsetParent = null;
  app.showSettingsTab('projects');
  assert.deepEqual([chosen(), shown()], [['projects'], ['projects']]);
});
