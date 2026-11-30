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
    return spawnSync(process.execPath, [SCRIPT, ship, path.join(dir, folder), '--check'], { encoding: 'utf8', env });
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
  // The last two hold a carriage return and a line separator, which would break the generated script.
  for (const from of ['../../hull.js', '../one/../../hull.js', '../one/keel/hull.js', './..\\\\..\\\\hull.js', '../..\\\\one/hull.js', '..', './hu\rll.js', './hu\u2028ll.js']) {
    assert.match(refusal({ 'yard.js': `import { hull } from '${from}';\n` }), outside, JSON.stringify(from));
  }
  // A name Windows does not keep as written: a reserved character, a device's name (COM1 with a
  // superscript digit is one too), a dot or a space at the end.
  const superscript = './com' + String.fromCharCode(0xb9) + '.js';
  for (const from of ['./hu:ll.js', './hu?ll.js', './hu*ll.js', './hull.js.', './hull.js ', './nul.js', './AUX.js', superscript, './CONIN$.js', '../one./hull.js', '../com1/hull.js']) {
    assert.match(refusal({ 'yard.js': `import { hull } from '${from}';\n` }), outside, JSON.stringify(from));
  }
  // Its own folder reached from outside is not a borrowed ship's, and neither is a folder beside it
  // that some file system holds under the same name (a letter's case apart, or an accent written
  // as one character or as two): on every machine, whatever its own file system does.
  const named = /yard\.js imports \.\.\/[^/]+\/hull\.js, from a folder named as the ship's own: its own modules are imported from there \(\.\/\), and a borrowed ship's folder has another name\./;
  const [composed, apart] = [String.fromCharCode(0xe9), 'e' + String.fromCharCode(0x301)].map((e) => 'caf' + e);
  for (const [folder, beside] of [['yard', 'yard'], ['yard', 'Yard'], [composed, apart]]) {
    const said = refusal({ 'yard.js': `import { hull } from '../${beside}/hull.js';\n`, 'hull.js': 'export const hull = 1;\n' }, 'breakwater', { folder });
    assert.match(said, named, JSON.stringify([folder, beside]));
  }
});

test('two modules whose names differ only in a letter\'s case, or in how an accent is written, are refused: their files would be one on Windows or macOS', () => {
  const said = refusal({
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'] + "import { size as other } from './Hull.js';\n",
    'Hull.js': PETREL['hull.js'],
  }, 'petrel');
  assert.match(said, /Two modules are named Hull \(hull\.js and Hull\.js\)\./);

  // One letter with its accent, and the letter followed by the accent: one name on macOS. And the
  // two small sigmas, which have one capital between them.
  const accents = [String.fromCharCode(0xe9), 'e' + String.fromCharCode(0x301)].map((e) => 'caf' + e + '.js');
  const sigmas = [0x3c3, 0x3c2].map((code) => 'o' + String.fromCharCode(code) + '.js');
  for (const [one, two] of [accents, sigmas]) {
    const said = refusal({
      ...PETREL,
      'spacecraft.js': PETREL['spacecraft.js'] + `import { size as one } from './${one}';\nimport { size as two } from './${two}';\n`,
      [one]: PETREL['hull.js'],
      [two]: PETREL['hull.js'],
    }, 'petrel');
    assert.match(said, /Two modules are named (?:caf|o)/, JSON.stringify([one, two]));
  }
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
  ];
  for (const line of lines) {
    const said = refusal({ ...PETREL, 'hull.js': PETREL['hull.js'] + line + '\n', 'extra.js': PETREL['hull.js'], "the ship's extra.js": PETREL['hull.js'] }, 'petrel');
    assert.ok(said.includes('hull.js has an import or export this script cannot convert: ' + line.trim()), said);
  }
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
  // and two modules whose names only begin as a device's does.
  const awkward = {
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'].replace("'./hull.js'", '"./the ship\'s hull.js"') +
      "import { size as one } from './console.js';\nimport { size as two } from './auxiliary.js';\n",
    "the ship's hull.js": PETREL['hull.js'],
    'console.js': PETREL['hull.js'],
    'auxiliary.js': PETREL['hull.js'],
  };
  delete awkward['hull.js'];
  const run = checked('petrel', awkward, { folder: "a ship's source", temp: "it's a temp" });
  assert.match(run.stdout, /Petrel at unversioned: 6 modules/, run.stderr);
  assert.match(run.stdout, /Would change: .*the ship's hull\.js/, run.stderr);
  assert.equal(run.stdout.match(/geometry [0-9a-f]{12}/)[0], plain.stdout.match(/geometry [0-9a-f]{12}/)[0], 'and builds the same ship');
});
