'use strict';

// src/main/trail/markdown.js: a project's ship's log as the Markdown file Export .md writes.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EXPORT, projectLog } = require('../src/main/trail/words');
const { code, projectMarkdown } = require('../src/main/trail/markdown');
const { local: L, crumb: { enter, work, build, drone, end }, trailOf: trail } = require('./support/trail');

const ch = (...points) => String.fromCodePoint(...points);
const NOW = L(18, 30);
const exported = (sessions, project = 'orion-api', running = () => false) =>
  projectMarkdown(projectLog(sessions, 'orion-api', { running, rev: 1, ...EXPORT }), { project, now: NOW });

/**
 * A line with its code spans taken out, as CommonMark finds them: a run of backticks opens one,
 * and the next run of the same length closes it.
 */
function outsideCode(line) {
  let out = '', at = 0;
  while (at < line.length) {
    const open = /`+/.exec(line.slice(at));
    if (!open) return out + line.slice(at);
    const start = at + open.index, fence = open[0];
    let close = -1;
    for (let next = start + fence.length; next < line.length;) {
      const run = /`+/.exec(line.slice(next));
      if (!run) break;
      if (run[0].length === fence.length) { close = next + run.index; break; }
      next += run.index + run[0].length;
    }
    if (close < 0) return out + line.slice(at);
    out += line.slice(at, start) + 'CODE';
    at = close + fence.length;
  }
  return out;
}

test('trail markdown: a title, a section per day and a sub-section per session, oldest first, rows with their times and files', () => {
  const monday = trail([enter(L(9, 0, 15)), build(L(9, 5, 15), 'docs/a.md'), build(L(9, 6, 15), 'docs/b.md'), end(L(9, 30, 15), 'done')],
    { session: 's-0', model: 'claude-model-x', title: 'Add a CSV export to the invoices page' });
  const tuesday = trail([enter(L(14, 0)), work(L(14, 1), { Exploring: 3 }), build(L(14, 2), 'src/app.js')], { session: 's-1', alias: 'Claude-2' });
  const helper = trail([drone(L(14, 10), 'launched', 'Codex-3')], { provider: 'codex', session: 's-2', kind: 'drone', parent: 's-1', alias: 'Codex-3' });
  const parent = trail([enter(L(14, 9))], { provider: 'codex', session: 's-1', alias: 'Codex-1' });
  assert.equal(exported([tuesday, helper, monday, parent]), [
    '# Ship\'s log: `orion-api`',
    '',
    'Exported Dec 16, 2026 at 18:30. 4 sessions, from Dec 15 to Dec 16. Times are local to the machine that exported it.',
    '',
    '## Tue, Dec 15, 2026',
    '',
    '### `Claude-1` · Claude Code · 09:00',
    '',
    '- Asked: `Add a CSV export to the invoices page`',
    '- Model: `claude-model-x`',
    '- Span: Dec 15 · 09:00–09:30',
    '- Ending: Finished',
    '- Stats: 2 edits · 1 planet',
    '',
    'What it did:',
    '',
    '- `docs`: 2 edits to 2 files',
    '  - `docs/b.md`',
    '  - `docs/a.md`',
    '',
    'Timeline:',
    '',
    '- 09:00 Came into view',
    '- 09:05 Edited 2 files in `docs`',
    '  - `docs/a.md`',
    '  - `docs/b.md`',
    '- 09:30 Finished its task',
    '',
    '## Wed, Dec 16, 2026',
    '',
    '### `Claude-2` · Claude Code · 14:00',
    '',
    '- Span: Dec 16 · 14:00–14:02',
    '- Ending: No end seen',
    '- Stats: 1 edit · 1 planet',
    '- Where it left off: 14:02 Last edited `src/app.js`',
    '',
    'What it did:',
    '',
    '- `src`: 1 edit to 1 file',
    '  - `src/app.js`',
    '- Read or searched files ×3',
    '',
    'Timeline:',
    '',
    '- 14:00 Came into view',
    '- 14:01 Read or searched files `×3`',
    '- 14:02 Edited a file in `src`',
    '  - `src/app.js`',
    '',
    '### `Codex-1` · Codex · 14:09',
    '',
    '- Span: Dec 16 · 14:09',
    '- Ending: No end seen',
    '- Stats: No edits',
    '- Where it left off: 14:09 Made no edits; last seen',
    '',
    'Timeline:',
    '',
    '- 14:09 Came into view',
    '',
    '### `Codex-3` · Codex · 14:10',
    '',
    '- Drone of: `Codex-1`',
    '- Span: Dec 16 · 14:10',
    '- Ending: No end seen',
    '- Stats: No edits · 1 drone',
    '- Where it left off: 14:10 Made no edits; last seen',
    '',
    'What it did:',
    '',
    '- Drones: 1 sent',
    '',
    'Timeline:',
    '',
    '- 14:10 Launched drone `Codex-3`',
    '',
  ].join('\n'));
});

