// @ts-check
'use strict';

const path = require('path');
const fs = require('fs');
const { isLocalDirectory } = require('../path-safety');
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
    // Security: project.path originates in transcript content. Refuse UNC/device paths, and a
    // root whose links lead to one, before realpath opens it, so no network authentication can be
    // forced, and only once the walk ends at a folder (isLocalDirectory); the folder realpath answers
    // is held to the same rule.
    if (!project || project.exists !== true || !isLocalDirectory(project.path)) return null;
    try {
      const cwd = path.normalize(fs.realpathSync.native(project.path));
      return isLocalDirectory(cwd) ? cwd : null;
    } catch {
      return null;
    }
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
    const adapter = target.session ? ctx.terminalFocus : ctx.terminalLauncher;
    const method = target.session ? 'focus' : 'open';
    if (!adapter || typeof adapter[method] !== 'function') {
      return terminalFailure('UNAVAILABLE');
    }

    terminalLaunchInFlight = true;
    try {
      const outcome = await adapter[method](target.session ? { ...target.session, cwd } : { cwd });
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
