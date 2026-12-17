// @ts-check
'use strict';

// A verified edit grows its project: one build in the edited file's top-level folder.

const path = require('path');
const { bucketOf, countBuild, projectFileOf } = require('../build-buckets');
const { queue, pushFeed } = require('./events');
const { countBuild: countHistogramBuild } = require('../shared/build-histogram');
const { wholeCount } = require('../shared/values');
const { buildFeedLine, uncountedBuildFiles } = require('../universe/builds');

/** @import { CountedBuilds, LiveModel, LiveProject, LiveShip } from '../../types/live-model' */

// Counts an edit to a file inside the project; catchup counts it without announcing it.
/**
 * @param {LiveModel} model
 * @param {LiveProject} project
 * @param {LiveShip} ship
 * @param {string} edited the file's path inside the project
 * @param {number} ts
 * @param {boolean} catchup
 */
function addBuild(model, project, ship, edited, ts, catchup) {
  const rel = projectFileOf(project, edited, path.sep);
  const bucket = bucketOf(rel, path.sep);
  const { key, isNew } = countBuild(project, bucket);
  project.totalBuilds = wholeCount(project.totalBuilds + 1);
  ship.builds = wholeCount(ship.builds + 1);
  model.systemCache.delete(project.id);
  countHistogramBuild(model.buildHistogram, ts);
  if (catchup) return;
  queue(model, { type: 'build', project: project.id, bucket, key, file: rel, shipId: ship.id, isNew, ts });
  if (isNew) pushFeed(model, 'form', `Planet formation started: ${bucket} in ${project.name}`, project.id);
  pushFeed(model, 'build', buildFeedLine(ship.name, rel, project.name), project.id);
}

/**
 * The files of one Codex build that its session has yet to count (uncountedBuildFiles).
 * @param {LiveModel} model
 * @param {LiveShip} ship
 * @param {CountedBuilds} counted
 * @param {{ callId?: unknown, id?: unknown, files?: unknown, success?: unknown }} signal
 * @param {number} ts the signal's time, or the time it was read when it has none
 * @param {boolean} catchup
 */
function applyProviderBuildFiles(model, ship, counted, signal, ts, catchup) {
  const project = model.projects.get(ship.project);
  if (!project) return;
  for (const rel of uncountedBuildFiles(counted, project, signal, ts)) {
    addBuild(model, project, ship, rel.replaceAll('/', path.sep), ts, catchup);
  }
}

module.exports = { addBuild, applyProviderBuildFiles };
