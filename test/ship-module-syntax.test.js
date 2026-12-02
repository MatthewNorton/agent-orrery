'use strict';

// scripts/lib/ship-module-syntax.js against the ways a module can write an import or an export,
// and the lines that only read as one: each form is a row, with what the import script does with
// it. A form that is missing here is one nobody decided about.
const test = require('node:test');
const assert = require('node:assert/strict');

const { unconvertible } = require('../scripts/lib/ship-module-syntax.js');

const UNREAD = /^cannot be converted to a classic script \(.+\)$/;
const RUN_TIME = 'makes an import at run time, which this script cannot convert';
const NOT_A_STATEMENT = 'holds a line that reads as an import or export where none can stand (a comment, a string, a class), and this script would rewrite it';
const tick = String.fromCharCode(96);

// The statements the script rewrites: each alone on its lines, from the start of a line.
const CONVERTED = [
  "import { a } from './m.js';",
  'import { a as b, c } from "./m.js"',
  "import {\n  a,\n  b as c,\n} from './m.js';",
  "import {} from './m.js';",
  "import './m.js';",
  "import '@babylonjs/core/m.js';",
  // A path with a line's end of a rarer kind in it, and what reads as an export after that: one
  // import, whose path the script then refuses as no plain name.
  "import './a" + String.fromCharCode(0x2028) + "export const b = 1;';",
  'export const a = 1;',
  'export let a = 1;',
  'export function f() {}',
  'export async function f() {}',
  'export function* f() {}',
  'export async function* f() {}',
  'export class C {}',
  'export const { a, b } = { a: 1, b: 2 };',
  'const a = 1, b = 2;\nexport { a, b };',
  'const a = 1;\nexport {\n  a,\n};',
  // Where the script takes a statement out it leaves the end of one: these lines, which leave
  // their semicolons out, would not parse as one.
  'const f = 1\nexport { f }\n(a, b) => f',
  "const f = 1\nimport '@babylonjs/core/m.js'\n(a, b) => f",
];

// Lines that name import, export, await or use and are none the script has to mind.
const NEITHER = [
  "// Later this may import('./m.js'), or read import.meta.url.",
  "/* import('./m.js') */",
  "/**\n * @param {import('./m.js').T} t\n * @import { K } from './k.js'\n */\nfunction f(t) { return t; }",
  'const meta = {};\n// The shapes the yard and the station import.\nmeta.radius = 2;',
  '// What the parts import\n(function () {})();',
  '/**\n * The hull the yard and the station import\n * from the Petrel.\n */',
  '// Nothing here to import\n' + '/'.repeat(100),
  'const kit = {\n  import: 1,\n  export: 2,\n  import(name) { return name; },\n  export() {},\n  get import() { return 1; },\n};',
  "class Crate {\n  static import(name) { return name; }\n  import(name) { return name; }\n  export() {}\n  #import(name) { return name; }\n  open() { return this.#import('./m.js'); }\n}",
  "const kit = { import() {} };\nkit.import('./m.js');\nkit?.import('./m.js');\nkit\n  .import('./m.js');",
  "const $import = (name) => name;\n$import('./m.js');",
  "const reimport = (name) => name, republic = 1;\nreimport('./m.js');",
  "const import$ = (name) => name, importer = 1, exporter = 2;\nimport$('./m.js');",
  'const named = /(?<import>a)(?<export>b)\\k<import>/;',
  "const label = 'import', other = \"import('./m.js')\";",
  'const text = ' + tick + "import('./m.js') and import.meta" + tick + ';',
  'const pattern = /import\\(/;',
  'async function f() { await 1; }\nconst g = async () => { for await (const each of []) await each; };',
  'function f(use) { return use; }\nconst g = () => { const use = 1; return use; };\nconst kit = { use: 1 };',
];

