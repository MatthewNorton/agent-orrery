// @ts-check
'use strict';

// C0 controls, DEL and C1 controls. path-safety.js checks C0 and DEL only, on purpose.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
// UUID versions 1-8. root-tasks.js keeps its narrower 1-5 pattern: widening it would
// change which stored records load and how unknown ids fail.
const GOAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hasControlChars(value) {
  return CONTROL_CHARS.test(value);
}

/**
 * Security: text from outside (a folder's or a model's name) with what could break or reorder the
 * line it is shown on dropped: control and format characters (`\p{C}`: line breaks and the bidi
 * overrides among them) and the line and paragraph separators (U+2028, U+2029, which `\p{C}`
 * leaves out).
 * @param {string} value
 */
function plainText(value) {
  return String(value).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '');
}

/**
 * plainText, trimmed and cut to `limit` characters, counted so that no surrogate pair is split.
 * @param {string} value
 * @param {number} limit
 */
function plainCut(value, limit) {
  return Array.from(plainText(value).trim()).slice(0, limit).join('');
}

function validProjectId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim().length > 0 && !hasControlChars(value);
}

function validGoalId(value) {
  return typeof value === 'string' && GOAL_ID.test(value);
}

module.exports = { hasControlChars, plainCut, plainText, validProjectId, validGoalId };
