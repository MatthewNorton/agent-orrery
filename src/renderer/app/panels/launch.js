// @ts-check
// Settings › Panels › At launch: the layout every run starts from. A row per panel picks Open,
// Folded or Hidden; three actions keep the layout on screen now, apply this one to the window, or
// restore the defaults.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/launch.js');
  const OPTIONS = [['open', 'Open'], ['folded', 'Folded'], ['hidden', 'Hidden']];
  const ICON_OPTIONS = [['open', 'Show'], ['hidden', 'Hide']];
  /** @type {Map<string, (state: string) => void>} each row's choice buttons, by panel key */
  const presses = new Map();

  /** Marks each row's saved state and puts a note under the table. @param {string} [note] */
  A.renderLaunchLayout = function renderLaunchLayout(note = '') {
    const layout = A.launchLayout();
    for (const [key, press] of presses) press(layout[key]);
    const status = document.getElementById('panel-launch-status');
    if (status) status.textContent = note;
  };

  A.refreshLaunchRows = function refreshLaunchRows() {
    const table = document.getElementById('panel-launch');
    if (!table) return;
    AUR.clear(table);
    presses.clear();
    for (const group of A.panelNav.groups()) {
      table.appendChild(AUR.el('h4', 'panel-launch-group', group.label));
      for (const panel of group.panels) table.appendChild(row(panel));
    }
    A.renderLaunchLayout();
  };

  A.wireLaunchLayout = function wireLaunchLayout() {
    const current = document.getElementById('panel-launch-current');
    const apply = document.getElementById('panel-launch-apply');
    const reset = document.getElementById('panel-launch-defaults');
    if (!current || !apply || !reset) return;
    current.addEventListener('click', () => {
      A.saveLaunchLayout(A.currentPanelLayout());
      A.renderLaunchLayout('Saved. The next run starts with the layout you have now.');
    });
    apply.addEventListener('click', () => {
      A.applyPanelLayout(A.launchLayout());
      A.renderLaunchLayout('Applied to this window.');
    });
    reset.addEventListener('click', () => {
      A.saveLaunchLayout(A.defaultPanelLayout());
      A.renderLaunchLayout('Restored the default launch layout.');
    });
    A.refreshLaunchRows();
  };

  /**
   * A panel's row: its name and where it shows, its key, then Open, Folded or Hidden.
   * @param {{ key: string, name: string, where: string, rail: string, never: string, neverWhy?: string }} panel
   */
  function row(panel) {
    const el = AUR.el('div', 'panel-launch-row');
    const name = el.appendChild(AUR.el('div', 'panel-launch-name'));
    name.appendChild(AUR.el('span', 'panel-launch-title', panel.name));
    if (panel.where) name.appendChild(AUR.el('span', 'panel-launch-where', panel.where));
    el.append(A.keyChips(`panel-${panel.key}`) || '');
    const choice = el.appendChild(AUR.el('div', 'settings-choice panel-launch-choice'));
    choice.setAttribute('role', 'group');
    choice.setAttribute('aria-label', `${panel.name} at launch`);
    const icon = A.panelNav.enabled && panel.rail !== 'bottom';
    const pairs = (icon ? ICON_OPTIONS : OPTIONS).map(([state, text]) => {
      const button = choice.appendChild(AUR.button('settings-locate', text));
      button.disabled = panel.never === state;
      button.title = button.disabled ? panel.neverWhy || '' : `${text} at launch`;
      return [button, state];
    });
    const press = AUR.choiceButtons(pairs, (/** @type {string} */ state) => {
      A.saveLaunchLayout({ ...A.launchLayout(), [panel.key]: state });
      A.renderLaunchLayout();
    });
    presses.set(panel.key, (state) => press(icon && state === 'folded' ? 'open' : state));
    return el;
  }
})();
