// @ts-check
'use strict';

// Ships and drones: how they enter, which tool calls they hold open, and when they warp out.

const { normalizeProvider } = require('../provider-adapters');
const { liveShip } = require('../universe/public-shape');
const { createShipRecord, assignModel } = require('../universe/ships');
const { needsYou } = require('../shared/needs-you');
const { queue, pushFeed } = require('./events');
const { ACTIVE_WINDOW_MS } = require('./model');

/** @import { LiveModel, LiveProject, LiveShip } from '../../types/live-model' */

const DRONE_TIMEOUT_MS = 15 * 60 * 1000;
const ATTENTION_LINGER_MS = 60 * 60 * 1000;
const PENDING_LIMIT = 12;

/** The id of a Claude transcript's ship. @param {string} projectId @param {string} session */
const claudeShipId = (projectId, session) => `ship:${projectId}:${session}`;

/**
 * The ship of a Claude transcript. Claude ships and drones share one name counter.
 * @param {LiveModel} model
 * @param {string} projectId
 * @param {string} session
 * @param {boolean} sidechain
 * @param {number} ts
 * @param {boolean} [catchup] its transcript is read from its start while the app runs
 * @returns {LiveShip}
 */
function ensureShip(model, projectId, session, sidechain, ts, catchup = false) {
  const id = claudeShipId(projectId, session);
  let ship = model.ships.get(id);
  if (!ship) {
    const project = model.projects.get(projectId);
    ship = createShipRecord({
      id, name: `Claude-${++model.shipCounter}`, provider: 'claude', project: projectId,
      kind: sidechain ? 'drone' : 'main', lastEvent: ts, session,
    });
    if (catchup) ship.seenAt = Date.now();
    model.ships.set(id, ship);
    queue(model, { type: 'ship-spawned', ship: liveShip(ship) });
    pushFeed(model, 'spawn', `${ship.name} entered ${project ? project.name : projectId}`, projectId);
  }
  return ship;
}

/**
 * A drone for a Claude Task/Agent call; it docks again on the call's result.
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {LiveShip} parent
 * @param {any} toolUseId
 * @param {number} ts
 */
function spawnDrone(model, project, parent, toolUseId, ts) {
  if (!toolUseId) return;
  const id = `drone:${toolUseId}`;
  if (model.ships.has(id)) return;
  const drone = createShipRecord({
    id, name: `Claude-${++model.shipCounter}`, provider: 'claude', project: project.id, kind: 'drone',
    parentName: parent.name, lastEvent: ts, local: parent.local === true, model: parent.model,
    parentSession: parent.session || null,
  });
  model.ships.set(id, drone);
  queue(model, { type: 'ship-spawned', ship: liveShip(drone) });
  pushFeed(model, 'spawn', `${parent.name} launched ${drone.name} in ${project.name}`, project.id);
}

/**
 * Announces a ship's model facts when they change.
 * @param {LiveModel} model
 * @param {LiveShip | null} ship
 * @param {{ local?: unknown, model?: unknown }} facts
 */
function setModel(model, ship, facts) {
  if (ship && assignModel(ship, facts)) queue(model, { type: 'ship-updated', ship: liveShip(ship) });
}

/**
 * The ship of a Codex, Signal or local-server session, named from its provider's own counter.
 * @param {LiveModel} model
 * @param {unknown} providerValue
 * @param {string} projectId
 * @param {string} sessionId
 * @param {string} kind
 * @param {number} ts
 * @param {string | null | undefined} parentSessionId
 * @param {{ local?: boolean, model?: string | null, label?: string, detail?: string | null }} [facts]
 *   what the source knows at spawn; a `label` names the ship family (`Ollama-1`). Names count per label.
 * @returns {LiveShip | null}
 */
