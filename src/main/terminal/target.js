// @ts-check
'use strict';

const path = require('node:path');
const { isLocalProjectPath } = require('../provider-adapters');
const { codexRolloutV7Id, codexSessionIdFromFilename } = require('../transcripts/codex');

/** @import { LiveModel, LiveTail } from '../../types/live-model' */

// How far past this machine's clock a rollout id may be dated and still rank by its time.
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

// Only tracker-owned IDs and transcript paths cross into terminal discovery.
function resolveTerminalTarget(tracker, targetId) {
  const ships = tracker?.ships instanceof Map ? tracker.ships : new Map();
  let ship = ships.get(targetId);
  if (!ship && !tracker?.projects?.has(targetId)) return { code: 'NOT_FOUND' };
  const projectId = ship ? ship.project : targetId;
  if (!ship) {
    const candidates = [...ships.values()].filter((s) => s.project === projectId && s.kind === 'main');
    if (candidates.length > 1) return { code: 'AMBIGUOUS' };
    ship = candidates[0];
    if (!ship) return [...ships.values()].some((s) => s.project === projectId)
      ? { code: 'TERMINAL_NOT_FOUND' } : { projectId };
  }
  const visited = new Set();
  while (ship.kind === 'drone') {
    if (visited.has(ship.id)) return { code: 'TERMINAL_NOT_FOUND' };
    visited.add(ship.id);
    const parents = [...ships.values()].filter((s) => s.project === projectId &&
      s.provider === ship.provider && s.name === ship.parentName);
    if (parents.length !== 1) return { code: 'TERMINAL_NOT_FOUND' };
    ship = parents[0];
  }
  // A Codex thread has a tail per rollout and goes on in its newest. The order is the tails' own,
  // not the order they were tailed in, so it holds while tails come and go.
  const latestMadeAt = Date.now() + FUTURE_SLACK_MS;
  let found = null;
  /** @type {[number, string, string] | null} */
  let foundRank = null;
  // The polled tails first; when none is the ship's, every tail the live model keeps for the run. An
  // agent waiting on the user writes nothing, so its transcripts go cold while its ship is shown.
  // Security: kept tails are tracker-owned too, match only a ship the app shows, and get the same checks.
  for (const tails of [tracker.files || [], keptTails(tracker.model)]) {
    for (const [transcriptPath, tail] of tails) {
      // Security: a session is looked for by its own transcript, never by a helper's (subagent's).
      if (tail.helperOf) continue;
      const provider = tail.provider || 'claude';
      const id = provider === 'claude' ? `ship:${tail.project}:${tail.session}` : `ship:${provider}:${tail.session}`;
      if (id !== ship.id || tail.project !== projectId) continue;
      // Security: never let transcript data turn a local focus lookup into a network probe.
      if (!['claude', 'codex'].includes(provider) || !isLocalProjectPath(transcriptPath) ||
          !path.isAbsolute(transcriptPath)) continue;
      const rank = rolloutRank(provider, transcriptPath, latestMadeAt);
      if (!foundRank || outranks(rank, foundRank)) {
        found = { provider, sessionId: tail.session, transcriptPath };
        foundRank = rank;
      }
    }
    if (found) break;
  }
  if (!found) return { code: 'TERMINAL_NOT_FOUND' };
  return {
    projectId,
    session: {
      ...found,
      registryDirectory: found.provider === 'claude' && tracker.model?.claudeProjectsDir
        ? path.join(path.dirname(tracker.model.claudeProjectsDir), 'sessions') : null,
    },
  };
}

/**
 * Each tail the live model keeps for the run, cold ones too, with its transcript's path: a Claude
 * tail is kept by that path, a Codex tail by its rollout key and holds the path it was last found at.
 * @param {Partial<Pick<LiveModel, 'claudeTails' | 'codexTailsByRollout'>> | undefined} model
 * @returns {Generator<[string, LiveTail]>}
 */
function* keptTails(model) {
  yield* model?.claudeTails || [];
  for (const tail of model?.codexTailsByRollout?.values() || []) if (tail.path) yield [tail.path, tail];
}

/**
 * Where a tail stands among its session's tails, highest first: a Codex rollout whose own id is a
 * UUIDv7 dated at most 24 h past this machine's clock (read once per lookup), by that id, as a
 * UUIDv7 holds the UTC time it was made (the time in a name is local and can step back); then
 * every other tail, by its file name; then a Codex rollout whose id is dated later than that, by
 * its file name; last, a Codex tail whose name gives no session id, by its file name. The full path
 * breaks a tie.
 * @param {string} provider
 * @param {string} transcriptPath
 * @param {number} latestMadeAt
 * @returns {[number, string, string]}
 */
function rolloutRank(provider, transcriptPath, latestMadeAt) {
  const name = path.basename(transcriptPath);
  if (provider === 'codex' && codexSessionIdFromFilename(transcriptPath) === null) return [-1, name, transcriptPath];
  const own = provider === 'codex' ? codexRolloutV7Id(transcriptPath) : null;
  if (!own) return [1, name, transcriptPath];
  // Security: an id dated more than 24 h past this machine's clock ranks below every tail whose
  // name gives a session id and whose id is not dated past the limit (a Codex tail whose name gives
  // none still ranks below it). This guards against ids from a clock set ahead, not against
  // planted files.
  return own.madeAt <= latestMadeAt ? [2, own.id, transcriptPath] : [0, name, transcriptPath];
}

/**
 * @param {[number, string, string]} a
 * @param {[number, string, string]} b
 */
function outranks([tier, key, file], [otherTier, otherKey, otherFile]) {
  if (tier !== otherTier) return tier > otherTier;
  return key !== otherKey ? key > otherKey : file > otherFile;
}

module.exports = { resolveTerminalTarget };
