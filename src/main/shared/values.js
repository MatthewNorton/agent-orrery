// @ts-check
'use strict';

function boundedInteger(value, fallback, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : fallback;
}

/**
 * A count as the app keeps one: a whole number from 0 to Number.MAX_SAFE_INTEGER. A fraction
 * keeps its whole part, a larger number is the largest kept, and anything else (a string, NaN, a
 * negative, Infinity) is 0: the one rule for a build count from a file (a folder's, a project's
 * total), for every sum of such counts and for the count a build adds one to (a ship's too).
 * @param {unknown} value
 * @returns {number}
 */
function wholeCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return 0;
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

/**
 * Security: a copy of `from` with no prototype, for a map keyed by names from outside (a project id,
 * a path key, a folder): any of them is an own key there, '__proto__' too, in writes and deletes alike.
 * @template T
 * @param {Record<string, T>} [from]
 * @returns {Record<string, T>}
 */
function bareCopy(from = {}) {
  return Object.assign(Object.create(null), from);
}

// Reads only an own data property, so getters and inherited values are never invoked.
function ownString(value, key) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) {
    return '';
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'string'
    ? descriptor.value.trim() : '';
}

/**
 * Security: text from outside (a folder's name) as one plain line to show: no control or format
 * characters (`\p{C}`: line breaks and the bidi overrides among them) and no line or paragraph
 * separator (U+2028, U+2029, which `\p{C}` leaves out), trimmed, at most `limit`
 * characters with an ellipsis past it.
 * @param {string} value
 * @param {number} limit
 */
function plainLine(value, limit) {
  const chars = Array.from(String(value).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim());
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
}

/** An error as a log line names it: its message, or the thrown value itself. */
function errorText(error) {
  return String(error && error.message ? error.message : error);
}

function bufferValue(value) {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value == null) return Buffer.alloc(0);
  return Buffer.from(String(value), 'utf8');
}

module.exports = { bareCopy, boundedInteger, errorText, ownString, bufferValue, plainLine, wholeCount };
