#!/usr/bin/env node
// Brings a ship model into the renderer. A model is written elsewhere as ES modules against
// @babylonjs/core; the renderer runs classic scripts against the BABYLON global. This converts one
// to the other mechanically and proves the result builds the same ship:
//
//   node scripts/import-ship.mjs <ship> <folder holding the ship's source> [--check]
//
// Each source module becomes one file under src/renderer/ships/<ship>/source/ that registers a
// factory with AUR.shipModule. A ship may be built on another's modules (a station on the ships
// docked at it): it imports them from that ship's folder beside its own, they must be the source
// that ship was converted from, and its files use that ship's converted modules. source.json
// beside them records the last source commit that touched
// the ship, a hash of every source file and of the file generated from it, and a fingerprint of the
// built geometry, and of each variant's; test/ships-source.test.js holds the committed files to the
// last two. --check writes nothing and reports whether the files on disk are current.
// Nothing here edits a model: a change to a ship is made at its source, then this runs again.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { lf, sha256, fingerprintOf, loadShipModules, rootOf, convertedShip } = require('./lib/ship-fingerprint.js');
// Loaded when a ship is first read: a source that is refused before that never pays for it.
const babylon = () => require('babylonjs');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHIPS_DIR = path.join(ROOT, 'src', 'renderer', 'ships');
const REGISTRY = path.join(SHIPS_DIR, 'modules.js');
const BABYLON_PACKAGE = '@babylonjs/core/';

// Per ship: the modules the app starts from (their imports are followed), the function that
// builds one ship, as [module, function] (it takes a scene and returns { root }), its variants,
// each the call made on what the build returns, as [method, ...arguments], and the ship whose
// modules it borrows, when it is built on another.
const SHIPS = {
  petrel: {
    entries: ['spacecraft.js', 'exhaust.js', 'light-probe.js'],
    build: ['spacecraft', 'createPetrel'],
    variants: { ring: ['setRing', true] },
  },
  breakwater: {
    entries: ['yard.js'],
    build: ['yard', 'createDrydock'],
    variants: {},
    borrows: 'petrel',
  },
};

const IMPORT = /^import\s*(?:\{([^}]*)\}\s*from\s*)?(['"])((?:(?!\2)[^\n])+)\2[ \t]*;?[ \t]*$/gm;
const EXPORT = /^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b)/gm;
// A list of the module's own names, alone on its lines: the factory returns every export by its
// name already. A renamed or re-exported name is left for LEFTOVER to refuse.
const EXPORT_LIST = /^export\s*\{\s*[\w$]+(?:\s*,\s*[\w$]+)*\s*,?\s*\}[ \t]*;?[ \t]*$\n?/gm;
// What is left of an import or export once the statements read above are gone. At the start of a
// line, any: a default or namespace import, one that is indented, a path with an escaped quote in
// it, a name exported from another module; its module would not be followed, or its export not
// returned. Anywhere, import.meta, and an import made at run time, which a classic script would
// keep and run: the word, then its bracket or .meta, with nothing but space, line breaks and
// comments (GAP) between. A key named import or export is neither, nor is a member, or a name in
// ASCII letters that ends in import. The script reads text, not syntax: a comment or a string
// that reads as one of these is refused with them, by the line the word is on.
const GAP = /(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/.*$)*/.source;
const LEFTOVER = new RegExp('^[ \\t]*(?:import|export)\\b(?!\\s*:)|(?<![$#\\w]|(?<!\\.\\.)\\.)import' + GAP + '(?:\\(|\\.' + GAP + 'meta\\b)', 'm');
const lineAt = (text, index) => text.split('\n')[text.slice(0, index).split('\n').length - 1];
/** A statement the script reads, as blanks: what is left keeps its place, and its line as written. */
const blank = (statement) => statement.replace(/[^\n]/g, ' ');

// The names the script takes, for a module, a borrowed ship's folder and the source folder: ones
// every checkout and every loader keeps as written, so it never has to ask how one folds a letter.
// Printable ASCII only: a line break or other control character would end the comment or the
// string the generated script writes the name in, and file systems differ over which accented
// and other letters are one. Nothing Windows changes or refuses: a backslash is a separator to it
// and steps up by one, a colon names a stream of another file, a dot or a space at the end is
// dropped, a ~ before a digit may be its short name for another file, and the other characters
// and a device's name (alone or before a dot, spaces between or not) cannot be a file's name at
// all. Nothing a module loader reads as part of an address (# and %). And not __proto__, which
// the record of a ship's modules cannot hold as a key.
const UNHELD = /[\\\/<>:"|?*#%]|~\d|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$) *(?:\.|$)|^__proto__(?:\.|$)/i;
const isName = (part) => /^[ -~]+$/.test(part) && !UNHELD.test(part);
const untaken = (name) => JSON.stringify(name) + ' is not a name this script takes: a name is plain ASCII, with no \\ < > : " | ? * # %, ' +
  'no ~ before a digit and no dot or space at the end, and is not a device\'s (nul, com1) or __proto__, so that every checkout keeps it as written.';
// Two such names that differ only in a letter's case are one on Windows and macOS, and are taken
// as one on every machine.
const folded = (name) => name.toLowerCase();

const fail = (message) => { throw new Error(message); };
const stemOf = (file) => path.basename(file).replace(/\.m?js$/, '');
/** `text` as a single-quoted string in the generated script. */
const quoted = (text) => "'" + text.replace(/[\\']/g, '\\$&') + "'";
const labelOf = (ship) => ship[0].toUpperCase() + ship.slice(1);
/** The module an import names, as a path from the ship's folder, or null for a package. */
const importedFile = (file, from) => (from.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), from)) : null);
const isBorrowed = (file) => file.includes('/');

/** `a, b as c` to [['a', 'a'], ['b', 'c']]. */
function namesOf(list) {
  return list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, alias] = part.split(/\s+as\s+/);
    return [name, alias || name];
  });
}

