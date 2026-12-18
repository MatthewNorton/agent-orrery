// @ts-check
// The Settings dialog's Projects tab, its list of missing projects: a row per project with
// Locate, Forget and the last scan's matches, and a checkbox each that Forget selected acts on.
// app/project/settings.js owns the dialog and draws this list (A.renderMissingProjects).
'use strict';

/** @import { ProjectForgetManyResult } from '../../../types/contract' */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/project/missing.js');
  const S = A.state;
  // Each row's controls by project id, as the rows were last drawn: its checkbox, Locate and
  // Forget, and its scan matches' buttons by token. The rows are the missing projects.
  /** @type {Map<string, { box: HTMLInputElement, locate: HTMLButtonElement, forget: HTMLButtonElement, uses: Map<string, HTMLButtonElement> }>} */
  const rows = new Map();
  // Whether the rows were drawn with their controls off: a request out, or not LIVE.
  let blocked = true;

  // Called by A.wireProjectSettings once its own elements are found.
  A.wireMissingProjects = function wireMissingProjects() {
    const els = S.projectSettings.els;
    els.bulk = document.getElementById('settings-bulk');
    els.selectAll = document.getElementById('settings-select-all');
    els.forgetSelected = document.getElementById('settings-forget-selected');
    if (!els.bulk || !els.selectAll || !els.forgetSelected) return;
    AUR.listen(els.selectAll, 'change', () => selectAll(els.selectAll.checked));
    AUR.listen(els.forgetSelected, 'click', forgetSelected);
  };

  /**
   * A control of this list, for focus after a request (A.focusProjectSettingsControl): a row's
   * `locate`, `forget` or `candidate` (by token), the first row's without an id, the first scan
   * match (`first-candidate`).
   * @param {string} kind
   * @param {string} [projectId]
   * @param {string} [token]
   * @returns {HTMLElement | null}
   */
  A.missingProjectControl = function missingProjectControl(kind, projectId, token) {
    if (kind === 'first-candidate') {
      for (const row of rows.values()) for (const use of row.uses.values()) return use;
      return null;
    }
    const row = projectId ? rows.get(projectId) : rows.values().next().value;
    if (!row) return null;
    if (kind === 'candidate') return row.uses.get(token) || null;
    return kind === 'locate' ? row.locate : kind === 'forget' ? row.forget : null;
  };
  const control = A.missingProjectControl;

  // ---------- one project ----------
  async function locateProjectPath(projectId) {
    const result = await A.runSettingsRequest('Choose the project folder.', () => AU.projectPathLocate(projectId));
    if (!result) return;
    if (result.ok !== true) {
      A.setProjectSettingsStatus(A.projectPathErrorText(result.code), true);
    } else if (result.canceled) {
      A.setProjectSettingsStatus('No folder selected. No paths were changed.');
    } else {
      S.projectSettings.matches.delete(projectId);
      A.setProjectSettingsStatus(`Recovered ${result.project && result.project.name || 'the project'}.`);
    }
    A.renderProjectSettings();
    A.focusProjectSettingsControl(result.ok !== true || result.canceled ? () => control('locate', projectId) : null);
  }

  async function applyProjectPathCandidate(projectId, token) {
    const result = await A.runSettingsRequest(
      'Applying the selected project folder…', () => AU.projectPathApply(projectId, token)
    );
    if (!result) return;
    if (result.ok !== true) {
      A.setProjectSettingsStatus(A.projectPathErrorText(result.code), true);
      if (result.code === 'EXPIRED') S.projectSettings.matches.delete(projectId);
    } else {
      S.projectSettings.matches.delete(projectId);
      A.setProjectSettingsStatus(`Recovered ${result.project && result.project.name || 'the project'}.`);
    }
    A.renderProjectSettings();
    A.focusProjectSettingsControl(result.ok !== true ? () => control('candidate', projectId, token) : null);
  }

  async function forgetMissingProject(project) {
    const result = await A.runSettingsRequest(
      'Confirm in the dialog to forget this project.', () => A.forgetProject(project.id)
    );
    if (!result) return;
    const forgotten = result.ok === true && !result.canceled;
    if (forgotten) S.projectSettings.matches.delete(project.id);
    A.setProjectSettingsStatus(A.forgetResultText(result, A.projectLabel(project)), result.ok !== true);
    A.renderProjectSettings();
    A.focusProjectSettingsControl(forgotten ? null : () => control('forget', project.id));
  }

  // ---------- many projects ----------
  // Why main passed over a ticked project.
  const SKIP_REASONS = new Map([
    ['ACTIVE', 'an agent is working there'],
    ['NOT_MISSING', 'its folder is back'],
    ['NOT_FOUND', 'already gone'],
  ]);

  function selectAll(on) {
    const selected = S.projectSettings.selected;
    selected.clear();
    if (on) for (const projectId of rows.keys()) selected.add(projectId);
    renderSelection();
  }

  function toggleSelected(projectId, on) {
    if (on) S.projectSettings.selected.add(projectId);
    else S.projectSettings.selected.delete(projectId);
    renderSelection();
  }

  /**
   * The status line for main's answer; an error when nothing could be forgotten.
   * @param {ProjectForgetManyResult} result
   */
  function forgetManyStatus(result) {
    if (result.ok !== true || result.canceled) return { text: A.forgetResultText(result, ''), error: result.ok !== true };
    const count = result.forgotten || 0;
    const head = count === 0 ? 'Nothing was forgotten.' : A.forgetResultText(result, AUR.counted(count, 'project'));
    const reasons = (result.skipped || []).map(
      (skip) => `${A.projectName(skip.projectId)} (${SKIP_REASONS.get(skip.code) || 'skipped'})`
    );
    return { text: reasons.length ? `${head} Kept ${reasons.join(', ')}.` : head, error: count === 0 };
  }

  // One confirmation in main for every ticked project, then one fresh LIVE snapshot. A project
  // main passed over stays ticked.
  async function forgetSelected() {
    const ids = [...S.projectSettings.selected];
    if (ids.length === 0) return;
    /** @type {ProjectForgetManyResult | null} */
    const result = await A.runSettingsRequest(
      'Confirm in the dialog to forget the selected projects.', () => A.forgetProjects(ids)
    );
    if (!result) return;
    const forgotten = result.ok === true && !result.canceled && result.forgotten > 0;
    if (forgotten) {
      // The reseed drops them from the rows, and so from the selection; this holds if it threw.
      const kept = new Set((result.skipped || []).map((skip) => skip.projectId));
      for (const projectId of ids.filter((id) => !kept.has(id))) {
        S.projectSettings.selected.delete(projectId);
        S.projectSettings.matches.delete(projectId);
      }
    }
    const { text, error } = forgetManyStatus(result);
    A.setProjectSettingsStatus(text, error);
    A.renderProjectSettings();
    // The bar's control while it shows: Select all once some went, else Forget selected again.
    const els = S.projectSettings.els;
    A.focusProjectSettingsControl(() => (els.bulk.hidden ? null : forgotten ? els.selectAll : els.forgetSelected));
  }

  // ---------- drawing ----------
  // The bulk bar and the row checkboxes as the selection stands, without rebuilding the rows, so
  // a ticked checkbox keeps focus. A ticked project whose row is gone is no longer missing.
  function renderSelection() {
    const els = S.projectSettings.els;
    if (!els || !els.bulk) return;
    const selected = S.projectSettings.selected;
    for (const projectId of [...selected]) if (!rows.has(projectId)) selected.delete(projectId);
    els.bulk.hidden = rows.size === 0;
    els.selectAll.checked = rows.size > 0 && selected.size === rows.size;
    els.selectAll.indeterminate = selected.size > 0 && selected.size < rows.size;
    els.selectAll.disabled = blocked || rows.size === 0;
    els.forgetSelected.disabled = blocked || selected.size === 0;
    els.forgetSelected.textContent = selected.size > 0 ? `Forget ${selected.size} selected…` : 'Forget selected…';
    for (const [projectId, { box }] of rows) {
      box.checked = selected.has(projectId);
      box.disabled = blocked;
    }
  }

  /**
   * The rows, rebuilt; focus on a row's checkbox stays on it.
   * @param {any[]} projects the missing projects, by name
   * @param {boolean} live
   */
  A.renderMissingProjects = function renderMissingProjects(projects, live) {
    const els = S.projectSettings.els;
    const focused = [...rows].find(([, row]) => row.box === document.activeElement);
    AUR.clear(els.projects);
    rows.clear();
    blocked = S.projectSettings.busy || !live;
    if (projects.length === 0) {
      els.projects.appendChild(AUR.el('div', 'settings-empty', 'All known project folders are connected.'));
    }
    projects.forEach((project, projectIndex) => els.projects.appendChild(projectRow(project, projectIndex)));
    renderSelection();
    if (focused && rows.has(focused[0])) rows.get(focused[0]).box.focus();
  };

  function projectRow(project, projectIndex) {
    const row = AUR.el('section', 'settings-project-row');
    const head = AUR.el('div', 'settings-project-head');
    const copy = AUR.el('div', 'settings-project-copy');
    const projectName = A.projectLabel(project);
    const name = AUR.el('div', 'settings-project-name', projectName);
    name.id = `settings-project-name-${projectIndex}`;
    row.setAttribute('aria-labelledby', name.id);
    copy.append(name, AUR.el(
      'div', 'settings-project-path', project.path || 'No folder on record'
    ));
    const box = /** @type {HTMLInputElement} */ (AUR.el('input', 'settings-select'));
    box.type = 'checkbox';
    box.setAttribute('aria-labelledby', name.id);
    AUR.listen(box, 'change', () => toggleSelected(project.id, box.checked));
    const locate = AUR.button('settings-locate', 'Locate…', () => locateProjectPath(project.id));
    const forget = AUR.button('settings-forget', 'Forget…', () => forgetMissingProject(project));
    const uses = new Map();
    rows.set(project.id, { box, locate, forget, uses });
    const buttons = AUR.el('div', 'settings-project-buttons');
    for (const [button, label] of [[locate, 'Locate folder for'], [forget, 'Forget']]) {
      button.disabled = blocked;
      button.setAttribute('aria-label', `${label} ${projectName}`);
      buttons.appendChild(button);
    }
    head.append(box, copy, buttons);
    row.appendChild(head);

    const candidates = S.projectSettings.matches.get(project.id) || [];
    if (candidates.length > 0) {
      const list = AUR.el('div', 'settings-candidates');
      const candidateLabel = AUR.el(
        'div', 'settings-candidates-label',
        candidates.length === 1 ? 'SCAN MATCH' : `${candidates.length} SCAN MATCHES`
      );
      candidateLabel.id = `settings-candidates-label-${projectIndex}`;
      list.setAttribute('role', 'group');
      list.setAttribute('aria-labelledby', candidateLabel.id);
      list.appendChild(candidateLabel);
      for (const candidate of candidates) {
        const candidateRow = AUR.el('div', 'settings-candidate');
        candidateRow.appendChild(AUR.el('div', 'settings-candidate-path', candidate.path));
        const use = AUR.button(
          'settings-candidate-use', 'Use this folder',
          () => applyProjectPathCandidate(project.id, candidate.token)
        );
        use.disabled = blocked;
        uses.set(candidate.token, use);
        use.setAttribute('aria-label', `Use ${candidate.path} for ${projectName}`);
        candidateRow.appendChild(use);
        list.appendChild(candidateRow);
      }
      row.appendChild(list);
    } else if (S.projectSettings.scanPerformed) {
      row.appendChild(AUR.el(
        'div', 'settings-no-match', 'The last scan found no folder with this exact name.'
      ));
    }
    return row;
  }
})();
