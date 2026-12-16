'use strict';

// src/main/shared/text.js: outside text as one plain line with a cap.

const test = require('node:test');
const assert = require('node:assert/strict');
const { plainLine } = require('../src/main/shared/text');

const ch = (...points) => String.fromCodePoint(...points);

test('plainLine: anything but a string is empty', () => {
  for (const value of [null, undefined, 7, {}, ['a']]) assert.equal(plainLine(value, 10), '');
});

test('plainLine: line breaks, tabs and the line and paragraph separators are one space; the ends are trimmed', () => {
  assert.equal(plainLine(` a\r\nb\tc${ch(0x2028)}d${ch(0x2029)}e${ch(0x85)}f  \n`, 40), 'a b c d e f');
  assert.equal(plainLine('\n\n', 10), '');
});

test('plainLine: bidi marks, zero-width and other invisible characters go', () => {
  // Right-to-left override, isolates, marks, a zero-width space and joiner, a BOM, a lone surrogate, private use.
  const hostile = `ship${ch(0x202e)}gpj.exe${ch(0x2066)}${ch(0x2069)}${ch(0x200e)}${ch(0x200f)}${ch(0x200b)}${ch(0x200d)}${ch(0xfeff)}`;
  assert.equal(plainLine(hostile, 40), 'shipgpj.exe');
  assert.equal(plainLine(`a${String.fromCharCode(0xd800)}b${ch(0xe000)}c`, 40), 'abc');
  // Markdown and HTML characters are text here: escaping them is the writer's job.
  assert.equal(plainLine('<b>[x](y)</b> *z*', 40), '<b>[x](y)</b> *z*');
});

test('plainLine: a long line is cut with an ellipsis at its cap, never inside a surrogate pair', () => {
  assert.equal(plainLine('abcdefghij', 10), 'abcdefghij');
  assert.equal(plainLine('abcdefghijk', 10), 'abcdefghi…');
  const rockets = ch(0x1f680).repeat(12);
  const cut = plainLine(rockets, 10);
  assert.equal(Array.from(cut).length, 10);
  assert.equal(cut, `${ch(0x1f680).repeat(9)}…`);
  // Nine rockets are 18 UTF-16 units but only nine characters: under the cap.
  assert.equal(plainLine(ch(0x1f680).repeat(9), 10), ch(0x1f680).repeat(9));
});

test('plainLine: keepEnd cuts at the start, so a path keeps its file name', () => {
  assert.equal(plainLine('src/deep/folder/name/file.js', 12, true), '…ame/file.js');
  assert.equal(Array.from(plainLine('src/deep/folder/name/file.js', 12, true)).length, 12);
  assert.equal(plainLine('short.js', 12, true), 'short.js');
});
