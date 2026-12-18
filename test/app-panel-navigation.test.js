'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/renderer/panel-layout');
const { page } = require('./support/expand-page');
const { runRenderer } = require('./support/renderer-source');

// The real panels, shortcuts and expansion controls from the split layout, plus the icon rail.
function setup(saved, mode) {
  const fixture = page();
  const { AUR, app, document, S } = fixture;
  const { PANEL_LAUNCH_STORAGE_KEY: launch, PANEL_NAVIGATION_STORAGE_KEY: preference } = app.const;
  const storage = new Map([[launch, saved], [preference, mode]]);
  AUR.storedJson = (key, fallback) => storage.get(key) ?? fallback;
  AUR.storeJson = (key, value) => storage.set(key, value);
  const rail = document.body.appendChild(document.createElement('nav'));
  rail.id = 'panel-navigation';
  document.body.appendChild(document.createElement('button')).id = 'panels-toggle';
  const window = { AUR, AUR_PANEL_LAYOUT: L };
  runRenderer('app/panels/navigation.js', { window, document });
  runRenderer('app/panels/launch.js', { window, document });
  // page() already wired expansion and feed, and omits the menu and size controls.
  Object.assign(app, { wireExpand() {}, wireFeed() {}, wirePanelsMenu() {}, wirePanelSizes() {}, wirePanelLook() {} });
  app.wirePanels();
  S.booting = false;
  const icon = (key) => rail.children.find((button) => button.dataset.panel === key);
  return { ...fixture, nav: app.panelNav, icon, preference: () => storage.get(preference) };
}

test('opening another drawer retires the old selection, and Escape returns focus to its icon', () => {
  const { icon, panelOf, document, press, nav } = setup();
  assert.equal(icon('timeline'), undefined);
  assert.equal(nav.current, null);
  icon('agents').fire('click', { detail: 1 });
  assert.equal(icon('agents').getAttribute('aria-expanded'), 'true');
  assert.equal(icon('agents').getAttribute('aria-controls'), panelOf('agents').id);
  press('t');
  assert.equal(icon('agents').getAttribute('aria-expanded'), 'false');
  assert.equal(panelOf('agents').classList.contains('is-current-panel'), false);
  assert.equal(panelOf('tasks').classList.contains('is-current-panel'), true);
  assert.equal(document.activeElement.id, panelOf('tasks').id);
  press('Escape');
  assert.equal(document.activeElement.dataset.panel, 'tasks');
  assert.equal(nav.current, null);
  assert.equal(panelOf('tasks').classList.contains('is-current-panel'), false);
});

test('hiding the icon rail returns keyboard focus to the control that can show it again', () => {
  const { press, document, icon } = setup();
  press('f');
  press('[');
  assert.equal(document.activeElement.id, 'panels-toggle');
  press(']');
  icon('log').focus();
  press('[');
  assert.equal(document.activeElement.id, 'panels-toggle');
});

test('expanding the feed by shortcut moves focus out of the previous drawer', () => {
  const { press, panelOf, document } = setup();
  press('f');
  press('E', { shiftKey: true });
  assert.equal(document.activeElement, panelOf('feed'));
});

test('panel keys dismiss the panels menu before transferring focus to the drawer', () => {
  const { app, nav, press, S, document, panelOf } = setup();
  const menuButton = document.body.appendChild(document.createElement('button'));
  let open = true;
  app.closePanelsMenu = (refocus) => {
    if (!open) return false;
    open = false;
    if (refocus) menuButton.focus();
    return true;
  };
  press('f');
  assert.deepEqual([open, nav.current], [false, 'agents']);
  assert.equal(document.activeElement, panelOf('agents'));
  press('Escape');
  assert.equal(nav.current, null);
  S.current.view = 'universe';
  open = true;
  press('t');
  assert.equal(document.activeElement, menuButton, 'an unavailable drawer leaves focus at the menu button');
});

