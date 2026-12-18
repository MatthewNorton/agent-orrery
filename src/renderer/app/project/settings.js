// @ts-check
// The Settings dialog: opening and closing it, and its Projects tab (adding project folders,
// scanning for moved ones). The tab's list of missing projects is app/project/missing.js, the
// tabs are app/settings-tabs.js and Backup is app/project/backup.js; the other tabs' controls are
// wired by the modules they set.
'use strict';

/**
 * @import { Failure, ProjectAddResult, ProjectPathFailureCode } from '../../../types/contract'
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
      add: document.getElementById('settings-add'),
      addStatus: document.getElementById('settings-add-status'),
      scan: document.getElementById('settings-scan'),
      status: document.getElementById('settings-status'),
      projects: document.getElementById('settings-projects'),
    };
    const els = S.projectSettings.els;
    if (!els.button || !els.dialog || !els.close || !els.add || !els.addStatus || !els.scan || !els.projects) return;

    els.button.addEventListener('click', A.openProjectSettings);
    els.close.addEventListener('click', closeProjectSettings);
    AUR.listen(els.add, 'click', addProjectFolders);
    AUR.listen(els.scan, 'click', scanForProjectPaths);
    els.dialog.addEventListener('close', finishProjectSettingsClose);
    AUR.closeOnBackdrop(els.dialog, closeProjectSettings);
    A.wireMissingProjects();
    A.wireUniverseBackup();
    A.wireSettingsTabs();
    A.renderProjectSettings();
  };

  // The projects whose folder is missing, by name.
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

  // Opening or closing ends any request in flight and forgets the last scan and the ticks.
  function resetSettingsSession(open) {
    S.projectSettings.owner++;
    S.projectSettings.request++;
    S.projectSettings.open = open;
    S.projectSettings.busy = false;
    S.projectSettings.scanPerformed = false;
    S.projectSettings.scanRoot = '';
    S.projectSettings.matches.clear();
    S.projectSettings.selected.clear();
    setProjectSettingsStatus('');
    setAddStatus('');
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
    ['EXPIRED', 'That scan result has expired. Scan the folder again.'],
    ['NOT_FOUND', 'The selected folder is no longer available.'],
    ['NOT_MISSING', 'This project path has already been recovered.'],
    ['INVALID', 'That folder cannot be used for this project.'],
  ]);

  function projectPathErrorText(code) {
    return PATH_ERRORS.get(code) || 'The project path could not be updated.';
  }
  A.projectPathErrorText = projectPathErrorText;

  /**
   * A setter for one of the Projects tab's status lines, kept in S.projectSettings[message] and
   * [error]; it answers the line it replaced.
   * @param {'status' | 'addStatus' | 'backupStatus'} message
   * @param {'error' | 'addError' | 'backupError'} error
   */
  function statusLine(message, error) {
    return (text, isError = false) => {
      const replaced = { message: S.projectSettings[message], error: S.projectSettings[error] };
      S.projectSettings[message] = text || '';
      S.projectSettings[error] = Boolean(isError);
      return replaced;
    };
  }
  // The recovery column's line, the Projects column's (Add folders) and the backup section's
  // (app/project/backup.js).
  const setProjectSettingsStatus = statusLine('status', 'error');
  const setAddStatus = statusLine('addStatus', 'addError');
  A.setProjectSettingsStatus = setProjectSettingsStatus;
  A.setBackupStatus = statusLine('backupStatus', 'backupError');

  function settingsRequestIsCurrent(owner, request) {
    return S.projectSettings.open && owner === S.projectSettings.owner && request === S.projectSettings.request;
  }

  /**
   * After a request, once the dialog is drawn again, focus goes to the control `find` answers
   * if it is on, else Scan, the first Locate or Close.
   * @param {(() => HTMLElement | null) | null} [find]
   */
  function focusProjectSettingsControl(find = null) {
    requestAnimationFrame(() => {
      if (!S.projectSettings.open || !S.projectSettings.els) return;
      const els = S.projectSettings.els;
      const on = [find && find(), els.scan, A.missingProjectControl('locate')]
        .find((control) => control && !(/** @type {HTMLButtonElement} */ (control).disabled));
      (on || els.close).focus();
    });
  }
  A.focusProjectSettingsControl = focusProjectSettingsControl;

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
      focusProjectSettingsControl();
      return;
    }
    if (result.canceled) {
      setProjectSettingsStatus('Scan canceled. No paths were changed.');
      A.renderProjectSettings();
      focusProjectSettingsControl();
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
    const suffix = result.truncated ? ' The scan reached its limit and stopped early.' : '';
    const root = S.projectSettings.scanRoot ? ` under ${S.projectSettings.scanRoot}` : '';
    setProjectSettingsStatus(
      `Scanned ${visited.toLocaleString()} folders${root} and found matches for ${AUR.counted(found, 'project')}.${suffix}`
    );
    A.renderProjectSettings();
    focusProjectSettingsControl(() => A.missingProjectControl('first-candidate'));
  }

  // A whole add refused; any other code reads as a path change's.
  const ADD_ERRORS = new Map([
    ['TOO_MANY', 'Too many folders at once. Choose fewer and try again.'],
    ['REPLAY', 'Return to LIVE before adding projects.'],
    ['FAILED', 'The projects could not be saved. Nothing was added.'],
  ]);
  // Why main passed over a picked folder.
  const ADD_SKIP_REASONS = new Map([
    ['IN_USE', 'already on the map'],
    ['NOT_FOUND', 'no longer there'],
    ['INVALID', 'not a local folder'],
  ]);

  /**
   * The status line for main's answer; an error when nothing was added.
   * @param {ProjectAddResult} result
   */
  function addStatus(result) {
    if (result.ok !== true) return { text: ADD_ERRORS.get(result.code) || projectPathErrorText(result.code), error: true };
    if (result.canceled) return { text: 'No folder selected. Nothing was added.', error: false };
    const added = result.added || [];
    const names = added.map(A.projectLabel);
    // A folder a project on the map with no folder took, named as that project went by before.
    const before = new Map((result.joined || []).map((join) => [join.projectId, join.name]));
    const went = added.filter((project) => before.has(project.id))
      .map((project) => `${A.projectLabel(project)} went to ${before.get(project.id)}`);
    const reasons = (result.skipped || []).map(
      (skip) => `${skip.name} (${ADD_SKIP_REASONS.get(skip.code) || 'could not be added'})`
    );
    const lines = [names.length === 0 ? 'Nothing was added.'
      : names.length <= 3 ? `Added ${names.join(', ')}.` : `Added ${AUR.counted(names.length, 'project')}.`];
    if (went.length) lines.push(`${went.join(', ')}, ${went.length === 1 ? 'a project' : 'projects'} on the map with no folder.`);
    if (reasons.length) lines.push(`Skipped ${reasons.join(', ')}.`);
    return { text: lines.join(' '), error: names.length === 0 };
  }

  // Folders the user picks in main's dialog join the map; each arrives as a project-added event.
  async function addProjectFolders() {
    /** @type {ProjectAddResult | null} */
    const result = await runSettingsRequest('Choose the folders to add.', () => AU.projectAdd(), setAddStatus);
    if (!result) return;
    const { text, error } = addStatus(result);
    setAddStatus(text, error);
    A.renderProjectSettings();
    focusProjectSettingsControl(() => S.projectSettings.els.add);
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
      : `Settings, ${AUR.counted(missingCount, 'project')} missing`);
    if (!S.projectSettings.open || !els.dialog || !els.dialog.open) return;

    const live = S.playback.mode === 'live' && !S.replayTransitionPending;
    els.summary.textContent = missingCount === 0
      ? 'None missing' : `${missingCount} missing`;
    els.summary.classList.toggle('clear', missingCount === 0);
    els.add.disabled = S.projectSettings.busy || !live;
    els.scan.disabled = S.projectSettings.busy || !live || missingCount === 0;
    els.scan.textContent = S.projectSettings.busy ? 'Working…' : 'Scan folder…';
    const visibleStatus = !live
      ? 'Return to LIVE before changing project paths.' : S.projectSettings.status;
    els.status.textContent = visibleStatus;
    els.status.classList.toggle('error', !live || S.projectSettings.error);
    els.addStatus.textContent = live ? S.projectSettings.addStatus : 'Return to LIVE before adding projects.';
    els.addStatus.classList.toggle('error', !live || S.projectSettings.addError);
    A.renderUniverseBackup(live);
    A.renderMissingProjects(projects, live);
  };
})();