const destructure = (names) => names.map(([name, alias]) => (name === alias ? name : name + ': ' + alias)).join(', ');

/** Where a @babylonjs/core export lives on the UMD global. */
function babylonPath(name) {
  if (babylon()[name] !== undefined) return 'BABYLON';
  if (babylon().MeshBuilder[name] !== undefined) return 'BABYLON.MeshBuilder';
  return fail('The BABYLON global has no ' + name + '.');
}

/**
 * Reads the entry modules and every module they import, in dependency order, each named by its
 * path from the ship's folder: its own, and those borrowed from another ship's folder beside it.
 */
function readModules(sourceDir, entries) {
  const modules = new Map();
  const visiting = new Set();
  function visit(file, importer) {
    if (modules.has(file)) return;
    if (visiting.has(file)) fail('Circular import through ' + file + '.');
    visiting.add(file);
    const from = path.join(sourceDir, file);
    const found = fs.statSync(from, { throwIfNoEntry: false });
    if (!found || !found.isFile()) fail('There is no module ' + from + ', which ' + (importer ? importer + ' imports.' : 'the ship starts from.'));
    const text = lf(fs.readFileSync(from, 'utf8'));
    const imports = [...text.matchAll(IMPORT)].map((match) => ({ names: namesOf(match[1] || ''), from: match[3] }));
    // Refused here, before the module's imports are followed and the source is loaded: what is
    // left once the statements convert() rewrites are gone is what it could not rewrite.
    const leftover = text.replace(IMPORT, blank).replace(EXPORT, blank).replace(EXPORT_LIST, blank).match(LEFTOVER);
    if (leftover) fail(file + ' has an import or export this script cannot convert: ' + lineAt(text, leftover.index).trim());
    for (const { from } of imports) {
      if (from.startsWith(BABYLON_PACKAGE)) continue;
      const target = importedFile(file, from);
      // A module of the ship's own folder, or of one folder beside it (a borrowed ship's source).
      const parts = target ? target.split('/') : [];
      const beside = parts.length === 3 && parts[0] === '..';
      const names = beside ? parts.slice(1) : parts;
      if (names.length !== (beside ? 2 : 1) || names.some((name) => ['', '.', '..'].includes(name))) {
        fail(file + ' imports ' + from + ': only modules in the ship\'s own folder, in a borrowed ship\'s beside it and ' + BABYLON_PACKAGE + ' are supported.');
      }
      const odd = names.find((name) => !isName(name));
      if (odd !== undefined) fail(file + ' imports ' + from + ', and ' + untaken(odd));
      // Its own folder reached from outside would be taken for a borrowed ship's, and so would a
      // folder beside it a letter's case from the ship's own.
      if (beside && folded(names[0]) === folded(path.basename(sourceDir))) {
        fail(file + ' imports ' + from + ', from a folder named as the ship\'s own: its own modules are imported from there (./), and a borrowed ship\'s folder has another name.');
      }
      visit(target, file);
    }
    visiting.delete(file);
    modules.set(file, { file, stem: stemOf(file), text, imports });
  }
  for (const entry of entries) visit(entry);
  // A borrowed module is named by the ship it comes from, and checked against that ship's record.
  const { own = [], borrowed = [] } = Object.groupBy(modules.values(), ({ file }) => (isBorrowed(file) ? 'borrowed' : 'own'));
  // Each becomes <stem>.js in one folder of a repository that Windows and macOS check out too,
  // where two names alike but for a letter's case are one file.
  const stems = new Map();
  for (const { stem, file } of own) {
    const named = stems.get(folded(stem));
    if (named) fail('Two modules are named ' + stem + ' (' + named + ' and ' + file + ').');
    stems.set(folded(stem), file);
  }
  return { own, borrowed };
}