test('Escape puts back and closes the drawer before leaving a surface, except during inspection', () => {
  const { app, nav, press, S } = setup();
  let exits = 0;
  app.viewOverlayOpen = () => false;
  S.activeView.leaveSurface = () => { exits++; };
  press('E', { shiftKey: true });
  press('Escape');
  assert.deepEqual([exits, S.panels.expanded, nav.current], [0, null, 'feed']);
  press('Escape');
  assert.deepEqual([exits, nav.current], [0, null]);
  press('Escape');
  assert.equal(exits, 1);
  press('f');
  S.activeView.inspectingBuild = true;
  press('Escape');
  assert.deepEqual([exits, nav.current], [2, 'agents']);
});

test('only visible galaxy rows need refreshing on ship and build events', () => {
  const { app, AUR, nav } = setup();
  runRenderer('app/chrome-queue.js', { window: { AUR } });
  let draws = 0;
  app.renderGalaxies = () => { draws++; };
  const refreshes = (type) => Boolean(app.chromeMaskFor({ type }) & app.const.CHROME.GALAXIES);
  const activity = ['ship-spawned', 'ship-updated', 'ship-departed', 'build'];
  assert.ok(activity.every((type) => !refreshes(type)));
  assert.ok(['project-added', 'project-updated'].every(refreshes));
  nav.open('galaxies');
  assert.equal(draws, 1);
  assert.ok(activity.every(refreshes));
  nav.setEnabled(false);
  assert.ok(activity.every(refreshes));
});

test('hidden panels can be recalled by key, with expansion dismissed before the drawer', () => {
  const { app, S, nav, press, icon } = setup();
  app.togglePanelHidden('feed');
  assert.equal(icon('feed').hidden, true);
  press('[');
  assert.equal(nav.visible, false);
  press('E', { shiftKey: true });
  assert.deepEqual([nav.visible, icon('feed').hidden, nav.current, S.panels.expanded], [true, false, 'feed', 'feed']);
  press('Escape');
  assert.deepEqual([nav.current, S.panels.expanded], ['feed', null]);
  app.togglePanelHidden('feed');
  assert.equal(nav.current, null);
  press('e');
  assert.equal(nav.current, 'feed');
  icon('feed').fire('click');
  assert.equal(nav.current, null);
});

test('view changes and resolved alerts remove unavailable controls and their open drawers', () => {
  const { S, nav, icon, panelOf, press } = setup();
  press('t');
  S.current.view = 'universe';
  nav.refresh();
  assert.deepEqual([nav.current, icon('tasks').hidden, icon('log').hidden, icon('agents').hidden], [null, true, true, false]);
  press('t');
  assert.equal(nav.current, null);
  nav.setCount('needs-you', 2);
  assert.equal(icon('needs-you').getAttribute('aria-label'), 'Needs you, 2');
  icon('needs-you').fire('click');
  assert.equal(nav.current, 'needs-you');
  panelOf('needs-you').classList.add('hidden');
  nav.setCount('needs-you', 0);
  assert.deepEqual([nav.current, icon('needs-you').hidden], [null, true]);
});

test('only the old default layout gains icons on upgrade, and split panels remain selectable', () => {
  const { app, icon, nav, preference, press } = setup(L.defaults());
  assert.deepEqual([nav.enabled, icon('summary').hidden, icon('galaxies').hidden], [true, false, false]);
  press('f');
  assert.equal(nav.current, 'agents');
  nav.setEnabled(false);
  assert.deepEqual([preference(), nav.visible, nav.current], [false, false, null]);
  press('f');
  assert.equal(app.panelState('agents'), 'hidden');
  app.toggleAllRails();
  nav.setEnabled(true);
  assert.ok(L.RAILS.every(({ module }) => !app.state.modules.collapsed.has(module)));
  const custom = { ...L.defaults(), feed: 'hidden' };
  assert.deepEqual(setup(custom).app.launchLayout(), custom);
  assert.deepEqual(setup(L.defaults(), true).app.launchLayout(), L.defaults());
  assert.equal(setup(L.defaults(), false).nav.enabled, false);
});
