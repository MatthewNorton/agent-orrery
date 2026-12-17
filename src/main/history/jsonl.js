// @ts-check
'use strict';

// Transcript line helpers shared by the history index, the record reader and the live sources'
// head reads.

const fs = require('fs');
const { MIN_TIMESTAMP_MS, MAX_CLOCK_SKEW_MS } = require('../shared/values');

const MAX_LINE_BYTES = 1024 * 1024;
// The start of a transcript the history index reads to learn what it is, and the start of a Codex
// rollout that both models search for its own session_meta.
const HEAD_BLOCK_BYTES = 256 * 1024;

/** @typedef {(value: unknown) => number | null} TimestampGuard */

/**
 * The complete lines of a block, without LF or a CR before it. Empty and oversized lines are
 * dropped; `dropFirst` skips the partial line a mid-file block starts with.
 * @param {Buffer} buffer
 * @param {boolean} dropFirst
 * @returns {Buffer[]}
 */
function completeLines(buffer, dropFirst) {
  const output = [];
  let start = 0;
  if (dropFirst) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) return output;
    start = newline + 1;
  }
  for (let index = start; index < buffer.length; index++) {
    if (buffer[index] !== 0x0a) continue;
    let end = index;
    if (end > start && buffer[end - 1] === 0x0d) end--;
    if (end > start && end - start <= MAX_LINE_BYTES) output.push(buffer.subarray(start, end));
    start = index + 1;
  }
  return output;
}

/**
 * Up to `bytes` of a transcript from `from`, fewer where it ends sooner; null when it cannot be read.
 * @param {string} file
 * @param {number} from
 * @param {number} bytes
 * @returns {Buffer | null}
 */
function readSpan(file, from, bytes) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    // Only the bytes read are returned.
    const buf = Buffer.allocUnsafe(Math.max(0, Math.min(fs.fstatSync(fd).size - from, bytes)));
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from));
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* fails only for an fd already invalid */ }
  }
}

/**
 * The first `bytes` of a transcript, or the whole of a shorter one; null when it cannot be read.
 * @param {string} file
 * @param {number} bytes
 */
const readHead = (file, bytes) => readSpan(file, 0, bytes);

/**
 * @param {Buffer | string} line
 * @returns {Record<string, any> | null} the record when the line is a JSON object
 */
function parseJsonLine(line) {
  try {
    const value = JSON.parse(Buffer.isBuffer(line) ? line.toString('utf8') : String(line));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A record timestamp, or null when it is before 2000 or more than a day past the index clock.
 * @param {unknown} value
 * @param {number} indexNow
 * @returns {number | null}
 */
function safeTimestamp(value, indexNow) {
  const ts = parseTimestamp(value);
  const upper = indexNow + MAX_CLOCK_SKEW_MS;
  return ts !== null && ts >= MIN_TIMESTAMP_MS && ts <= upper ? ts : null;
}

module.exports = { MAX_LINE_BYTES, HEAD_BLOCK_BYTES, completeLines, readHead, readSpan, parseJsonLine, parseTimestamp, safeTimestamp };
