// @ts-check
'use strict';

// A verified edit grows its project: one build in the edited file's top-level folder.

const path = require('path');
const { relativeInside } = require('../path-safety');
const { bucketOf, countBuild } = require('../build-buckets');
const { queue, pushFeed } = require('./events');
const { countBuild: countHistogramBuild } = require('../shared/build-histogram');
const { wholeCount } = require('../shared/values');
const { uncountedBuildFiles } = require('../universe/builds');

/** @import { CountedBuilds, LiveModel, LiveProject, LiveShip } from '../../types/live-model' */

// Counts an edit to a file inside the project; catchup counts it without announcing it.
/**
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {LiveShip} ship
 * @param {string} rel
 * @param {number} ts
 * @param {boolean} catchup
 */
function addBuild(model, project, ship, rel, ts, catchup) {
  const bucket = bucketOf(rel, path.sep);
  const { key, isNew } = countBuild(project, bucket);
  project.totalBuilds = wholeCount(project.totalBuilds + 1);
  ship.builds = wholeCount(ship.builds + 1);
  model.systemCache.delete(project.id);
  countHistogramBuild(model.buildHistogram, ts);
  if (catchup) return;
  queue(model, { type: 'build', project: project.id, bucket, key, file: rel, shipId: ship.id, isNew, ts });
  if (isNew) pushFeed(model, 'form', `Planet formation started: ${bucket} in ${project.name}`, project.id);
  pushFeed(model, 'build', `${ship.name} building ${rel} in ${project.name}`, project.id);
}

/**
 * The files of one Codex build that its session has yet to count (uncountedBuildFiles).
 * @param {LiveModel} model
 * @param {LiveShip} ship
 * @param {CountedBuilds} counted
 * @param {{ callId?: unknown, id?: unknown, ts?: unknown, files?: unknown, success?: unknown }} signal
 * @param {number} ts
 * @param {boolean} catchup
 */
function applyProviderBuildFiles(model, ship, counted, signal, ts, catchup) {
  const project = model.projects.get(ship.project);
  if (!project) return;
  const seen = new Set();
  for (const item of uncountedBuildFiles(counted, project, signal)) {
    const filePath = typeof item === 'string' ? item : (item && (item.movePath || item.path));
    const rel = relativeInside(project.path, filePath);
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    addBuild(model, project, ship, rel, ts, catchup);
  }
}

module.exports = { addBuild, applyProviderBuildFiles };
