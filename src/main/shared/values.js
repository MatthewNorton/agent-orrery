// @ts-check
'use strict';

const { oneLine } = require('./ids');

// A time the app takes from a transcript or a file: from 2000 on, and at most a day past the clock.
const MIN_TIMESTAMP_MS = Date.UTC(2000, 0, 1);
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
// A ship stays in view this long after its last write (live/model.js passes it on).
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;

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

/** The code a failed system call gives, as a string, or 'UNKNOWN'. @param {unknown} error @returns {string} */
function codeOf(error) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
}

/**
 * Text from outside as one plain line to show: oneLine (ids.js), at most `limit` characters with
 * an ellipsis past it; with `keepEnd` the cut is at the start, so a path keeps its file's name.
 * Counted in characters, so no surrogate pair is split.
 * @param {string} value
 * @param {number} limit
 * @param {boolean} [keepEnd]
 */
function plainLine(value, limit, keepEnd = false) {
  const chars = Array.from(oneLine(value));
  if (chars.length <= limit) return chars.join('');
  return keepEnd
    ? '…' + chars.slice(chars.length - limit + 1).join('').trimStart()
    : chars.slice(0, limit - 1).join('').trimEnd() + '…';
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

module.exports = {
  MIN_TIMESTAMP_MS, MAX_CLOCK_SKEW_MS, ACTIVE_WINDOW_MS,
  bareCopy, boundedInteger, errorText, ownString, bufferValue, codeOf, plainLine, wholeCount,
};