test('trail markdown: every session, row and planet of the log, and a row\'s and a planet\'s first 50 files with a count of the rest', () => {
  const crumbs = [enter(L(8, 0))];
  for (let i = 0; i < 60; i++) crumbs.push(build(L(8, 1), `src/f${i}.js`));
  for (let i = 0; i < 40; i++) crumbs.push(enter(L(9, i)));
  const sessions = Array.from({ length: 25 }, (_, i) => trail(crumbs, { session: `s-${i}`, alias: `Claude-${i}` }));
  const text = exported(sessions);
  assert.equal((text.match(/^### /gm) || []).length, 25);
  assert.equal((text.match(/^- \d\d:\d\d Came into view$/gm) || []).length, 25 * 41);
  // Each session's one row of edits and its one planet line list 50 files each.
  assert.equal((text.match(/^ {2}- `src\/f\d+\.js`$/gm) || []).length, 25 * 100);
  assert.equal((text.match(/^ {2}- and 10 more$/gm) || []).length, 25 * 2);
  // The export lists every planet: none is left to count.
  const many = trail(Array.from({ length: 15 }, (_, i) => build(L(8, i), `p${i}/a.js`)));
  const planets = exported([many]).split('\n').filter((line) => /^- `p\d+`: /.test(line));
  assert.deepEqual([planets.length, planets[0], planets[14]], [15, '- `p0`: 1 edit to 1 file', '- `p14`: 1 edit to 1 file']);
});

test('trail markdown: what a session did is its `did`, the panel\'s, between its facts and its timeline, each name in a code span', () => {
  const log = projectLog([trail([enter(L(9, 0)), build(L(9, 1), 'src/a.js')])], 'orion-api', { running: () => false, rev: 1, ...EXPORT });
  log.sessions[0].did = {
    planets: [
      { key: 'src', planet: 'src', words: 'Formed it with 4 edits to 9 files', files: ['src/a.js'], more: 8 },
      { key: null, planet: null, words: '1 edit to 1 file off the map', files: ['notes/x.md'], more: 0 },
      { key: null, planet: null, words: 'Made 2 edits', files: [], more: 0 },
    ],
    morePlanets: 3,
    lines: [
      { kind: 'tools', words: 'Ran commands ×2' }, { kind: 'waits', words: 'Waited on you once, 4 min' }, { kind: 'drones', words: 'Drones: 1 sent' },
    ],
  };
  const lines = projectMarkdown(log, { project: 'orion-api', now: NOW }).split('\n');
  assert.deepEqual(lines.slice(lines.indexOf('What it did:') - 2, lines.indexOf('Timeline:') + 3), [
    '- Where it left off: 09:01 Last edited `src/a.js`',
    '',
    'What it did:',
    '',
    '- `src`: Formed it with 4 edits to 9 files',
    '  - `src/a.js`',
    '  - and 8 more',
    '- and 3 more planets',
    '- 1 edit to 1 file off the map',
    '  - `notes/x.md`',
    '- Made 2 edits',
    '- Ran commands ×2',
    '- Waited on you once, 4 min',
    '- Drones: 1 sent',
    '',
    'Timeline:',
    '',
    '- 09:00 Came into view',
  ]);
});

test('trail markdown: an empty log, or one with no session of the project, is no file', () => {
  assert.equal(exported([]), null);
  assert.equal(exported([trail([enter(L(9, 0))], { project: 'elsewhere' })]), null);
  assert.equal(exported([trail([enter(L(9, 0))])], null).split('\n')[0], "# Ship's log: a project", 'no name given, none written');
});

test('trail markdown: a name from outside is text in a code span, never a heading, list, link, image, HTML or line of its own', () => {
  const hostile = [
    '# Heading', '- [x] item', '[link](https://example.com)', '![img](https://example.com/a.png)', '<img src=x onerror=alert(1)>',
    'https://example.com/a', 'www.example.com', '`tick`', '``two`` and `one`', '[[Wiki link]]', '#tag', '==mark== $x$ %%c%%',
    `line${ch(0x0a)}# injected`, `para${ch(0x2029)}# injected`, `bidi${ch(0x202e)}txt.exe`, '&amp; &#60;',
  ];
  const sessions = hostile.map((name, i) => trail([
    enter(L(10, i)), drone(L(10, i), 'launched', name), build(L(10, i), `${name}/${name}`, { bucket: name }),
  ], { session: `s-${i}`, alias: name, model: name, title: name }));
  const text = exported(sessions, `<b>orion</b> [x](javascript:alert(1))${ch(0x0a)}# injected ${'x'.repeat(100)}`);
  const lines = text.split('\n');
  // Each line is the app's own: a heading, a list item, the export line, or blank.
  for (const line of lines) assert.match(line, /^(#{1,3} |- |  - |Exported |What it did:$|Timeline:$|$)/, line);
  for (const line of lines) {
    const outside = outsideCode(line);
    assert.doesNotMatch(outside, /[<>[\]!`$%=&]|https?:|www\.|\(/, `${line} -> ${outside}`);
  }
  assert.ok(!text.includes(ch(0x202e)) && !text.includes(ch(0x2029)), 'no bidi override or paragraph separator');
  assert.equal(lines.filter((line) => line.startsWith('# ')).length, 1, 'one title, and no name made another');
  assert.ok(lines[0].length < 100, `the project's name is capped: ${lines[0]}`);
});

test('trail markdown: a code span\'s fence is longer than any run of backticks in it, and a backtick at an end is padded', () => {
  assert.deepEqual(['', 'plain', 'a`b', 'a``b`', '`start', 'end`', '```'].map(code),
    ['', '`plain`', '``a`b``', '``` a``b` ```', '`` `start ``', '`` end` ``', '```` ``` ````']);
});

test('trail markdown: a folder or file named only by characters a plain line takes out is named by fixed words in the summary, the rows and the export', () => {
  const blank = ch(0x202e);
  const session = trail([enter(L(9, 0)), build(L(9, 1), blank, { bucket: blank }), { ...build(L(9, 2), `${blank}${blank}`), key: null }]);
  const [view] = projectLog([session], 'orion-api', { running: () => false, rev: 1, ...EXPORT }).sessions;
  const [planet, loose] = view.did.planets;
  assert.deepEqual([planet.planet, planet.files, loose.files], ['unnamed folder', ['unnamed file'], ['unnamed file']]);
  const row = view.rows.find((each) => each.kind === 'edit' && each.key !== null);
  assert.deepEqual([row.object, row.planet, row.files], ['unnamed folder', 'unnamed folder', ['unnamed file']]);
  assert.deepEqual(view.route.stops.map((stop) => stop.planet), ['unnamed folder']);
  const text = exported([session]);
  assert.ok(text.includes('- `unnamed folder`: Formed it with 1 edit to 1 file') || text.includes('- `unnamed folder`: 1 edit to 1 file'), text);
  assert.doesNotMatch(text, /``|- : /, 'no empty code span, no planet line that reads as a keyless one');
  assert.equal((text.match(/^ {2}- `unnamed file`$/gm) || []).length, 4, 'the planet\'s file and the keyless one, in the summary and the rows');
});
