'use strict';

// src/main/transcripts/claude.js: a tool's file path is checked once, here, for the live Tracker
// and the history ReplaySource alike.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { TITLE_CHARS, claudeRecordToSignals, claudeRecordFacts, claudeTitle } = require('../src/main/transcripts/claude');
const { SEC, T0, ofType, posixPath, claude, iso } = require('./support/transcripts');
const { runBoth } = require('./support/both-models');

// The tool-start signal of one tool_use block with `input`.
const toolStart = (input, name = 'Edit') => claudeRecordToSignals(claude.tool('/work/demo', T0, 'toolu_1', name, input))
  .find((signal) => signal.type === 'tool-start');

test('claude adapter: a file path is trimmed and checked; one it refuses names no file and no detail', () => {
  assert.equal(toolStart({ file_path: '\r\n /work/demo/src/a.js \n' }).filePath, '/work/demo/src/a.js');
  for (const bad of ['/work/a\0b.js', '/work/a\rb.js', '/work/a\nb.js', '/work/' + 'a'.repeat(5000), ' \r\n ']) {
    const signal = toolStart({ file_path: bad, pattern: 'needle', description: 'what' });
    assert.deepEqual([signal.filePath, signal.detail], [null, null], JSON.stringify(bad.slice(0, 20)));
  }
  // Only a tool that names no file at all shows its pattern or description.
  assert.deepEqual([toolStart({ pattern: 'needle' }, 'Grep').detail, toolStart({ description: 'Survey' }, 'Task').detail,
    toolStart({ file_path: 7, pattern: 'needle' }, 'Grep').detail], ['needle', 'Survey', 'needle']);
  assert.equal(toolStart({ pattern: 'a\u2028b\u202e' + 'c'.repeat(56) + '\u{1F680}x' }, 'Grep').detail,
    'a b' + 'c'.repeat(56) + '\u{1F680}', 'one plain line, cut at 60 characters with no pair split');
  assert.equal(toolStart({ description: ' Survey\nthe\u2029 code ' }, 'Task').detail, 'Survey the code');
  assert.deepEqual([' ', '\u202e', ' \r\n '].map((pattern) => toolStart({ pattern }, 'Grep').detail), [null, null, null]);
});

test('claude adapter: both models build the same from paths it keeps, trimmed, and nothing from those it refuses', async (t) => {
  const { live, replay } = await runBoth(t, {
    records: (dir) => [
      claude.prompt(dir, T0),
      ...['bad\0dir', 'bad\rdir', 'bad\ndir'].map((folder, index) => claude.tool(dir, T0 + (1 + index) * SEC, `toolu_u${index}`, 'Edit',
        { file_path: path.join(dir, folder, 'a.js') })),
      claude.tool(dir, T0 + 4 * SEC, 'toolu_long', 'Edit', { file_path: path.join(dir, 'long', 'a'.repeat(5000)) }),
      // A CR, LF or space at either end is trimmed before the check, so this path builds.
      claude.tool(dir, T0 + 5 * SEC, 'toolu_edge', 'Edit', { file_path: `\r\n ${path.join(dir, 'edge', 'a.js')} \n` }),
      claude.tool(dir, T0 + 6 * SEC, 'toolu_ok', 'Write', { file_path: path.join(dir, 'src', 'a.js') }),
    ],
  });
  const builds = (events) => ofType(events, 'build').map((event) => [event.bucket, posixPath(event.file)]);
  assert.deepEqual(builds(live.events), [['edge', 'edge/a.js'], ['src', 'src/a.js']]);
  assert.deepEqual(builds(replay.events), builds(live.events));
  assert.deepEqual([live.snapshot.projects[0].totalBuilds, replay.snapshot.projects[0].totalBuilds], [2, 2]);
});

test('claude adapter: an api-request-blob copy of a tool call, before or after it, adds no build or activity in either model', async (t) => {
  const { live, replay } = await runBoth(t, {
    records: (dir) => {
      const edit = claude.tool(dir, T0 + 1 * SEC, 'toolu_edit', 'Edit', { file_path: path.join(dir, 'src', 'a.js') });
      const read = claude.tool(dir, T0 + 3 * SEC, 'toolu_read', 'Read', { file_path: path.join(dir, 'src', 'a.js') });
      return [
        claude.prompt(dir, T0),
        claude.blob(edit), edit, claude.result(dir, T0 + 2 * SEC, 'toolu_edit'), claude.blob(edit),
        read, claude.result(dir, T0 + 4 * SEC, 'toolu_read'), claude.blob(read),
        claude.turnDone(dir, T0 + 5 * SEC),
      ];
    },
  });
  assert.deepEqual([live.snapshot.projects[0].totalBuilds, replay.snapshot.projects[0].totalBuilds], [1, 1]);
  assert.deepEqual([ofType(live.events, 'build').length, ofType(replay.events, 'build').length], [1, 1]);
  assert.deepEqual(ofType(live.events, 'activity').map((event) => [event.tool, event.ts]), [['Read', T0 + 3 * SEC]]);
});

