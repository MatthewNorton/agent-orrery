// @ts-check
// The Settings dialog: opening and closing it, and its Projects tab (missing-folder recovery,
// forgetting a missing project). The tabs are app/settings-tabs.js and Backup is
// app/project/backup.js; the other tabs' controls are wired by the modules they set.
'use strict';

/**
 * @import { Failure, ProjectPathFailureCode } from '../../../types/contract'
 */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/project/settings.js');
  const S = A.state;

  // ---------- project path settings ----------
  A.wireProjectSettings = function wireProjectSettings() {
    S.projectSettings.els = {
      button: document.getElementById('settings-button'),
      count: document.getElementById('settings-count'),
      dialog: document.getElementById('settings-dialog'),
      close: document.getElementById('settings-close'),
      summary: document.getElementById('settings-summary'),
      scan: document.getElementById('settings-scan'),
      status: document.getElementById('settings-status'),
      projects: document.getElementById('settings-projects'),
    };
    const els = S.projectSettings.els;
    if (!els.button || !els.dialog || !els.close || !els.scan || !els.projects) return;

    els.button.addEventListener('click', A.openProjectSettings);
    els.close.addEventListener('click', closeProjectSettings);
    AUR.listen(els.scan, 'click', scanForProjectPaths);
    els.dialog.addEventListener('close', finishProjectSettingsClose);
    AUR.closeOnBackdrop(els.dialog, closeProjectSettings);
    A.wireUniverseBackup();
    A.wireSettingsTabs();
    A.renderProjectSettings();
  };

  function missingPathProjects() {
    return [...S.store.projects.values()]
      .filter((project) => project && project.exists === false)
      .sort(A.byProjectName);
  }

  A.openProjectSettings = function openProjectSettings() {
    const els = S.projectSettings.els;
    if (!els || !els.dialog || S.projectSettings.open) return;
    A.clearProjectSearch();
    A.closeProjectDirectory(false);
    resetSettingsSession(true);
    els.button.setAttribute('aria-expanded', 'true');
    // A missing project folder is what the gear's count says, so Settings opens on Projects then.
    if (missingPathProjects().length > 0) A.showSettingsTab('projects');
    els.dialog.showModal();
    A.renderProjectSettings();
    A.syncLogLevel();
    requestAnimationFrame(A.focusSettingsTab);
  };

  function closeProjectSettings() {
    const els = S.projectSettings.els;
    if (!els || !els.dialog || !els.dialog.open) return;
    els.dialog.close();
  }

  // Opening or closing ends any request in flight and forgets the last scan.
  function resetSettingsSession(open) {
    S.projectSettings.owner++;
    S.projectSettings.request++;
    S.projectSettings.open = open;
    S.projectSettings.busy = false;
    S.projectSettings.scanPerformed = false;
    S.projectSettings.scanRoot = '';
    S.projectSettings.matches.clear();
    setProjectSettingsStatus('');
    A.setBackupStatus('');
  }

  function finishProjectSettingsClose() {
    const els = S.projectSettings.els;
    resetSettingsSession(false);
    if (els && els.button) {
      els.button.setAttribute('aria-expanded', 'false');
      els.button.focus();
    }
    A.renderProjectSettings();
  }

  const PATH_ERRORS = new Map([
    ['REPLAY', 'Return to LIVE before changing project paths.'],
    ['BUSY', 'Another folder picker or scan is already open.'],
    ['IN_USE', 'That folder is already assigned to another project.'],
    ['EXPIRED', 'That scan result expired. Scan the folder again.'],
    ['NOT_FOUND', 'The selected folder is no longer available.'],
    ['NOT_MISSING', 'This project path has already been recovered.'],
    ['INVALID', 'That folder cannot be used for this project.'],
  ]);

  function projectPathErrorText(code) {
    return PATH_ERRORS.get(code) || 'The project path could not be updated.';
  }

  // Sets the Projects tab's status line and answers the one it replaced.
  function setProjectSettingsStatus(message, error = false) {
    const replaced = { message: S.projectSettings.status, error: S.projectSettings.error };
    S.projectSettings.status = message || '';
    S.projectSettings.error = Boolean(error);
    return replaced;
  }

  function settingsRequestIsCurrent(owner, request) {
    return S.projectSettings.open && owner === S.projectSettings.owner && request === S.projectSettings.request;
  }

  function focusProjectSettingsControl(kind, projectId, token) {
    requestAnimationFrame(() => {
      if (!S.projectSettings.open || !S.projectSettings.els) return;
      const els = S.projectSettings.els;
      let target = null;
      if (kind === 'locate' || kind === 'forget') {
        target = [...els.projects.querySelectorAll(`.settings-${kind}`)].find(
          (button) => button.dataset.projectId === projectId && !button.disabled
        );
      } else if (kind === 'candidate') {
        target = [...els.projects.querySelectorAll('.settings-candidate-use')].find(
          (button) => button.dataset.projectId === projectId &&
            button.dataset.token === token && !button.disabled
        );
      } else if (kind === 'first-candidate') {
        target = els.projects.querySelector('.settings-candidate-use:not(:disabled)');
      }
      if (!target && !els.scan.disabled) target = els.scan;
      if (!target) target = els.projects.querySelector('.settings-locate:not(:disabled)');
      if (!target) target = els.close;
      target.focus();
    });
  }

  /**
   * One folder picker, scan or confirmation with the dialog busy. Null when refused (busy,
   * not LIVE) or superseded; a missing or thrown result becomes FAILED.
   * @template T
   * @param {string} statusText
   * @param {() => Promise<T>} call
   * @param {(message: string, error?: boolean) => { message: string, error: boolean }} [setStatus]
   *   where statusText shows; it answers the status it replaced
   * @returns {Promise<T | Failure<ProjectPathFailureCode> | null>}
   */
  async function runSettingsRequest(statusText, call, setStatus = setProjectSettingsStatus) {
    if (S.projectSettings.busy || S.playback.mode !== 'live' || S.replayTransitionPending) return null;
    const owner = S.projectSettings.owner;
    const request = ++S.projectSettings.request;
    // Once superseded, the flag is the session's that followed (resetSettingsSession cleared it,
    // and a request there may hold it).
    const isCurrent = () => settingsRequestIsCurrent(owner, request);
    let replaced = null;
    const result = await AUR.settleBusy({
      raise() {
        S.projectSettings.busy = true;
        replaced = setStatus(statusText);
        A.renderProjectSettings();
        S.projectSettings.els.close.focus();
      },
      // After a raise() that threw, the request never went to main: the status it set goes too.
      lower(raised) {
        S.projectSettings.busy = false;
        if (raised) return;
        if (replaced) setStatus(replaced.message, replaced.error);
        A.scheduleChrome(A.const.CHROME.SETTINGS);
      },
      isCurrent,
    }, call);
    return isCurrent() ? result : null;
  }
  A.runSettingsRequest = runSettingsRequest;

  async function scanForProjectPaths() {
    const result = await runSettingsRequest('Choose a parent folder to scan.', () => AU.projectPathsScan());
    if (!result) return;
    if (result.ok !== true) {
      setProjectSettingsStatus(projectPathErrorText(result.code), true);
      A.renderProjectSettings();
      focusProjectSettingsControl('scan');
      return;
    }
    if (result.canceled) {
      setProjectSettingsStatus('Scan canceled. No paths were changed.');
      A.renderProjectSettings();
      focusProjectSettingsControl('scan');
      return;
    }

    S.projectSettings.scanPerformed = true;
    S.projectSettings.scanRoot = typeof result.root === 'string' ? result.root : '';
    S.projectSettings.matches = new Map();
    for (const match of Array.isArray(result.matches) ? result.matches : []) {
      if (!match || typeof match.projectId !== 'string') continue;
      const candidates = (Array.isArray(match.candidates) ? match.candidates : []).filter(
        (candidate) => candidate && typeof candidate.token === 'string' &&
          typeof candidate.path === 'string'
      );
      S.projectSettings.matches.set(match.projectId, candidates);
    }
    const found = [...S.projectSettings.matches.values()].filter((items) => items.length > 0).length;
    const visited = Number.isFinite(result.directoriesVisited) ? result.directoriesVisited : 0;
    const suffix = result.truncated ? ' The bounded scan stopped early.' : '';
    const root = S.projectSettings.scanRoot ? ` under ${S.projectSettings.scanRoot}` : '';
    setProjectSettingsStatus(
      `Scanned ${visited.toLocaleString()} folders${root}; found matches for ${AUR.counted(found, 'project')}.${suffix}`
    );
    A.renderProjectSettings();
    focusProjectSettingsControl('first-candidate');
  }

  async function locateProjectPath(projectId) {
    const result = await runSettingsRequest('Choose the project folder.', () => AU.projectPathLocate(projectId));
    if (!result) return;
    if (result.ok !== true) {
      setProjectSettingsStatus(projectPathErrorText(result.code), true);
    } else if (result.canceled) {
      setProjectSettingsStatus('No folder selected. No paths were changed.');
    } else {
      S.projectSettings.matches.delete(projectId);
      setProjectSettingsStatus(`Recovered ${result.project && result.project.name || 'project'}.`);
    }
    A.renderProjectSettings();
    focusProjectSettingsControl(result.ok !== true || result.canceled ? 'locate' : 'scan', projectId);
  }

  async function applyProjectPathCandidate(projectId, token) {
    const result = await runSettingsRequest(
      'Applying the selected project folder…', () => AU.projectPathApply(projectId, token)
    );
    if (!result) return;
    if (result.ok !== true) {
      setProjectSettingsStatus(projectPathErrorText(result.code), true);
      if (result.code === 'EXPIRED') S.projectSettings.matches.delete(projectId);
    } else {
      S.projectSettings.matches.delete(projectId);
      setProjectSettingsStatus(`Recovered ${result.project && result.project.name || 'project'}.`);
    }
    A.renderProjectSettings();
    focusProjectSettingsControl(result.ok !== true ? 'candidate' : 'scan', projectId, token);
  }

  async function forgetMissingProject(project) {
    const result = await runSettingsRequest(
      'Confirm in the dialog to forget this project.', () => A.forgetProject(project.id)
    );
    if (!result) return;
    const forgotten = result.ok === true && !result.canceled;
    if (forgotten) S.projectSettings.matches.delete(project.id);
    setProjectSettingsStatus(A.forgetResultText(result, A.projectLabel(project)), result.ok !== true);
    A.renderProjectSettings();
    focusProjectSettingsControl(forgotten ? 'scan' : 'forget', project.id);
  }

  A.renderProjectSettings = function renderProjectSettings() {
    const els = S.projectSettings.els;
    if (!els || !els.button || !els.count) return;
    const projects = missingPathProjects();
    const missingCount = projects.length;
    els.count.textContent = missingCount > 99 ? '99+' : String(missingCount);
    els.count.classList.toggle('hidden', missingCount === 0);
    els.button.setAttribute('aria-label', missingCount === 0
      ? 'Settings'
      : `Settings, ${missingCount} projects missing`);
    if (!S.projectSettings.open || !els.dialog || !els.dialog.open) return;

    const live = S.playback.mode === 'live' && !S.replayTransitionPending;
    els.summary.textContent = missingCount === 0
      ? 'All paths valid' : `${missingCount} missing`;
    els.summary.classList.toggle('clear', missingCount === 0);
    els.scan.disabled = S.projectSettings.busy || !live || missingCount === 0;
    els.scan.textContent = S.projectSettings.busy ? 'Working…' : 'Scan folder…';
    const visibleStatus = !live
      ? 'Return to LIVE before changing project paths.' : S.projectSettings.status;
    els.status.textContent = visibleStatus;
    els.status.classList.toggle('error', !live || S.projectSettings.error);
    A.renderUniverseBackup(live);

    AUR.clear(els.projects);
    if (missingCount === 0) {
      els.projects.appendChild(AUR.el('div', 'settings-empty', 'All known project folders are connected.'));
      return;
    }

    projects.forEach((project, projectIndex) => {
      const row = AUR.el('section', 'settings-project-row');
      const head = AUR.el('div', 'settings-project-head');
      const copy = AUR.el('div', 'settings-project-copy');
      const projectName = A.projectLabel(project);
      const name = AUR.el('div', 'settings-project-name', projectName);
      name.id = `settings-project-name-${projectIndex}`;
      row.setAttribute('aria-labelledby', name.id);
      copy.append(name, AUR.el(
        'div', 'settings-project-path', project.path || 'No recorded folder path'
      ));
      const locate = AUR.button('settings-locate', 'Locate…', () => locateProjectPath(project.id));
      const forget = AUR.button('settings-forget', 'Forget…', () => forgetMissingProject(project));
      const buttons = AUR.el('div', 'settings-project-buttons');
      for (const [button, label] of [[locate, 'Locate folder for'], [forget, 'Forget']]) {
        button.disabled = S.projectSettings.busy || !live;
        button.dataset.projectId = project.id;
        button.setAttribute('aria-label', `${label} ${projectName}`);
        buttons.appendChild(button);
      }
      head.append(copy, buttons);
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
          use.disabled = S.projectSettings.busy || !live;
          use.dataset.projectId = project.id;
          use.dataset.token = candidate.token;
          use.setAttribute('aria-label', `Use ${candidate.path} for ${projectName}`);
          candidateRow.appendChild(use);
          list.appendChild(candidateRow);
        }
        row.appendChild(list);
      } else if (S.projectSettings.scanPerformed) {
        row.appendChild(AUR.el(
          'div', 'settings-no-match', 'No exact folder-name match in the last scan.'
        ));
      }
      els.projects.appendChild(row);
    });
  };
})();
