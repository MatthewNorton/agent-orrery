// @ts-check
// Root task ideas (global IDEAS queue): loading and create/assign/retry/remove.
'use strict';

/** @import { RootTaskResult, RootTasksSnapshot } from '../../types/contract' */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/ideas.js');
  const S = A.state;

  // ---------- root task ideas ----------
  A.wireIdeasPanel = function wireIdeasPanel() {
    S.ideaPanel.els = {
      panel: document.getElementById('ideas-panel'),
      count: document.getElementById('ideas-count'),
      list: document.getElementById('ideas-list'),
      form: document.getElementById('ideas-form'),
      input: document.getElementById('ideas-input'),
      create: document.getElementById('ideas-create'),
      status: document.getElementById('ideas-status'),
      region: document.getElementById('ideas-status-region'),
    };
    const els = S.ideaPanel.els;
    if (!els.panel || !els.count || !els.list || !els.form || !els.input ||
        !els.create || !els.status) return;
    AUR.listen(els.form, 'submit', (event) => {
      event.preventDefault();
      const text = els.input.value.trim();
      return text ? mutateIdea(() => AU.rootTaskCreate(text), 'Idea created', true) : null;
    });
  };

  A.handleRootTasksChanged = function handleRootTasksChanged() {
    if (S.ideaPanel.busy) {
      S.ideaPanel.refreshAfterBusy = true;
      return;
    }
    A.refreshIdeas();
  };

  /** @param {RootTasksSnapshot} result */
  function rootTaskItemsFrom(result) {
    if (!result || !Array.isArray(result.items)) return [];
    return result.items.filter((item) => item && typeof item.id === 'string' &&
      typeof item.text === 'string' && typeof item.phase === 'string' &&
      Number.isFinite(item.createdAt)).map((item) => ({
      id: item.id,
      text: item.text,
      projectId: typeof item.projectId === 'string' ? item.projectId : null,
      phase: item.phase,
      createdAt: item.createdAt,
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : item.createdAt,
    })).sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  }

  A.refreshIdeas = async function refreshIdeas() {
    if (!S.ideaPanel.els || S.ideaPanel.busy) {
      if (S.ideaPanel.busy) S.ideaPanel.refreshAfterBusy = true;
      return;
    }
    const request = ++S.ideaPanel.request;
    /** @type {RootTasksSnapshot} */
    let result = null;
    try { result = await AU.rootTasksGet(); } catch (error) { /* retain the last good list */ }
    if (request !== S.ideaPanel.request || !result) return;
    S.ideaPanel.items = rootTaskItemsFrom(result);
    A.renderIdeas();
  };

  A.assignIdea = function assignIdea(id, projectId) {
    if (!projectId) return;
    const project = S.store.projects.get(projectId);
    const label = project ? project.name : 'project';
    return mutateIdea(() => AU.rootTaskAssign(id, projectId), `Assigned to ${label}; agent start requested`);
  };

  A.retryIdea = function retryIdea(id) {
    return mutateIdea(() => AU.rootTaskRetry(id), 'Agent start requested again');
  };

  A.removeIdea = function removeIdea(item) {
    const index = S.ideaPanel.items.findIndex((entry) => entry.id === item.id);
    return mutateIdea(() => AU.rootTaskRemove(item.id), 'Idea removed', false, () => {
      S.ideaPanel.selections.delete(item.id);
      S.ideaPanel.items = S.ideaPanel.items.filter((entry) => entry.id !== item.id);
      const next = S.ideaPanel.items[Math.min(index, S.ideaPanel.items.length - 1)] || null;
      S.ideaPanel.focusAfterRender = next
        ? { id: next.id, action: 'remove', reveal: true }
        : { id: null, action: 'idea-input' };
      S.ideaPanel.renderKey = '';
    });
  };

  /** Edits wait for the one in flight and for LIVE. */
  A.ideaMutationsDisabled = function ideaMutationsDisabled() {
    return S.ideaPanel.busy || S.playback.mode !== 'live' || S.replayTransitionPending;
  };

  /** @param {() => Promise<RootTaskResult>} operation */
  async function mutateIdea(operation, successText, clearInput = false, onSuccess = null) {
    if (A.ideaMutationsDisabled()) return;
    /** @type {RootTaskResult} */
    const result = await AUR.settleBusy({
      raise() {
        Object.assign(S.ideaPanel, { busy: true, refreshAfterBusy: false, status: '', error: false });
        A.renderIdeas();
      },
      lower(raised) {
        S.ideaPanel.busy = false;
        if (!raised) A.scheduleChrome(A.const.CHROME.IDEAS);
      },
    }, operation);
    if (result.ok === true) {
      S.ideaPanel.status = successText;
      S.ideaPanel.error = false;
      if (clearInput && S.ideaPanel.els) S.ideaPanel.els.input.value = '';
      if (typeof onSuccess === 'function') onSuccess(result);
    } else {
      S.ideaPanel.status = ideaFailureText(result.code);
      S.ideaPanel.error = true;
    }
    const refreshAgain = S.ideaPanel.refreshAfterBusy;
    S.ideaPanel.refreshAfterBusy = false;
    A.renderIdeas();
    await A.refreshIdeas();
    if (refreshAgain) A.refreshIdeas();
  }

  const IDEA_FAILURES = new Map([
    ['REPLAY', 'Return to LIVE before changing task ideas.'],
    ['PROJECT_BUSY', 'That project already has an agent working on a task.'],
    ['UNAVAILABLE', 'Codex was not found on this computer.'],
    ['LAUNCH_FAILED', 'Goal assigned, but the agent did not start. Retry when ready.'],
    ['WRITE_FAILED', 'The project goal could not be written.'],
    ['PROJECT_NOT_FOUND', 'That project is unavailable. Choose an existing project.'],
    ['LIMIT_REACHED', 'The task idea list is full.'],
    ['NOT_FOUND', 'That idea or project is no longer available.'],
    ['BUSY', 'That idea is already being updated.'],
    ['INVALID_TRANSITION', 'That idea can no longer be updated.'],
  ]);

  function ideaFailureText(code) {
    return IDEA_FAILURES.get(code) || 'The task idea could not be updated.';
  }

  A.confirmRemoval = function confirmRemoval(prompt, text) {
    // Security: a line break in the text could mimic the dialog's own copy.
    const value = String(text || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
    const summary = value.length > 160 ? value.slice(0, 157) + '…' : value;
    return window.confirm(`${prompt}\n\n${summary}\n\nThis cannot be undone.`);
  };
})();
