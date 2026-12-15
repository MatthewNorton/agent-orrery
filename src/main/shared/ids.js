// @ts-check
'use strict';

// C0 controls, DEL and C1 controls. path-safety.js checks C0 and DEL only, on purpose.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
// UUID versions 1-8. root-tasks.js keeps its narrower 1-5 pattern: widening it would
// change which stored records load and how unknown ids fail.
const GOAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// What keeps words apart without being a space: a tab, the ASCII line breaks, NEL, and the line
// and paragraph separators.
const WORD_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

function hasControlChars(value) {
  return CONTROL_CHARS.test(value);
}

/**
 * Security: text from outside (a folder's or a model's name, a tool call's words) as one plain line
 * to show. Each run of tabs and line breaks becomes a space, so words stay apart; control and format
 * characters go (`\p{C}`, the bidi overrides among them, and the separators it leaves out); runs of
 * spaces become one; trimmed.
 * @param {string} value
 */
function oneLine(value) {
  return String(value).replace(WORD_BREAKS, ' ').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/ {2,}/g, ' ').trim();
}

/**
 * oneLine, cut to `limit` characters, counted so that no surrogate pair is split, with no space
 * left at the cut.
 * @param {string} value
 * @param {number} limit
 */
function plainCut(value, limit) {
  return Array.from(oneLine(value)).slice(0, limit).join('').trimEnd();
}

function validProjectId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim().length > 0 && !hasControlChars(value);
}

function validGoalId(value) {
  return typeof value === 'string' && GOAL_ID.test(value);
}

module.exports = { hasControlChars, oneLine, plainCut, validProjectId, validGoalId };