test('claude adapter: a message is read from a user or assistant record only; the canary counts another kind with one as unknown', () => {
  const call = claude.tool('/work/demo', T0, 'toolu_1', 'Edit', { file_path: '/work/demo/a.js' });
  const kinds = (record) => claudeRecordToSignals(record).map((signal) => signal.type);
  assert.deepEqual(kinds(call), ['session', 'message', 'tool-start']);
  assert.deepEqual(kinds({ ...call, type: 'assistant-copy' }), []);
  assert.deepEqual(kinds(claude.blob(call)), []);
  const said = { ...call, message: { ...call.message, content: [...call.message.content, { type: 'text', text: 'private' }] } };
  assert.deepEqual(claudeRecordToSignals({ ...said, type: 'user' }).filter((signal) => signal.type === 'message')
    .map((signal) => [signal.user, signal.assistant]), [[true, false]], 'the record kind, not the role, says who wrote it');
  assert.deepEqual([call, { ...call, type: 'assistant-copy' }, claude.blob(call), { type: 'user' }, { type: 'system' }]
    .map((record) => claudeRecordFacts(record).known), [true, false, true, false, true]);
});

test('claude adapter: a session\'s title is read from its two title records only, as one plain line with a cap', () => {
  const ai = (aiTitle) => claudeTitle({ type: 'ai-title', aiTitle, sessionId: 's' });
  const custom = (customTitle) => claudeTitle({ type: 'custom-title', customTitle, sessionId: 's' });
  assert.deepEqual(ai('Add a CSV export'), { kind: 'ai', text: 'Add a CSV export' });
  assert.deepEqual(custom(' Invoices\r\n\tsprint‮ '), { kind: 'custom', text: 'Invoices sprint' });
  // Not text, or nothing left once made plain: no title.
  for (const bad of [undefined, null, 42, ['a'], { text: 'a' }, '', ' \r\n ', '\u0000‮']) {
    assert.deepEqual([ai(bad), custom(bad)], [null, null], JSON.stringify(bad));
  }
  // The field of the other kind, a record of another kind, or no record at all: no title.
  assert.equal(claudeTitle({ type: 'ai-title', customTitle: 'x' }), null);
  assert.equal(claudeTitle({ type: 'custom-title', aiTitle: 'x' }), null);
  for (const record of [{ type: 'summary', summary: 'x' }, { type: 'toString', aiTitle: 'x' }, { aiTitle: 'x' }, null, 'ai-title', ['ai-title']]) {
    assert.equal(claudeTitle(record), null, JSON.stringify(record));
  }
  const long = ai('\u{1F680}' + 'a'.repeat(5_000_000));
  assert.equal(Array.from(long.text).length, TITLE_CHARS);
  assert.ok(long.text.startsWith('\u{1F680}a') && long.text.endsWith('…'));
  // Line breaks inside a long title are made spaces before the cut.
  assert.equal(ai('a\nb c'.repeat(100)).text.includes('\n'), false);
  // The title records stay ones the canary knows, and give no signal.
  for (const record of [{ type: 'ai-title', aiTitle: 'x' }, { type: 'custom-title', customTitle: 'x' }]) {
    assert.deepEqual([claudeRecordFacts(record).known, claudeRecordToSignals(record)], [true, []]);
  }
});

test('claude adapter: a record gives facts only when it shows work: it ends a turn, is an assistant message, a prompt or text from the user, or a tool result with an id', () => {
  const dir = '/work/demo';
  const user = (content) => ({ type: 'user', timestamp: iso(T0), cwd: dir, message: { role: 'user', content } });
  const cases = [
    ['turn end', claude.turnDone(dir, T0), true],
    ['assistant tool call', claude.tool(dir, T0, 'toolu_1', 'Read'), true],
    ['assistant text', { type: 'assistant', timestamp: iso(T0), message: { content: 'private' } }, true],
    ['prompt', claude.prompt(dir, T0), true],
    ['user text block', user([{ type: 'text', text: 'private' }]), true],
    ['tool result', claude.result(dir, T0, 'toolu_1'), true],
    ['tool result with an id history carries no call under', claude.result(dir, T0, 'toolu 1'), true],
    ['tool result with no id', claude.result(dir, T0, undefined), false],
    ['tool result with a number for an id', claude.result(dir, T0, 7), false],
    ['user image only', user([{ type: 'image' }]), false],
    ['user message with no content', user(null), false],
    ['assistant with no message', { type: 'assistant', timestamp: iso(T0) }, false],
    ['another system record', { type: 'system', subtype: 'note', timestamp: iso(T0), cwd: dir }, false],
    ['attachment', { type: 'attachment', timestamp: iso(T0), cwd: dir }, false],
    ['request copy of a prompt', claude.blob(claude.prompt(dir, T0)), false],
  ];
  assert.deepEqual(cases.map(([name, record]) => [name, claudeRecordToSignals(record).length > 0]),
    cases.map(([name, , work]) => [name, work]));
});