function ensureProviderShip(model, providerValue, projectId, sessionId, kind, ts, parentSessionId, facts = {}) {
  const provider = normalizeProvider(providerValue);
  if (!projectId || !sessionId || !model.projects.has(projectId)) return null;
  const id = `ship:${provider}:${sessionId}`;
  let ship = model.ships.get(id);
  if (!ship) {
    const labels = { claude: 'Claude', codex: 'Codex' };
    const label = facts.label || labels[provider] || 'Signal';
    const next = (model.providerCounters.get(label) || 0) + 1;
    model.providerCounters.set(label, next);
    const parent = parentSessionId ? model.ships.get(`ship:${provider}:${parentSessionId}`) : null;
    ship = createShipRecord({
      id, name: `${label}-${next}`, provider, project: projectId,
      kind: kind === 'drone' ? 'drone' : 'main', parentName: parent ? parent.name : null, lastEvent: ts,
      local: facts.local === true, model: facts.model || null, detail: facts.detail || null,
      session: sessionId, parentSession: parentSessionId || null,
    });
    model.ships.set(id, ship);
    queue(model, { type: 'ship-spawned', ship: liveShip(ship) });
    const project = model.projects.get(projectId);
    pushFeed(model, 'spawn', `${ship.name} entered ${project ? project.name : projectId}`, projectId);
  } else {
    ship.project = projectId;
    if (kind === 'drone') {
      ship.kind = 'drone';
      ship.parentSession = parentSessionId || ship.parentSession;
    }
  }
  return ship;
}

/**
 * Opens a tool call on a ship; past the limit the oldest open call is forgotten.
 * @param {LiveModel} model
 * @param {LiveShip} ship
 * @param {any} pendingId
 * @param {any} tool
 * @param {number} ts
 */
function addPending(model, ship, pendingId, tool, ts) {
  ship.pending.set(pendingId, { tool, ts });
  model.pendingIndex.set(pendingId, ship.id);
  while (ship.pending.size > PENDING_LIMIT) {
    const oldestId = ship.pending.keys().next().value;
    ship.pending.delete(oldestId);
    if (model.pendingIndex.get(oldestId) === ship.id) model.pendingIndex.delete(oldestId);
  }
}

/**
 * Closes a provider tool call and announces its ship.
 * @param {LiveModel} model
 * @param {string} pendingId
 * @param {number} ts
 */
function clearPending(model, pendingId, ts) {
  const ownerId = model.pendingIndex.get(pendingId);
  if (!ownerId) return;
  const owner = model.ships.get(ownerId);
  if (owner) {
    owner.pending.delete(pendingId);
    owner.lastEvent = Math.max(owner.lastEvent, ts);
    queue(model, { type: 'ship-updated', ship: liveShip(owner) });
  }
  model.pendingIndex.delete(pendingId);
}

/**
 * Warps out every ship idle past its window. A ship asking a question or waiting for permission
 * stays up to an hour.
 * @param {LiveModel} model
 * @param {number} now
 */
function departIdleShips(model, now) {
  for (const [id, ship] of model.ships) {
    if (ship.kind !== 'drone' && needsYou(ship.attention) && now - ship.lastEvent <= ATTENTION_LINGER_MS) {
      continue;
    }
    const timeout = ship.kind === 'drone' ? DRONE_TIMEOUT_MS : ACTIVE_WINDOW_MS;
    // Edits its session's helpers made after its turn ended keep it, and its visit ends after them.
    const seen = Math.max(ship.lastEvent, ship.helperEditAt || 0);
    if (now - seen > timeout) {
      ship.lastEvent = seen;
      for (const toolUseId of ship.pending.keys()) {
        if (model.pendingIndex.get(toolUseId) === id) model.pendingIndex.delete(toolUseId);
      }
      departShip(model, ship, now, 'warped out');
    }
  }
}

/**
 * A ship leaves: out of the map, announced, and in the feed with why. Its record stays readable
 * until the batch has gone out.
 * @param {LiveModel} model
 * @param {LiveShip} ship
 * @param {number} ts
 * @param {string} reason
 */
function departShip(model, ship, ts, reason) {
  model.ships.delete(ship.id);
  model.departed.set(ship.id, ship);
  queue(model, { type: 'ship-departed', shipId: ship.id, ts });
  pushFeed(model, 'depart', `${ship.name} ${reason}`, ship.project);
}

/**
 * Whether an agent is working in the project.
 * @param {LiveModel['ships']} ships
 * @param {string} projectId
 */
function projectHasShips(ships, projectId) {
  for (const ship of ships.values()) if (ship && ship.project === projectId) return true;
  return false;
}

module.exports = {
  ensureShip,
  claudeShipId,
  spawnDrone,
  setModel,
  ensureProviderShip,
  addPending,
  clearPending,
  departIdleShips,
  departShip,
  projectHasShips,
};