/** A borrowed module must be the very source the ship it comes from was converted from. */
function checkBorrowed(ship, borrows, lender, borrowed) {
  if (borrowed.length && !lender) fail(labelOf(ship) + ' imports ' + borrowed[0].file + ', and it borrows from no ship.');
  // One ship is borrowed from, so one folder beside the ship's own holds every borrowed module.
  const folders = [...new Set(borrowed.map(({ file }) => path.posix.dirname(file)))];
  if (folders.length > 1) fail(labelOf(ship) + ' borrows only ' + labelOf(borrows) + '\'s modules, and its imports reach into ' + folders.join(' and ') + '.');
  for (const { file, stem, text } of borrowed) {
    const known = lender.record.modules[stem];
    if (!known || known.sha256 !== sha256(text)) {
      fail(file + ' is not the ' + stem + ' module ' + labelOf(borrows) + ' was converted from. ' + labelOf(ship) + ' borrows only ' +
        labelOf(borrows) + '\'s modules: if ' + path.posix.dirname(file) + ' is that ship\'s folder, import ' + borrows + ' from this source first.');
    }
  }
}

/**
 * The source as real ES modules, with Babylon coming from the UMD build: what each of the ship's
 * own modules exports, straight from the module loader, and the reference the converted files
 * must match.
 */
async function loadOriginal(sourceDir, own, borrowed) {
  const modules = [...own, ...borrowed];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-import-'));
  // The ship's folder under its own name, with a borrowed ship's beside it as at the source:
  // readModules took no module from a folder beside it a letter's case from that name.
  const home = path.join(dir, 'ships', path.basename(sourceDir));
  const shim = pathToFileURL(path.join(dir, '__babylon.mjs')).href;
  try {
    const names = new Set(modules.flatMap((module) => module.imports)
      .filter(({ from }) => from.startsWith(BABYLON_PACKAGE)).flatMap(({ names: list }) => list.map(([name]) => name)));
    fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
    fs.writeFileSync(path.join(dir, '__babylon.mjs'), [...names]
      .map((name) => 'export const ' + name + ' = globalThis.' + babylonPath(name) + '.' + name + ';\n').join(''));
    for (const { file, text } of modules) {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), text.replace(IMPORT, (statement, list, quote, from) => {
        if (!from.startsWith(BABYLON_PACKAGE)) return statement;
        return list ? 'import {' + list + '} from ' + JSON.stringify(shim) + ';' : '';
      }));
    }
    globalThis.BABYLON = babylon();
    const loaded = new Map();
    for (const { file, stem } of own) loaded.set(stem, await import(pathToFileURL(path.join(home, file)).href));
    return loaded;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * One module as a classic script: its imports become lookups (a borrowed module by the name of
 * the ship it comes from), its exports the factory's result.
 */
function convert(ship, borrows, module, exported) {
  const body = module.text.replace(IMPORT, (statement, list, quote, from) => {
    const target = importedFile(module.file, from);
    const local = target && 'use(' + quoted((isBorrowed(target) ? borrows : ship) + '/' + stemOf(target)) + ')';
    // Imported for its side effects: a ship module still has to run; Babylon's are in the UMD build already.
    if (!list) return local ? local + ';' : '';
    const names = namesOf(list);
    if (local) return 'const { ' + destructure(names) + ' } = ' + local + ';';
    const groups = Map.groupBy(names, ([name]) => babylonPath(name));
    return [...groups].map(([where, group]) => 'const { ' + destructure(group) + ' } = ' + where + ';').join('\n');
  }).replace(EXPORT, '').replace(EXPORT_LIST, '');
  return [
    '// @ts-check',
    '// Generated by scripts/import-ship.mjs from ' + labelOf(ship) + "'s " + module.file + ' (source.json names the commit). Do not',
    '// edit this file: change the ship at its source and run the script again.',
    "'use strict';",
    '',
    'window.AUR.shipModule(' + quoted(ship + '/' + module.stem) + ', function (use) {',
    body.replace(/^\n+|\n+$/g, ''),
    'return { ' + exported.join(', ') + ' };',
    '});',
    '',
  ].join('\n');
}

