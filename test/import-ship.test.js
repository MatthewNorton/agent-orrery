'use strict';

// scripts/import-ship.mjs run on source folders made here: what it refuses, and what it converts
// of a source whose names and folders hold awkward characters. Every run only checks, and each
// refusal comes before anything is written.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'import-ship.mjs');

/**
 * The script's run (--check) on a source of `files`, each named by its path from the ship's folder,
 * which is `folder` under a temporary one. `temp` names a folder under that for the script's own
 * temporary files.
 */
function checked(ship, files, { folder = 'yard', temp } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-ship-test-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      const to = path.join(dir, folder, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
    }
    const env = { ...process.env };
    if (temp) {
      fs.mkdirSync(path.join(dir, temp));
      env.TEMP = env.TMP = env.TMPDIR = path.join(dir, temp);
    }
    // The time limit is for a pattern that never ends on some source: such a run fails its test.
    return spawnSync(process.execPath, [SCRIPT, ship, path.join(dir, folder), '--check'], { encoding: 'utf8', env, timeout: 120000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** What the script says when it refuses a source of `files`: Breakwater's, unless another ship is named. */
function refusal(files, ship = 'breakwater', options) {
  const run = checked(ship, files, options);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(run.stdout, '', 'refused before anything is reported');
  return run.stderr;
}

// A Petrel the script can convert: its three entry modules, building one box under a root.
const PETREL = {
  'spacecraft.js': [
    "import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';",
    "import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';",
    "import { size } from './hull.js';",
    'export function createPetrel(scene) {',
    "  const root = new TransformNode('root', scene);",
    "  MeshBuilder.CreateBox('hull', { size }, scene).parent = root;",
    '  return { root, setRing() {} };',
    '}',
    '',
  ].join('\n'),
  'hull.js': 'export const size = 2;\n',
  'exhaust.js': 'export const DRIVE = {};\n',
  'light-probe.js': 'export const createInspectionProbe = () => null;\n',
};

test('a module that is not there is named, with the module that imports it', () => {
  assert.match(refusal({ 'yard.js': "import { hull } from '../one/hull.js';\n" }), /There is no module .+one[\\/]hull\.js, which yard\.js imports\./);
  assert.match(refusal({ 'berth.js': 'export const berths = 4;\n' }), /There is no module .+yard\.js, which the ship starts from\./);
  // A folder of that name is not the module.
  assert.match(refusal({ 'yard.js': "import { hull } from './hull.js';\n", 'hull.js/keel.js': '' }), /There is no module .+hull\.js, which yard\.js imports\./);
});

test('an import that steps out of the ship\'s folder and the folders beside it is refused, however it is spelled', () => {
  const outside = /yard\.js imports [^]+: only modules in the ship's own folder, in a borrowed ship's beside it and @babylonjs\/core\/ are supported\./;
  for (const from of ['../../hull.js', '../one/../../hull.js', '../one/keel/hull.js', '..', '.', './', './../one/', 'hull.js']) {
    assert.match(refusal({ 'yard.js': `import { hull } from '${from}';\n` }), outside, JSON.stringify(from));
  }
  // Its own folder reached from outside is not a borrowed ship's, and neither is a folder beside it
  // a letter's case from its own: on every machine, whatever its own file system does.
  for (const beside of ['yard', 'Yard']) {
    assert.match(refusal({ 'yard.js': `import { hull } from '../${beside}/hull.js';\n`, 'hull.js': 'export const hull = 1;\n' }),
      new RegExp(`yard\\.js imports \\.\\./${beside}/hull\\.js, from a folder named as the ship's own: its own modules are imported from there \\(\\./\\), and a borrowed ship's folder has another name\\.`));
  }
  // A borrowed module's imports are held to the same rules.
  const borrowing = (from) => refusal({ 'yard.js': "import { hull } from '../one/hull.js';\n", '../one/hull.js': `import { keel } from '${from}';\n` });
  assert.match(borrowing('../Yard/keel.js'), /^\.\.\/one\/hull\.js imports \.\.\/Yard\/keel\.js, from a folder named as the ship's own: /);
  assert.match(borrowing('../../keel.js'), /^\.\.\/one\/hull\.js imports \.\.\/\.\.\/keel\.js: only modules in the ship's own folder, /);
  assert.match(borrowing('./ke:el.js'), /^\.\.\/one\/hull\.js imports \.\/ke:el\.js, and "ke:el\.js" is not a name this script takes: /);
});

// The names a file system might change, refuse or fold with another are not taken at all, so the
// script asks no file system how it holds one. Each is refused before any file of that name is read.
test('a module or a borrowed folder whose name is not plain is refused by that name', () => {
  const char = String.fromCharCode;
  const untaken = [
    // A backslash, which Windows steps up by; a carriage return and a line separator, which would
    // break the generated script.
    ['./..\\\\..\\\\hull.js'], ['../..\\\\one/hull.js'], ['./hu\rll.js'], ['./hu' + char(0x2028) + 'll.js'],
    // What Windows does not keep as written: a reserved character, a dot or a space at the end, a
    // device's name, alone or before a dot, with a space between or not.
    ['./hu:ll.js', 'hu:ll.js'], ['./hu?ll.js'], ['./hu*ll.js'], ['./hull.js.', 'hull.js.'], ['./hull.js ', 'hull.js '],
    ['./nul.js', 'nul.js'], ['./AUX.js'], ['./nul .js', 'nul .js'], ['./com1'], ['./CONIN$.js'], ['../one./hull.js', 'one.'], ['../com1/hull.js', 'com1'],
    // Letters outside ASCII, which file systems fold differently: an accent written as one character
    // or as two, the two small sigmas, a superscript digit (COM1 with one is a device too).
    ['./caf' + char(0xe9) + '.js', 'caf' + char(0xe9) + '.js'], ['./cafe' + char(0x301) + '.js'], ['./o' + char(0x3c3) + '.js'], ['./o' + char(0x3c2) + '.js'],
    ['./com' + char(0xb9) + '.js'], ['../' + char(0x17f) + 'hip/hull.js', char(0x17f) + 'hip'],
    // What a module loader reads as part of an address, so that it would load another file; what
    // may be Windows' short name for another file; a name the record of modules cannot hold.
    ['./a#b.js', 'a#b.js'], ['./x%41.js', 'x%41.js'], ['./HULLMO~1.JS', 'HULLMO~1.JS'], ['../BREAKW~1/hull.js', 'BREAKW~1'], ['./__proto__.js', '__proto__.js'],
  ];
  for (const [from, name] of untaken) {
    const said = refusal({ 'yard.js': `import { hull } from '${from}';\n` });
    assert.match(said, /^yard\.js imports [^]+, and "[^]+" is not a name this script takes: a name is plain ASCII, with no \\ < > : " \| \? \* # %, no ~ before a digit and no dot or space at the end, and is not a device's \(nul, com1\) or __proto__, so that every checkout keeps it as written\.\n$/, JSON.stringify(from));
    if (name) assert.ok(said.includes(', and ' + JSON.stringify(name) + ' is not a name'), said);
  }
});

test('a source folder whose name is not plain is refused by that name', () => {
  // A dot at the end, which Windows drops, and its short name for a folder: either would answer to
  // another name there.
  for (const folder of ['yard.', 'BREAKW~1', 'caf' + String.fromCharCode(0xe9)]) {
    const said = refusal({ 'yard.js': 'export const berths = 4;\n' }, 'breakwater', { folder });
    assert.ok(said.startsWith('The source folder is ') && said.includes(', and ' + JSON.stringify(folder) + ' is not a name this script takes: '), said);
  }
});

test('two modules whose names differ only in a letter\'s case are refused: their files would be one on Windows and macOS', () => {
  const said = refusal({
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'] + "import { size as other } from './Hull.js';\n",
    'Hull.js': PETREL['hull.js'],
  }, 'petrel');
  assert.match(said, /Two modules are named Hull \(hull\.js and Hull\.js\)\./);
});

// Each names a module nothing else imports, which the script would not follow: without the refusal
// the run ends in Node's own error for a module missing from a temporary folder.
test('an import or a passed-on export the script does not read is refused with its line, before its module goes unfollowed', () => {
  const lines = [
    "import extra from './extra.js';",
    "import * as extra from './extra.js';",
    "import { size as other } from './the ship\\'s extra.js';",
    "  import { size as other } from './extra.js';",
    "const later = import('./extra.js');",
    "export * from './extra.js';",
    "export { size as span } from './extra.js';",
    'const here = import.meta.url;',
    "const all = [...import('./extra.js')];",
    "const kit = { import: import('./extra.js') };",
    "const soon = import /* later */ ('./extra.js');",
    'const there = import .meta.url;',
    // Named by its line as written, though the script reads the export at its start.
    'export const where = import.meta.url;',
    // The script reads text, not syntax: a comment that reads as an import is refused with them.
    "// Later this may import('./extra.js').",
  ];
  const unread = (text) => refusal({ ...PETREL, 'hull.js': PETREL['hull.js'] + text + '\n', 'extra.js': PETREL['hull.js'], "the ship's extra.js": PETREL['hull.js'] }, 'petrel');
  for (const line of lines) {
    assert.ok(unread(line).includes('hull.js has an import or export this script cannot convert: ' + line.trim()), line);
  }
  // An import made at run time whose bracket is on a later line, comments between, and import.meta
  // with its dot on the next: each named by the line the word is on.
  const apart = unread("const later = import // soon\n  /* or\n  later */\n  ('./extra.js');");
  assert.ok(apart.endsWith('hull.js has an import or export this script cannot convert: const later = import // soon\n'), apart);
  const meta = unread('const here = import\n  . /* the module\'s */ meta.url;');
  assert.ok(meta.endsWith('hull.js has an import or export this script cannot convert: const here = import\n'), meta);
});

test('a source folder with no name of its own is refused', () => {
  const run = spawnSync(process.execPath, [SCRIPT, 'petrel', path.parse(os.tmpdir()).root, '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /The source folder is .+, which has no name: a ship's source is a folder of its own\./);
});

test('a ship that borrows one ship\'s modules may import from one folder beside its own', () => {
  const said = refusal({
    'yard.js': "import { hull } from '../one/hull.js';\nimport { ring } from '../two/ring.js';\n",
    '../one/hull.js': 'export const hull = 1;\n',
    '../two/ring.js': 'export const ring = 2;\n',
  });
  assert.match(said, /Breakwater borrows only Petrel's modules, and its imports reach into \.\.\/one and \.\.\/two\./);
});

test('a borrowed module that is not the one its ship was converted from is refused, by its folder', () => {
  const said = refusal({
    'yard.js': "import { createPetrel } from '../one/spacecraft.js';\n",
    '../one/spacecraft.js': 'export const createPetrel = () => null;\n',
  });
  assert.match(said, /\.\.\/one\/spacecraft\.js is not the spacecraft module Petrel was converted from\. Breakwater borrows only Petrel's modules: if \.\.\/one is that ship's folder, import petrel from this source first\./);
});

test('an export the script cannot convert is refused with its line: a renamed one, and one passed on from another module', () => {
  for (const line of ['export { size as span };', "export { DRIVE } from './exhaust.js';", "export * from './exhaust.js';"]) {
    const said = refusal({ ...PETREL, 'hull.js': 'const size = 2;\nexport { size };\n' + line + '\n' }, 'petrel');
    assert.ok(said.includes('hull.js has an import or export this script cannot convert: ' + line), said);
  }
});

test('a source converts whatever its folder, its modules and the temporary folder are called', () => {
  const plain = checked('petrel', PETREL);
  assert.match(plain.stdout, /Petrel at unversioned: 4 modules, 1 meshes, 12 triangles, geometry [0-9a-f]{12}; ring: 1 meshes, 12 triangles/, plain.stderr);
  assert.match(plain.stdout, /Would change: .*hull\.js/);

  // An apostrophe and a space in a module's name, in the ship's folder and in the temporary folder,
  // and two modules whose names only begin as a device's does. The hull module also holds lines
  // that name import and export and are neither: prose (one line of it before a rule of slashes,
  // one before a line that opens with a star), two keys, a member, two other names, a JSDoc tag
  // and the word in quotes.
  const neither = [
    '// What the parts import, they export again. Nothing more to import',
    '/'.repeat(100),
    '/**',
    ' * The hull the yard and the station import',
    ' * from the Petrel.',
    ' */',
    "/** @import { Keel } from './keel.js' */",
    'const kit = {',
    '  import: (name) => name,',
    '  export: 2,',
    '};',
    "kit.import('./nothing.js');",
    'const $import = kit.import;',
    "$import('./nothing.js');",
    "class Crate { #import(name) { return name; } open() { return this.#import('./nothing.js'); } }",
    "new Crate().open(), ['import', \"import\"];",
    '',
  ].join('\n');
  const awkward = {
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'].replace("'./hull.js'", '"./the ship\'s hull.js"') +
      "import { size as one } from './console.js';\nimport { size as two } from './auxiliary.js';\n",
    "the ship's hull.js": PETREL['hull.js'] + neither,
    'console.js': PETREL['hull.js'],
    'auxiliary.js': PETREL['hull.js'],
  };
  delete awkward['hull.js'];
  const run = checked('petrel', awkward, { folder: "a ship's source", temp: "it's a temp" });
  assert.match(run.stdout, /Petrel at unversioned: 6 modules/, run.stderr);
  assert.match(run.stdout, /Would change: .*the ship's hull\.js/, run.stderr);
  assert.equal(run.stdout.match(/geometry [0-9a-f]{12}/)[0], plain.stdout.match(/geometry [0-9a-f]{12}/)[0], 'and builds the same ship');
});