// [what is written, the line the refusal names]
const NOT_READ = [
  ["import d from './m.js';"],
  ["import * as ns from './m.js';"],
  ["import d, { a } from './m.js';"],
  ["import d, * as ns from './m.js';"],
  ["import { a } from './m.js' with { type: 'json' };"],
  ["import './m.json' with { type: 'json' };"],
  ["import { a } from './the ship\\'s m.js';"],
  ["import { 'a-b' as c } from './m.js';"],
  ["import { a, /* then */ b } from './m.js';"],
  ['import { caf' + String.fromCharCode(233) + " } from './m.js';"],
  ["import {\n  a, // the first\n  b,\n} from './m.js';", 'import {'],
  ["  import { a } from './m.js';"],
  ["void 0; import { a } from './m.js';"],
  ["/* first */ import { a } from './m.js';"],
  ["import { a } from './m.js'; void 0;"],
  ["import { a } from './a.js'; import { b } from './b.js';"],
  ["const one = 1;\nimport source s from './m.js';", "import source s from './m.js';"],
  ['const here = import.meta.url;'],
  ['const here = import .meta.url;'],
  // Named by its line as written, though the script reads the export at its start.
  ['export const here = import.meta.url;'],
  ['export var a = 1;'],
  ['export default 1;'],
  ['export default function () {}'],
  ['export default async function () {}'],
  ['export default class {}'],
  ['export {};'],
  ['const a = 1;\nexport { a as b };', 'export { a as b };'],
  ['const a = 1;\nexport { a as default };', 'export { a as default };'],
  ["export { a } from './m.js';"],
  ["export * from './m.js';"],
  ["export * as ns from './m.js';"],
  ['  export const a = 1;'],
  ['void 0; export const a = 1;'],
  ['/* first */ export const a = 1;'],
  ['export const a = 1; export const b = 2;'],
  // Not an import or export, and no more the factory's: it has no await of its own, however the
  // word is followed. Nor has a module a return.
  ['const a = await 1;'],
  ['const a = await (1);'],
  ['for await (const each of []) void each;'],
  ["const a = await /'/; import('./m.js'); //'"],
  ["const a = await /'/; export const b = 1; //'"],
  ['return;'],
  // And a name of the module's that meets one the script's lines read or declare: the factory's
  // lookup, the Babylon global, and an import's own names.
  ['const use = 1;'],
  ['function use() {}'],
  ['const BABYLON = {};'],
  ['function BABYLON() {}'],
  ['if (true) { var use = 1; }'],
  ["import { a as use } from './m.js';"],
  ["import { a, b as a } from './m.js';"],
  ["import { a } from './m.js';\nconst a = 1;", 'const a = 1;'],
];

const AT_RUN_TIME = [
  ["const m = import('./m.js');"],
  ["const m = import ('./m.js');"],
  ["const m = import /* soon */ ('./m.js');"],
  ["const m = import // soon\n  /* or\n  later */\n  ('./m.js');", 'const m = import // soon'],
  ["const all = [...import('./m.js')];"],
  ["const kit = { import: import('./m.js') };"],
  ['const text = ' + tick + "${import('./m.js')}" + tick + ';'],
  ["/*\n//*/ import('./m.js');", "//*/ import('./m.js');"],
  ["let a, b;\nif (a) b()\nimport('./m.js');", "import('./m.js');"],
  ["do { } while (0)\nimport('./m.js');", "import('./m.js');"],
  ["let x, y;\nx = y\nimport('./m.js');", "import('./m.js');"],
  ["async function f() { await import('./m.js'); }"],
  ["const f = () => import('./m.js');"],
  ["label: import('./m.js');"],
  // After a string that reads as the start of one, with a bracket on the line below.
  ["const text = 'import //'; import('./m.js')\n(0);", "const text = 'import //'; import('./m.js')"],
  ["const kit = { import() {} };\nkit.import(import('./m.js'));", "kit.import(import('./m.js'));"],
];

const NOT_STATEMENTS = [
  ["/*\nimport { old } from './old.js';\n*/", "import { old } from './old.js';"],
  ['const text = ' + tick + "\nimport { a } from './a.js';\n" + tick + ';', "import { a } from './a.js';"],
  ["const text = 'a\\\nexport const b = 1;';", "export const b = 1;';"],
  ['/*\nexport const old = 1;\n*/', 'export const old = 1;'],
  ['const a = 1;\n/*\nexport { a };\n*/', 'export { a };'],
  // A class's fields, named import and export.
  ["class Crate {\nimport\n'./m.js';\n}", 'import'],
  ['class Crate {\nexport\nlet\n}', 'export'],
];

