// @ts-check
'use strict';

// The ship's log of one project as a Markdown file (the SHIP'S LOG's Export .md, ipc/trail.js):
// a title, a section per day, oldest first, a sub-section per session that started that day, with
// its ship, provider, what it was asked (its title, while the log records words), model, span,
// ending and stats and where it left off, then what it did (its planets with their files, and its
// tool, wait and drone lines), then its rows as a list with their times and files. The words are
// trail/words.js's and trail/did.js's, the panel's.
// Security: every name from outside (the project, a ship, model, drone, folder or file, and a
// session's title) is one plain line with a cap (`plainLine`, shared/values.js; trail/crumbs.js
// titleOf) set in a code span whose fence is longer than any run of backticks in it, so no name
// can make a heading, a list, a link, an image or HTML, and no
// Markdown reader turns a name that reads as a web address into a link. The rest is the app's
// own fixed text.

const { PROVIDER_NAMES } = require('../provider-adapters');
const { plainLine } = require('../shared/values');
const { NAME_CHARS, clock, dayLabel, isoDay, plural } = require('./plain');

/** @import { TrailDid, TrailRowView, TrailSessionView, TrailView } from '../../types/trail' */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A code span holding `text`, which is one line already; '' for none.
 * @param {string} text
 */
function code(text) {
  if (!text) return '';
  const longest = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  // A space each side keeps a backtick at either end from joining the fence; readers take one off.
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** @param {number} ts @returns {string} Dec 16, 2026 */
const fullDay = (ts) => `${dayLabel(ts)}, ${new Date(ts).getFullYear()}`;
/** @param {string} words @param {string} object @returns {string} a sentence and what it is about */
const phrase = (words, object) => [words, code(object)].filter(Boolean).join(' ');

/** @param {string[]} files @param {number} more @returns {string[]} files as list items under an item */
const fileLines = (files, more) => [...files.map((file) => `  - ${code(file)}`), ...(more ? [`  - and ${more} more`] : [])];

/** @param {TrailRowView} row @returns {string[]} the row as a list item, its files under it */
const rowLines = (row) => [`- ${row.time} ${phrase(row.words, row.object)}`, ...fileLines(row.files, row.more)];

/**
 * What the session did: a list item per planet, its files under it, the planets past those listed
 * before the edits no planet holds, then its lines; then the heading of its rows.
 * @param {TrailDid} did @returns {string[]}
 */
function didLines(did) {
  const lines = ['What it did:', ''];
  const more = did.morePlanets ? [`- and ${plural(did.morePlanets, 'more planet')}`] : [];
  for (const planet of did.planets) {
    if (planet.key === null) lines.push(...more.splice(0));
    lines.push(`- ${[code(planet.planet || ''), planet.words].filter(Boolean).join(': ')}`, ...fileLines(planet.files, planet.more));
  }
  lines.push(...more, ...did.lines.map((line) => `- ${line.words}`));
  // Nothing to say (no edits, calls, waits or drones): the stats line already says "No edits".
  return [...(lines.length > 2 ? [...lines, ''] : []), 'Timeline:', ''];
}

/** @param {TrailSessionView} session @returns {string[]} */
function sessionLines(session) {
  const lines = [`### ${code(session.ship)} · ${PROVIDER_NAMES[session.provider] || 'Agent'} · ${clock(session.from)}`, ''];
  if (session.kind === 'drone') lines.push(session.parent ? `- Drone of: ${code(session.parent)}` : '- A drone');
  if (session.title) lines.push(`- Asked: ${code(session.title)}`);
  if (session.model) lines.push(`- Model: ${code(session.model)}`);
  lines.push(`- Span: ${session.span}`, `- Ending: ${session.endingText}`, `- Stats: ${session.stats}`);
  if (session.leftOff) {
    const { time, words, object } = session.leftOff;
    lines.push(`- Where it left off: ${time} ${phrase(words, object)}`);
  }
  lines.push('', ...didLines(session.did));
  // Oldest first, as the day reads; the view holds them newest first.
  for (const row of [...session.rows].reverse()) lines.push(...rowLines(row));
  return [...lines, ''];
}

/**
 * The project's log as Markdown, or null when it holds no session.
 * @param {TrailView} log the project's whole log, as trail/words.js words it for the export
 * @param {{ project: string | null, now: number }} options what the file calls the project (null: "a project"),
 *   and the time of the export
 * @returns {string | null}
 */
function projectMarkdown(log, { project, now }) {
  if (!log.sessions.length) return null;
  const sessions = [...log.sessions].sort((a, b) => a.from - b.from);
  const first = sessions[0].from, last = sessions.reduce((max, session) => Math.max(max, session.to), first);
  const lines = [
    `# Ship's log: ${(project !== null && code(plainLine(project, NAME_CHARS))) || 'a project'}`,
    '',
    `Exported ${fullDay(now)} at ${clock(now)}. ${plural(sessions.length, 'session')}, ` +
      `${isoDay(first) === isoDay(last) ? `on ${dayLabel(first)}` : `from ${dayLabel(first)} to ${dayLabel(last)}`}. ` +
      'Times are local to the machine that exported it.',
    '',
  ];
  let day = '';
  for (const session of sessions) {
    if (isoDay(session.from) !== day) {
      day = isoDay(session.from);
      lines.push(`## ${WEEKDAYS[new Date(session.from).getDay()]}, ${fullDay(session.from)}`, '');
    }
    lines.push(...sessionLines(session));
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

module.exports = { code, projectMarkdown };
