// @ts-check
// Forgetting projects, from the settings dialog (one, or the ticked ones) or the project card.
// Main asks the user to confirm and answers with a fresh LIVE snapshot, which reseeds the store
// and the route.
'use strict';

/** @import { ProjectForgetManyResult, ProjectForgetResult } from '../../../types/contract' */

(function () {
  const AUR = window.AUR;
  const AU = window.AU;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/project/forget.js');
  const S = A.state, C = A.const;

  const FORGET_ERRORS = new Map([
    ['ACTIVE', 'An agent is working in this project. Forget it once the agent leaves.'],
    ['REPLAY', 'Return to LIVE before forgetting a project.'],
    ['BUSY', 'Another dialog is already open.'],
    ['NOT_FOUND', 'This project is already gone.'],
  ]);

  /**
   * Main's answer, reseeded from when something was forgotten (a forget of many that forgot none
   * carries no snapshot). When the reseed throws
   * synchronously, main has forgotten the projects all the same: the throw is logged, the project
   * search is refreshed from the store, and one redraw of the panels is asked for in a frame.
   * @template {ProjectForgetResult} R
   * @param {R} result
   * @returns {R}
   */
  function adoptForgetResult(result) {
    if (result.ok !== true || result.canceled || /** @type {ProjectForgetManyResult} */ (result).forgotten === 0) return result;
    try {
      A.adoptLiveRestart(result);
    } catch (error) {
      AUR.log('forget: the live state was not reseeded', AUR.errorText(error));
      // The reseed threw part way, perhaps before the search and the panels showed the store it
      // had reseeded. The search is refreshed here (a throw from that is logged), and the panels
      // are drawn once in a frame, where nothing catches a throw: a test run's error check sees it.
      try {
        A.refreshProjectSearchFromStore();
      } catch (refreshError) {
        AUR.log('forget: the search was not refreshed', AUR.errorText(refreshError));
      }
      requestAnimationFrame(() => A.renderChrome());
    }
    return result;
  }

  /**
   * @param {string} projectId
   * @returns {Promise<ProjectForgetResult>}
   */
  A.forgetProject = async function forgetProject(projectId) {
    return adoptForgetResult(await AUR.settle(() => AU.projectForget(projectId)));
  };

  /**
   * Missing projects only, after one confirmation; main passes over the ones it can't forget.
   * @param {string[]} projectIds
   * @returns {Promise<ProjectForgetManyResult>}
   */
  A.forgetProjects = async function forgetProjects(projectIds) {
    return adoptForgetResult(await AUR.settle(() => AU.projectForgetMany(projectIds)));
  };

  /** @param {string} code */
  function forgetFailureText(code) {
    return FORGET_ERRORS.get(code) || 'The project could not be forgotten.';
  }

  /**
   * @param {ProjectForgetResult} result
   * @param {string} name
   */
  A.forgetResultText = function forgetResultText(result, name) {
    if (result.ok !== true) return forgetFailureText(result.code);
    return result.canceled ? 'Nothing was forgotten.' : `Forgot ${name}.`;
  };

  A.forgetFromCard = async function forgetFromCard(projectId) {
    if (S.projectForget.pending) return;
    /** @type {ProjectForgetResult} */
    const result = await AUR.settleBusy({
      raise() {
        S.projectForget = { projectId, pending: true, note: '' };
        A.renderChromeNow(C.CHROME.PROJECT);
      },
      lower(raised) {
        S.projectForget.pending = false;
        if (!raised) A.scheduleChrome(C.CHROME.PROJECT);
      },
    }, () => A.forgetProject(projectId));
    S.projectForget.note = result.ok === true ? '' : forgetFailureText(result.code);
    A.renderChromeNow(C.CHROME.PROJECT);
  };
})();