test('the statements the script rewrites are taken, and so are lines that only name import or export', () => {
  for (const text of [...CONVERTED, ...NEITHER]) assert.equal(unconvertible(text), null, text);
  // All of them in one module, each in a block of its own so that their names do not meet.
  const together = [...NEITHER.map((text) => '{\n' + text + '\n}'), "import { a } from './m.js';", 'export const z = 1;'].join('\n');
  assert.equal(unconvertible(together), null);
});

test('an import or export the script does not rewrite is refused by its line, and so is what else a classic script cannot hold', () => {
  for (const [text, line = text.trim()] of NOT_READ) {
    const found = unconvertible(text);
    assert.ok(found, text);
    assert.match(found.why, UNREAD, text);
    assert.equal(found.line, line, text);
  }
  // import.meta spread over lines: named by a line of it.
  const apart = unconvertible('const here = import\n  . /* the module\'s */ meta.url;');
  assert.match(apart.why, UNREAD);
  assert.ok(['const here = import', ". /* the module's */ meta.url;"].includes(apart.line), apart.line);
});

test('an import made at run time is refused where it stands, by the line the word is on', () => {
  for (const [text, line = text.trim()] of AT_RUN_TIME) {
    assert.deepEqual(unconvertible(text), { why: RUN_TIME, line }, text);
  }
});

test('a line the script would rewrite that is no statement of the module is refused by its line', () => {
  for (const [text, line] of NOT_STATEMENTS) {
    assert.deepEqual(unconvertible(text), { why: NOT_A_STATEMENT, line }, text);
  }
});

test('a refusal names its line whichever way the lines before it end', () => {
  for (const end of ['\n', '\r', '\r\n', String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) {
    const before = 'const one = 1;' + end + 'const two = 2;' + end;
    assert.equal(unconvertible(before + 'export default one;').line, 'export default one;', JSON.stringify(end));
    assert.equal(unconvertible(before + '/*' + end + "import { old } from './old.js';" + end + '*/').line, "import { old } from './old.js';", JSON.stringify(end));
    assert.equal(unconvertible(before + "import('./m.js');").line, "import('./m.js');", JSON.stringify(end));
  }
});

test('long runs of one character and comments and lists that never close do not hold the check up, and a module far larger than a ship\'s is taken', () => {
  let started = Date.now();
  for (const text of [
    'x = import' + ' /*'.repeat(20000),
    'let x, y; x = import' + ' /* a */'.repeat(20000) + ' + y;',
    'x = import' + ' '.repeat(200000) + 'y',
    '// import ' + '/'.repeat(200000),
    ('// import ' + '*'.repeat(50) + '\n').repeat(20000),
    ('// What the parts import (and export) from here.\n').repeat(20000) + "x = import('./m.js');",
    'import { a' + ' '.repeat(200000) + 'x',
    'import { a as' + ' '.repeat(200000) + '}',
    'import {' + ' a,'.repeat(50000),
    'export { a' + ' '.repeat(200000) + 'x',
    'export {' + ' a,'.repeat(50000),
  ]) unconvertible(text);
  // A pattern that backtracks takes minutes on these; the limit only has to tell that apart.
  assert.ok(Date.now() - started < 20000, (Date.now() - started) + ' ms');
  // 300 exports among 6,000 lines that name import: each statement read costs one parse, so the
  // module gets the same limit on a clock of its own.
  const large = Array.from({ length: 300 }, (_, at) => '// What the parts import, and export.\n'.repeat(20) + 'export const part' + at + ' = ' + at + ';').join('\n');
  started = Date.now();
  assert.equal(unconvertible(large), null);
  assert.ok(Date.now() - started < 20000, (Date.now() - started) + ' ms');
});
