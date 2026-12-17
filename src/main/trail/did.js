// @ts-check
'use strict';

// What a session did, from all of its crumbs (not only the rows the panel gets): TrailSessionView
// `did`, the one shape the SHIP'S LOG panel and the Markdown export both draw. Its edits by planet,
// in the order it first edited each, with the files it edited there newest first; then one line for
// its other tool calls, one for its waits and one for its drones, each '' when it has nothing to say.
// A work crumb holds only a count per ship status, so the tool line counts kinds of call (a read and
// a search are one kind) and never names a file, a command or a search.
// Security: a file or planet name is one plain line with a cap (trail/plain.js) in a field of its
// own, never inside a sentence, so the export sets each in a code span of its own.

const { plural, duration, fileName, planetName } = require('./plain');

/**
 * @import { PlanetKey, ShipStatus } from '../../types/contract'
 * @import { TrailDid, TrailDidPlanet, TrailEnding, TrailSession } from '../../types/trail'
 * @typedef {{ key: PlanetKey | null, bucket: string, files: Map<string, number>, edits: number, formed: boolean }} PlanetEdits
 *   a planet's edits across the session: each file with its newest edit's time
 * @typedef {{ closed: number, ms: number, open: number }} WaitSum
 */

/** @type {[ShipStatus, string][]} a tool call that is not an edit, by its status (an edit call: EDIT_CALLS), in the order a tie keeps */
const TOOLS = [
  ['Exploring', 'read or searched files'], ['Gathering Resources', 'ran commands'], ['Scanning', 'used the web'],
  ['Delegating', 'delegated'], ['Planning', 'planned'], ['Building', ''], ['Working', 'used other tools'],
];
// An edit call counted as work: Claude Code's only when it edits no file in the project (else it is a
// build crumb), every Codex patch (its files come as build crumbs too, so the planets hold them).
/** @type {Record<TrailSession['provider'], string>} */
const EDIT_CALLS = { claude: 'made other edits', codex: 'made edit calls' };
const TIMES = ['', 'once', 'twice'];

/** @param {string} line @returns {string} the line with its first letter a capital */
const capital = (line) => line.charAt(0).toUpperCase() + line.slice(1);

/**
 * One planet's line: its edits and files, and whether the session formed it; edits no planet holds
 * (key null) are "off the map", their files named unless the home-folder rule kept none.
 * @param {PlanetEdits} group @param {number} fileCap
 * @returns {TrailDidPlanet}
 */
function planetLine({ key, bucket, files, edits, formed }, fileCap) {
  // Newest edit first; of two at one time, the one edited later in the session.
  const names = [...files].reverse().sort((a, b) => b[1] - a[1]).map(([file]) => fileName(file));
  const where = names.length ? ` to ${plural(names.length, 'file')}` : '';
  const words = key === null ? `${plural(edits, 'edit')}${where} off the map` : `${formed ? 'Formed it with ' : ''}${plural(edits, 'edit')}${where}`;
  return {
    key, planet: key === null ? null : planetName(bucket), words: capital(words),
    files: names.slice(0, fileCap), more: Math.max(0, names.length - fileCap), edits, formed: key !== null && formed,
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
  /** @type {PlanetEdits | null} */
  let offMap = null;
  /** @type {Map<string, number>} */
  const tools = new Map();
  /** @type {Record<'owner' | 'stalled', WaitSum>} */
  const waits = { owner: { closed: 0, ms: 0, open: 0 }, stalled: { closed: 0, ms: 0, open: 0 } };
  const drones = { launched: 0, returned: 0, 'timed-out': 0 };
  for (const crumb of session.crumbs) {
    if (crumb.kind === 'build') {
      // A planet is its key and folder, as a row and a route stop have it: case-twin folders share a key.
      const id = JSON.stringify([crumb.key, crumb.bucket]);
      let group = crumb.key === null ? offMap : planets.get(id);
      if (!group) {
        group = { key: crumb.key, bucket: crumb.bucket, files: new Map(), edits: 0, formed: false };
        if (crumb.key === null) offMap = group;
        else planets.set(id, group);
      }
      group.edits += crumb.count;
      group.formed = group.formed || crumb.isNew;
      if (crumb.file !== null) {
        group.files.delete(crumb.file); // kept in the order last edited
        group.files.set(crumb.file, crumb.until);
      }
    } else if (crumb.kind === 'work') {
      for (const [status, n] of Object.entries(crumb.counts)) tools.set(status, (tools.get(status) || 0) + n);
    } else if (crumb.kind === 'wait') {
      const sum = waits[crumb.reason === 'stalled' ? 'stalled' : 'owner'];
      if (crumb.until === null) sum.open++;
      else { sum.closed++; sum.ms += Math.max(0, crumb.until - crumb.ts); }
    } else if (crumb.kind === 'drone') {
      drones[crumb.state]++;
    }
  }
  const listed = [...planets.values()].slice(0, planetCap).map((group) => planetLine(group, fileCap));
  // A Claude Code Task or Agent call is a drone the drones line counts: only the delegations past them are said here.
  tools.set('Delegating', Math.max(0, (tools.get('Delegating') || 0) - drones.launched));
  const toolParts = TOOLS.filter(([status]) => tools.get(status)).sort((a, b) => (tools.get(b[0]) || 0) - (tools.get(a[0]) || 0))
    .map(([status, words]) => `${status === 'Building' ? EDIT_CALLS[session.provider] : words} ×${tools.get(status)}`);
  const waitParts = [
    waitPart(waits.owner, 'waited on you', 'waiting on you now', ending === 'waiting'),
    waitPart(waits.stalled, 'seemed stuck', 'seems stuck now', ending === 'stuck'),
  ];
  const droneParts = [[drones.launched, 'sent'], [drones.returned, 'came back'], [drones['timed-out'], 'timed out']]
    .filter(([n]) => n).map(([n, words]) => `${n} ${words}`);
  return {
    planets: offMap ? [...listed, planetLine(offMap, fileCap)] : listed,
    morePlanets: Math.max(0, planets.size - planetCap),
    noEdits: planets.size || offMap ? '' : 'Made no edits',
    tools: capital(toolParts.join(', ')),
    waits: capital(waitParts.filter(Boolean).join(' · ')),
    drones: droneParts.length ? `Drones: ${droneParts.join(', ')}` : '',
  };
}

module.exports = { didOf };
