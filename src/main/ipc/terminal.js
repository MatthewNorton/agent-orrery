// @ts-check
'use strict';

const { realLocalFolder } = require('../path-safety');
const guards = require('./guards');
const { validProjectId } = guards;
const { resolveTerminalTarget } = require('../terminal/target');

/** @import { Failure, OpenTerminalResult, TerminalFailureCode } from '../../types/contract' */

function createTerminalIpc(ctx) {
  let terminalLaunchInFlight = false;
  let terminalLaunchCooldownUntil = 0;
  const trustedMainFrame = (event) => guards.trustedMainFrame(ctx, event);

  function liveProjectCwd(projectId) {
    if (!ctx.tracker || !(ctx.tracker.projects instanceof Map)) return null;
    const project = ctx.tracker.projects.get(projectId);
    // Security: project.path originates in transcript content. The terminal, an agent and GOALS.md
    // get its real path, and only a local folder's: realpath is asked only once the walk has read
    // the root's links and found each target local, and the folder it answers is walked with no
    // link allowed (realLocalFolder). A link swapped in after a walk is not seen by it.
    if (!project || project.exists !== true) return null;
    return realLocalFolder(project.path);
  }

  /** @returns {Failure<TerminalFailureCode>} */
  function terminalFailure(code) {
    const allowed = new Set(['INVALID', 'REPLAY', 'NOT_FOUND', 'UNAVAILABLE', 'BUSY', 'FAILED',
      'TERMINAL_NOT_FOUND', 'TERMINAL_BLOCKED', 'AMBIGUOUS']);
    return { ok: false, code: allowed.has(code) ? code : 'FAILED' };
  }

  /** @returns {Promise<OpenTerminalResult>} */
  async function handleOpenTerminal(event, targetId) {
    if (!trustedMainFrame(event) || !validProjectId(targetId)) return terminalFailure('INVALID');
    if (!guards.showingLive(ctx)) return terminalFailure('REPLAY');
    if (terminalLaunchInFlight || Date.now() < terminalLaunchCooldownUntil) {
      return terminalFailure('BUSY');
    }
    if (process.platform !== 'win32' && process.platform !== 'darwin' && !ctx.flags.controlTest) {
      return terminalFailure('UNAVAILABLE');
    }
    const target = resolveTerminalTarget(ctx.tracker, targetId);
    if (target.code) return terminalFailure(target.code);
    const cwd = liveProjectCwd(target.projectId);
    if (!cwd) return terminalFailure('NOT_FOUND');
    // A session also carries the project's own spelling of its folder (terminal/focus.js).
    const projectPath = ctx.tracker.projects.get(target.projectId).path;
    const adapter = target.session ? ctx.terminalFocus : ctx.terminalLauncher;
    const method = target.session ? 'focus' : 'open';
    if (!adapter || typeof adapter[method] !== 'function') {
      return terminalFailure('UNAVAILABLE');
    }

    terminalLaunchInFlight = true;
    try {
      const outcome = await adapter[method](target.session ? { ...target.session, cwd, projectPath } : { cwd });
      if (outcome && outcome.ok === true) {
        terminalLaunchCooldownUntil = Date.now() + 750;
        return { ok: true };
      }
      return terminalFailure(outcome && typeof outcome.code === 'string' ? outcome.code : 'FAILED');
    } catch {
      return terminalFailure('FAILED');
    } finally {
      terminalLaunchInFlight = false;
    }
  }

  function reset() {
    terminalLaunchInFlight = false;
    terminalLaunchCooldownUntil = 0;
  }

  return { liveProjectCwd, handleOpenTerminal, reset };
}

module.exports = { createTerminalIpc };
