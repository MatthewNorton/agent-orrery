#!/usr/bin/env node
// @ts-check
// Records the browser demo's data feed (web-demo/feed.json) from the real main-process Tracker.
//
// Builds the synthetic universe (scripts/lib/synthetic-profile.mjs), runs the Tracker over it in
// plain Node (no Electron, no window), lets the live sessions work for a warm-up, then records
// what main would send over the `window.AU` bridge: the snapshot, every system (with its ship's
// log) and planet the renderer can ask for, and one cycle of event and `trail` batches with their
// offsets. The page's stand-in
// bridge (web-demo/bridge.js) replays that cycle in a loop. Paths of the throwaway profile are
// rewritten to an invented home folder before anything is written.
//
// Usage: node scripts/capture-web-demo.mjs [--out <file>] [--cycle <minutes>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createSyntheticProfile } from './lib/synthetic-profile.mjs';
import { scanText } from './leak-check.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FAKE_ROOT = '/home/you';
export const FEED_VERSION = 2;
const WARM_UP_MS = 9_000;
const STEP_MS = 2_500;

/** The forms a folder takes in main's output: as written, with forward slashes, and as a Claude slug. */
function rootForms(root) {
  const forward = root.replace(/\\/g, '/');
  const slug = root.replace(/[^A-Za-z0-9]/g, '-');
  return [
    { from: root, to: FAKE_ROOT }, { from: forward, to: FAKE_ROOT },
    { from: slug, to: FAKE_ROOT.replace(/[^A-Za-z0-9]/g, '-') },
  ].sort((a, b) => b.from.length - a.from.length);
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every string in `value` with the profile's folder swapped for FAKE_ROOT, in any case, and every
 * path in forward slashes, so the invented universe reads as one POSIX home folder (a Windows
 * galaxy key becomes a POSIX one). The synthetic profile writes no backslash of its own. Keys are
 * rewritten too: systems and planets are keyed by project id.
 * @param {unknown} value @param {string} root
 */
export function scrubPaths(value, root) {
  const forms = rootForms(root).map((f) => ({ re: new RegExp(escapeRe(f.from), 'gi'), to: f.to }));
  const fix = (text) => {
    let out = text;
    for (const f of forms) out = out.replace(f.re, f.to);
    if (out !== text) out = out.replace(/^path:win:/, 'path:posix:');
    return out.replace(/\\/g, '/');
  };
  const walk = (v) => {
    if (typeof v === 'string') return fix(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [fix(k), walk(x)]));
    return v;
  };
  return walk(value);
}

/**
 * What must never reach the feed: leak-check's findings, plus the capturing machine's own user
 * name and home folder and the throwaway folder's name, in any case.
 * @param {string} text @param {{ root: string, user?: string, home?: string }} where
 */
export function feedLeaks(text, { root, user = '', home = '' }) {
  const found = scanText(text, 'feed').map((f) => `${f.rule}: ${f.match}`);
  const lower = text.toLowerCase();
  // win32: either separator ends a folder name, whichever machine reads the path.
  const words = [path.win32.basename(root), home, home.replace(/\\/g, '/'), user.length > 2 ? user : ''];
  for (const word of words) if (word && lower.includes(word.toLowerCase())) found.push(`contains ${JSON.stringify(word)}`);
  return found;
}

/** Every planet the renderer can open: the ones each system draws, and every key in Project.planets. */
function planetNames(system, project) {
  return [...new Set([...(system ? system.planets.map((p) => p.name) : []), ...(project.planets || [])])];
}

/** @import { AUEvent, Snapshot, SystemData } from '../src/types/contract' */

/**
 * Why the bridge could not replay a recording, or null. It answers every system and planet as
 * read just after the snapshot (by `answersAt`) and sends what came after the snapshot, in order.
 * So a recording is refused when it lacks an event; when a build or a change of the ship's log
 * came before those answers were read (the answers hold it already: it would be counted twice,
 * or sent with a revision the page has); and when a planet forms or a project is added in it
 * (the bridge has no answer for either).
 * @param {{ snapshot: Pick<Snapshot, 'eventSequence'>, answersAt: number,
 *   systems: Record<string, Pick<SystemData, 'trail'> | null>, batches: { at: number, events: AUEvent[] }[] }} feed
 * @returns {string | null}
 */
export function unreplayable(feed) {
  if (!Number.isFinite(feed.answersAt)) return 'the recording does not say when its answers were read';
  const answeredRev = Math.max(0, ...Object.values(feed.systems).map((system) => system?.trail?.rev ?? 0));
  let seq = feed.snapshot.eventSequence;
  for (const batch of feed.batches) {
    for (const ev of batch.events) {
      if (ev.type === 'trail') { // numbered by the log's revision, not the model's sequence
        if (ev.rev <= answeredRev) return "the ship's log changed while the systems were read";
        continue;
      }
      if (ev.seq !== ++seq) return `event ${seq} is missing from the recording`;
      if (ev.type === 'project-added') return 'a project was added during the recording';
      if (ev.type !== 'build') continue;
      if (ev.isNew) return 'a planet formed during the recording';
      if (batch.at <= feed.answersAt) return 'a build came while the systems and planets were read';
    }
  }
  return null;
}

