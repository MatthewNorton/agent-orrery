// @ts-check
'use strict';

// The live event stream. An event takes its seq when it is queued, so call order is event
// order; the batch goes out on the next flush (once per scan, poll or sweep).

/**
 * @import { FeedEntry, FeedKind } from '../../types/contract'
 * @import { LiveModel } from '../../types/live-model'
 */

const { oneLine } = require('../shared/ids');

const FEED_LIMIT = 60;

/**
 * @param {LiveModel} model
 * @param {any} event
 */
function queue(model, event) {
  event.seq = ++model.eventSequence;
  model.pending.push(event);
}

/**
 * @param {LiveModel} model
 * @param {FeedKind} kind
 * @param {string} text
 * @param {string} projectId
 */
function pushFeed(model, kind, text, projectId) {
  // Security: a feed line names folders, files and projects, which are a transcript's or a disk's
  // text; the feed shows every line as one plain line.
  const entry = { kind, text: oneLine(text), project: projectId, ts: Date.now() };
  model.feed.push(entry);
  if (model.feed.length > FEED_LIMIT * 2) model.feed = model.feed.slice(-FEED_LIMIT);
  queue(model, { type: 'feed', entry });
}

/**
 * A problem the viewer should see: once per text, in the console and the feed, and kept for the
 * snapshot. No system to jump to: the problem is a provider's (live/drift.js and the sources) or
 * the ship's log's (trail/log.js, tagged `trail`), not a project's.
 * @param {LiveModel} model
 * @param {string} text
 * @param {string} [tag] the console's
 */
function warnOnce(model, text, tag = 'providers') {
  const line = oneLine(text); // the one text the snapshot, the console and the feed all carry
  if (model.providerWarnings.has(line)) return;
  model.providerWarnings.add(line);
  console.warn(`[${tag}] ${line}`);
  pushFeed(model, 'warning', line, '');
}

/** @param {LiveModel} model */
function flush(model) {
  if (model.pending.length === 0) return;
  const batch = model.pending;
  model.pending = [];
  model.publish(batch);
  model.departed.clear();
}

/**
 * The feed a snapshot carries.
 * @param {LiveModel} model
 * @returns {FeedEntry[]}
 */
function recentFeed(model) {
  return model.feed.slice(-FEED_LIMIT);
}

module.exports = { FEED_LIMIT, queue, pushFeed, warnOnce, flush, recentFeed };
