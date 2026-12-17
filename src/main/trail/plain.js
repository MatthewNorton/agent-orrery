// @ts-check
'use strict';

// The ship's log's small words, shared by its wordings (trail/words.js, trail/did.js) and the
// export (trail/markdown.js): a time of day and a day, a count, a duration, and a file or planet
// name as one plain line with a cap (`plainLine`, shared/values.js). Times are this machine's local time.

const { plainLine } = require('../shared/values');

const NAME_CHARS = 64;
const FILE_CHARS = 120;
const MIN = 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
/** @param {number} ts @returns {string} the time of day, 14:02 */
const clock = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** @param {number} ts @returns {string} the day, Dec 16 */
const dayLabel = (ts) => { const d = new Date(ts); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
/** @param {number} ts @returns {string} the day, 2026-12-16 */
const isoDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const plural = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** @param {number} ms @returns {string} how long, as 4 min or 2 h 5 min */
function duration(ms) {
  const minutes = Math.floor(Math.max(0, ms) / MIN);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return hours % 24 ? `${Math.floor(hours / 24)} d ${hours % 24} h` : `${Math.floor(hours / 24)} d`;
}

/** @param {string} name a file relative to its project, its end kept when cut */
const fileName = (name) => plainLine(name, FILE_CHARS, true);
/** @param {string} bucket a planet's folder, as a row, a route stop and the DID name it */
const planetName = (bucket) => plainLine(bucket, NAME_CHARS);

module.exports = { NAME_CHARS, FILE_CHARS, clock, dayLabel, isoDay, plural, duration, fileName, planetName };
