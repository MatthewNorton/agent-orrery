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
function refusal(files, ship = 'breakwater') {
  const run = checked(ship, files);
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
  // Its own folder reached from outside is not a borrowed ship's, however Windows and macOS let it be spelled.
  for (const folder of process.platform === 'linux' ? ['yard'] : ['yard', 'Yard']) {
    assert.match(refusal({ 'yard.js': `import { hull } from '../${folder}/hull.js';\n`, 'hull.js': 'export const hull = 1;\n' }),
      new RegExp(`yard\\.js imports \\.\\./${folder}/hull\\.js, a module of the ship's own folder: import it from there \\(\\./\\)\\.`));
  }
});

test('two modules whose names differ only in a letter\'s case are refused: their files would be one on Windows and macOS', () => {
  const said = refusal({
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'] + "import { size as other } from './Hull.js';\n",
    'Hull.js': PETREL['hull.js'],
  }, 'petrel');
  assert.match(said, /Two modules are named Hull \((?:hull\.js and Hull\.js)\)\./);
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

  // An apostrophe and a space in a module's name, in the ship's folder and in the temporary folder.
  const awkward = {
    ...PETREL,
    'spacecraft.js': PETREL['spacecraft.js'].replace("'./hull.js'", '"./the ship\'s hull.js"'),
    "the ship's hull.js": PETREL['hull.js'],
  };
  delete awkward['hull.js'];
  const run = checked('petrel', awkward, { folder: "a ship's source", temp: "it's a temp" });
  assert.match(run.stdout, /Would change: .*the ship's hull\.js/, run.stderr);
  assert.equal(run.stdout.match(/geometry [0-9a-f]{12}/)[0], plain.stdout.match(/geometry [0-9a-f]{12}/)[0], 'and builds the same ship');
});
