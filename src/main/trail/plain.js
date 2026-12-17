// @ts-check
'use strict';

// The ship's log's small words, shared by its wordings (trail/words.js, trail/did.js) and the
// export (trail/markdown.js): a time of day and a day, a count, a duration, a file or planet name
// as one plain line with a cap (`plainLine`, shared/values.js), and what a tool call that is not an
// edit did, the one wording for a Timeline row and the summary. Times are this machine's local time.

const { plainLine } = require('../shared/values');

/** @import { TrailProvider } from '../../types/trail' */

const NAME_CHARS = 64;
const FILE_CHARS = 120;
const MIN = 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** @type {Record<string, string>} a tool call that is not an edit, by its ship status */
const CALLS = {
  Exploring: 'read or searched files', 'Gathering Resources': 'ran commands', Scanning: 'used the web',
  Delegating: 'delegated', Planning: 'planned', Working: 'used other tools',
};
// An edit call counted as work, not as a build: Claude Code's when no file of the project could be
// placed for it (a file outside it, or a call that names none the log reads); a Codex patch is one
// each time, its files build crumbs as well.
/** @type {Record<TrailProvider, string>} */
const EDIT_CALLS = { claude: 'edited other files', codex: 'applied patches' };

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
/** @param {number} ts @returns {string} the time of day, 14:02 */
const clock = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** @param {number} ts @returns {string} the day, Dec 16 */
const dayLabel = (ts) => { const d = new Date(ts); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
/** @param {number} ts @returns {string} the day, 2026-12-16 */
const isoDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const plural = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** @param {string} line @returns {string} the line with its first letter a capital */
const capital = (line) => line.charAt(0).toUpperCase() + line.slice(1);

/** @param {number} ms @returns {string} how long, as 4 min or 2 h 5 min */
function duration(ms) {
  const minutes = Math.floor(Math.max(0, ms) / MIN);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return hours % 24 ? `${Math.floor(hours / 24)} d ${hours % 24} h` : `${Math.floor(hours / 24)} d`;
}

// Security: a name made only of characters plainLine takes out (format characters, a bidi
// override) is named by fixed words, never shown empty.
/** @param {string} name a file relative to its project, its end kept when cut */
const fileName = (name) => plainLine(name, FILE_CHARS, true) || 'unnamed file';
/** @param {string} bucket a planet's folder, as a row, a route stop and the summary name it */
const planetName = (bucket) => plainLine(bucket, NAME_CHARS) || 'unnamed folder';

/** @param {string} status a ship status @param {TrailProvider} provider @returns {string} what a call of it did */
const callWords = (status, provider) => (status === 'Building' ? EDIT_CALLS[provider] || EDIT_CALLS.claude : CALLS[status] || CALLS.Working);

/** Adds a work crumb's counts per status to `into`. @param {Map<string, number>} into @param {Partial<Record<string, number>>} counts */
function addCounts(into, counts) {
  for (const [status, n] of Object.entries(counts)) into.set(status, (into.get(status) || 0) + (n || 0));
}

/** @param {Map<string, number>} counts @returns {[string, number][]} the statuses counted, commonest first; of two as common, the one counted first */
const commonest = (counts) => [...counts].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);

module.exports = {
  NAME_CHARS, clock, dayLabel, isoDay, plural, capital, duration, fileName, planetName, callWords, addCounts, commonest,
};