/**
 * Keeps the batches it is handed from `start()` until `cycleMs` later, each with its ms since
 * `start()`: the moment `start()` returns is the recording's `capturedAt`.
 * @param {number} cycleMs
 * @param {() => number} [now]
 */
export function createRecorder(cycleMs, now = Date.now) {
  /** @type {{ at: number, events: AUEvent[] }[]} */
  const batches = [];
  /** @type {number | null} */
  let since = null;
  return {
    batches,
    start() { since = now(); return since; },
    stop() { since = null; },
    /** @param {AUEvent[]} batch */
    record(batch) {
      if (since === null) return;
      const at = now() - since;
      if (at < cycleMs) batches.push({ at, events: batch });
    },
  };
}

/** @param {{ cycleMs: number }} options */
export async function captureFeed({ cycleMs }) {
  // Main words the ship's log's clock times in the process's time zone. Recorded in UTC, the
  // bridge can turn them to any viewer's.
  process.env.TZ = 'UTC';
  if (new Date().getTimezoneOffset() !== 0) throw new Error('the capture words its clock times in UTC, and this Node kept its own time zone');
  const profile = createSyntheticProfile({ prefix: 'agent-orrery-web-demo-' });
  const { Tracker } = require(path.join(ROOT, 'src', 'main', 'tracker.js'));
  const { createReplayControl } = require(path.join(ROOT, 'src', 'main', 'replay-control.js'));
  const tracker = new Tracker(profile.statePath, {
    claudeProjectsDir: path.join(profile.root, '.claude', 'projects'),
    codexSessionDirs: [path.join(profile.root, '.codex', 'sessions'), path.join(profile.root, '.codex', 'archived_sessions')],
    providerConfigPath: path.join(profile.root, 'no-providers.json'),
  });
  const recorder = createRecorder(cycleMs);
  tracker.on('events', recorder.record);
  tracker.on('trail', recorder.record); // the ship's log's updates go to the page as batches too
  try {
    tracker.start();
    for (let t = 0; t < WARM_UP_MS; t += STEP_MS) { profile.appendActivity(); await sleep(STEP_MS); }
    tracker.pollFiles();
    // From here every batch is recorded: the snapshot and the first of them are one moment.
    // Builds come only from appendActivity, so none arrives while the answers below are read;
    // a recording in which one did is refused (unreplayable).
    const capturedAt = recorder.start();
    // What main answers the page in LIVE: the snapshot with its stream and playback, and each
    // system with its ship's log.
    const answers = createReplayControl({ tracker, activeSource: tracker, streamEpoch: 1 });
    const snapshot = answers.visibleSnapshot();
    /** @type {Record<string, any>} */
    const systems = {};
    /** @type {Record<string, Record<string, any>>} */
    const planets = {};
    for (const project of snapshot.projects) {
      const system = answers.visibleSystem(project.id);
      systems[project.id] = system;
      planets[project.id] = {};
      for (const name of planetNames(system, project)) {
        const planet = await tracker.getPlanet(project.id, name);
        if (!planet) continue;
        // The bridge supplies the current project. The looping feed has no live settlement log.
        const { project: _project, settlement: _settlement, ...recorded } = planet;
        planets[project.id][name] = recorded;
      }
    }
    const answersAt = Date.now() - capturedAt;
    while (Date.now() - capturedAt < cycleMs) { profile.appendActivity(); await sleep(STEP_MS); }
    recorder.stop();
    const raw = { version: FEED_VERSION, capturedAt, answersAt, cycleMs, snapshot, systems, planets, batches: recorder.batches };
    const reason = unreplayable(raw);
    if (reason) throw new Error(`${reason}: record again`);
    return { feed: scrubPaths(raw, profile.root), root: profile.root };
  } finally {
    tracker.stop();
    profile.dispose();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
  };
  const out = path.resolve(arg('--out', path.join(ROOT, 'web-demo', 'feed.json')));
  // Whole minutes: the bridge moves the log's clock words a loop at a time.
  const cycleMs = Math.max(1, Math.ceil(Number(arg('--cycle', '1'))) || 1) * 60_000;
  const { feed, root } = await captureFeed({ cycleMs });
  const text = JSON.stringify(feed);
  const leaks = feedLeaks(text, { root, user: os.userInfo().username, home: os.homedir() });
  if (leaks.length) {
    console.error(`refusing to write the feed:\n  ${leaks.join('\n  ')}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text + '\n');
  const events = feed.batches.reduce((n, b) => n + b.events.length, 0);
  console.log(`wrote ${path.relative(ROOT, out)}: ${feed.snapshot.projects.length} projects, ` +
    `${feed.snapshot.ships.length} ships, ${feed.batches.length} batches / ${events} events, ${(text.length / 1024).toFixed(1)} KB`);
}
