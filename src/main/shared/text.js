// @ts-check
'use strict';

// Security: text from outside (a transcript, a folder's name) as one plain line, for the chrome or a
// file the app writes. A control character or a line or paragraph separator becomes a space; any
// other invisible character (format characters such as bidi marks, a lone surrogate, private-use and
// unassigned code points) goes; runs of white space are one space; and the line is cut to a cap.

const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const INVISIBLE = /[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu;

/**
 * `value` as one plain line of at most `max` code points, '' for anything but a string. A longer
 * line is cut with an ellipsis, never inside a surrogate pair: at its end, or with `keepEnd` at its
 * start, so a path keeps its file's name.
 * @param {unknown} value
 * @param {number} max at least 2
 * @param {boolean} [keepEnd]
 * @returns {string}
 */
function plainLine(value, max, keepEnd = false) {
  if (typeof value !== 'string') return '';
  const line = value.replace(BREAKS, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const points = Array.from(line);
  if (points.length <= max) return line;
  return keepEnd
    ? `…${points.slice(points.length - max + 1).join('').trimStart()}`
    : `${points.slice(0, max - 1).join('').trimEnd()}…`;
}

module.exports = { plainLine };