// The last commit that touched the ship's folder, so commits elsewhere in its repository change nothing here.
function sourceCommit(sourceDir) {
  const git = (...args) => execFileSync('git', ['-C', sourceDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const commit = git('log', '-1', '--format=%h', '--abbrev=12', '--', '.');
    return commit ? commit + (git('status', '--porcelain', '--', '.') ? '-modified' : '') : 'unversioned';
  } catch (error) {
    return 'unversioned';
  }
}

async function main() {
  const [ship, sourceArg] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  const check = process.argv.includes('--check');
  const spec = SHIPS[ship];
  if (!spec || !sourceArg) fail('Usage: node scripts/import-ship.mjs <' + Object.keys(SHIPS).join('|') + '> <source folder> [--check]');
  const sourceDir = path.resolve(sourceArg);
  if (!path.basename(sourceDir)) fail('The source folder is ' + sourceDir + ', which has no name: a ship\'s source is a folder of its own.');
  // Its name is compared with a borrowed ship's folder's, and names its folder in the temporary layout.
  if (!isName(path.basename(sourceDir))) fail('The source folder is ' + sourceDir + ', and ' + untaken(path.basename(sourceDir)));
  const outDir = path.join(SHIPS_DIR, ship, 'source');
  const commit = sourceCommit(sourceDir);
  const { own, borrowed } = readModules(sourceDir, spec.entries);
  const lender = spec.borrows ? convertedShip(SHIPS_DIR, spec.borrows) : null;
  if (lender && lender.record.borrows) fail(labelOf(ship) + ' is built on ' + spec.borrows + ', which is built on ' + lender.record.borrows + ': a ship is built on one that stands by itself.');
  checkBorrowed(ship, spec.borrows, lender, borrowed);
  const original = await loadOriginal(sourceDir, own, borrowed);
  const [buildModule, buildFunction] = spec.build;

  const files = new Map();
  const record = { ship, commit, build: spec.build, borrows: spec.borrows, modules: {}, geometry: null, variants: {} };
  for (const module of own) {
    const exported = Object.keys(original.get(module.stem));
    const generated = convert(ship, spec.borrows, module, exported);
    files.set(module.stem + '.js', generated);
    record.modules[module.stem] = { source: module.file, sha256: sha256(module.text), generated: sha256(generated), exports: exported };
  }

  // The converted files must build the ship the source builds, vertex for vertex, in every variant.
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-import-out-'));
  try {
    for (const [name, text] of files) fs.writeFileSync(path.join(stage, name), text);
    const staged = [...files.keys()].map((name) => path.join(stage, name));
    const use = loadShipModules(babylon(), REGISTRY, [...(lender ? lender.files : []), ...staged]);
    const proven = (call, label) => {
      const reference = fingerprintOf(babylon(), (scene) => rootOf(original.get(buildModule)[buildFunction](scene), call));
      const geometry = fingerprintOf(babylon(), (scene) => rootOf(use(ship + '/' + buildModule)[buildFunction](scene), call));
      if (JSON.stringify(reference) !== JSON.stringify(geometry)) {
        fail('The converted modules build a different ' + label + ': ' + JSON.stringify(geometry) + ' against ' + JSON.stringify(reference));
      }
      return geometry;
    };
    record.geometry = proven(null, 'ship');
    for (const [name, call] of Object.entries(spec.variants)) record.variants[name] = { call, geometry: proven(call, name + ' variant') };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  files.set('source.json', JSON.stringify(record, null, 2) + '\n');

  const onDisk = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
  const stale = onDisk.filter((name) => !files.has(name));
  const changed = [...files].filter(([name, text]) => !onDisk.includes(name) || lf(fs.readFileSync(path.join(outDir, name), 'utf8')) !== text)
    .map(([name]) => name);
  if (!check) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const name of stale) fs.rmSync(path.join(outDir, name));
    for (const name of changed) fs.writeFileSync(path.join(outDir, name), files.get(name));
  }
  const counts = ({ meshes, triangles, sha256: hash }) => meshes + ' meshes, ' + triangles + ' triangles, geometry ' + hash.slice(0, 12);
  console.log(labelOf(ship) + ' at ' + commit + ': ' + own.length + ' modules, ' + counts(record.geometry) +
    Object.entries(record.variants).map(([name, { geometry }]) => '; ' + name + ': ' + counts(geometry)).join('') + '.');
  console.log((check ? 'Would change: ' : 'Wrote: ') + (changed.join(', ') || 'nothing') + (stale.length ? '; removed: ' + stale.join(', ') : ''));
  console.log('Script tags, after ships/modules.js:');
  for (const name of files.keys()) if (name.endsWith('.js')) console.log('  <script src="ships/' + ship + '/source/' + name + '"></script>');
  if (check && (changed.length || stale.length)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
