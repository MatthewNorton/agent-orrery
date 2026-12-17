// @ts-check
'use strict';

// What a session did, from all of its crumbs (not only the rows the panel gets): TrailSessionView
// `did`, the one shape the SHIP'S LOG panel and the Markdown export both draw. Its edits by planet,
// in the order it first edited each, with the files it edited there newest first, then the edits no
// planet holds; then its lines in the order to show them, only those with something to say: its
// other tool calls, its waits, its drones. A work crumb holds only a count per ship status, so the
// tool line counts kinds of call (a read and a search are one kind, plain.js callWords, worded as
// the Timeline's rows) and never names a file, a command or a search.
// Security: a file or planet name is one plain line with a cap (trail/plain.js) in a field of its
// own, never inside a sentence, so the export sets each in a code span of its own.

const { addCounts, callWords, capital, commonest, duration, fileName, planetName, plural } = require('./plain');

/**
 * @import { PlanetKey } from '../../types/contract'
 * @import { TrailDid, TrailDidLine, TrailDidPlanet, TrailEnding, TrailSession } from '../../types/trail'
 * @typedef {{ key: PlanetKey | null, bucket: string, files: Map<string, number>, edits: number, formed: boolean }} PlanetEdits
 *   a planet's edits across the session: each file with its newest edit's time
 * @typedef {{ closed: number, ms: number, open: number }} WaitSum
 */

const TIMES = ['', 'once', 'twice'];

/**
 * One planet's line: its edits and files, and whether the session formed it. Edits no planet holds
 * (key null) that name a file are "off the map"; those the home-folder rule kept no file for
 * (trail/recorder.js) are only counted, since a planet grew but the log does not know which.
 * @param {PlanetEdits} group @param {number} fileCap
 * @returns {TrailDidPlanet}
 */
function planetLine({ key, bucket, files, edits, formed }, fileCap) {
  // Newest edit first; of two at one time, the one edited later in the session.
  const names = [...files].reverse().sort((a, b) => b[1] - a[1]).map(([file]) => file);
  const where = names.length ? ` to ${plural(names.length, 'file')}` : '';
  const words = key !== null ? `${formed ? 'Formed it with ' : ''}${plural(edits, 'edit')}${where}`
    : names.length ? `${plural(edits, 'edit')}${where} off the map` : `made ${plural(edits, 'edit')}`;
  return {
    key, planet: key === null ? null : planetName(bucket), words: capital(words),
    files: names.slice(0, fileCap).map(fileName), more: Math.max(0, names.length - fileCap),
  };
}

/**
 * Waits of one kind: those over, timed, and those whose end the log did not see; one still open is
 * said as now only while a ship flies the session waiting so (its ending, trail/words.js).
 * @param {WaitSum} sum @param {string} past @param {string} now @param {boolean} isNow
 * @returns {string}
 */
function waitPart({ closed, ms, open }, past, now, isNow) {
  const current = isNow && open ? 1 : 0;
  const unseen = open - current, times = closed + unseen;
  const timed = closed ? `, ${duration(ms)}${closed > 1 ? ' in all' : ''}` : '';
  const tail = !unseen ? '' : unseen === times ? ', no end seen' : `, ${unseen} with no end seen`;
  const said = times ? `${past} ${TIMES[times] || `${times} times`}${timed}${tail}` : '';
  return [said, current ? now : ''].filter(Boolean).join('; ');
}

/**
 * @param {TrailSession} session
 * @param {{ files: number, planets: number }} caps a planet's first files, and the first planets
 * @param {TrailEnding} ending how the session ended, as its view says (trail/words.js endingOf)
 * @returns {TrailDid}
 */
function didOf(session, { files: fileCap, planets: planetCap }, ending) {
  /** @type {Map<string, PlanetEdits>} */
  const planets = new Map();
  /** @type {Map<string, PlanetEdits>} edits no planet holds: named, then those the home-folder rule kept no file for */
  const offMap = new Map();
  /** @type {Map<string, number>} */
  const tools = new Map();
  /** @type {Record<'owner' | 'stalled', WaitSum>} */
  const waits = { owner: { closed: 0, ms: 0, open: 0 }, stalled: { closed: 0, ms: 0, open: 0 } };
  const drones = { launched: 0, returned: 0, 'timed-out': 0 };
  for (const crumb of session.crumbs) {
    if (crumb.kind === 'build') {
      // A planet is its key and folder, as a row and a route stop have it: case-twin folders share a key.
      const into = crumb.key === null ? offMap : planets;
      const id = crumb.key === null ? (crumb.file === null ? 'unnamed' : 'named') : JSON.stringify([crumb.key, crumb.bucket]);
      let group = into.get(id);
      if (!group) {
        group = { key: crumb.key, bucket: crumb.bucket, files: new Map(), edits: 0, formed: false };
        into.set(id, group);
      }
      group.edits += crumb.count;
      group.formed = group.formed || crumb.isNew;
      if (crumb.file !== null) {
        group.files.delete(crumb.file); // kept in the order last edited
        group.files.set(crumb.file, crumb.until);
      }
    } else if (crumb.kind === 'work') {
      addCounts(tools, crumb.counts);
    } else if (crumb.kind === 'wait') {
      const sum = waits[crumb.reason === 'stalled' ? 'stalled' : 'owner'];
      if (crumb.until === null) sum.open++;
      else { sum.closed++; sum.ms += Math.max(0, crumb.until - crumb.ts); }
    } else if (crumb.kind === 'drone') {
      drones[crumb.state]++;
    }
  }
  const listed = [...planets.values()].slice(0, planetCap);
  // A Claude Code Task or Agent call is a drone the drones line counts: only the delegations past them are said here.
  if (tools.has('Delegating')) tools.set('Delegating', Math.max(0, (tools.get('Delegating') || 0) - drones.launched));
  const toolParts = commonest(tools).map(([status, n]) => `${callWords(status, session.provider)} ×${n}`);
  const waitParts = [
    waitPart(waits.owner, 'waited on you', 'waiting on you now', ending === 'waiting'),
    waitPart(waits.stalled, 'seemed stuck', 'seems stuck now', ending === 'stuck'),
  ];
  const droneParts = [[drones.launched, 'sent'], [drones.returned, 'came back'], [drones['timed-out'], 'timed out']]
    .filter(([n]) => n).map(([n, words]) => `${n} ${words}`);
  /** @type {TrailDidLine[]} */
  const lines = [
    { kind: 'tools', words: capital(toolParts.join(', ')) },
    { kind: 'waits', words: capital(waitParts.filter(Boolean).join(' · ')) },
    { kind: 'drones', words: droneParts.length ? `Drones: ${droneParts.join(', ')}` : '' },
  ];
  return {
    planets: [...listed, offMap.get('named'), offMap.get('unnamed')].filter((group) => group !== undefined)
      .map((group) => planetLine(group, fileCap)),
    morePlanets: Math.max(0, planets.size - planetCap),
    lines: lines.filter((line) => line.words),
  };
}

module.exports = { didOf };
