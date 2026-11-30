'use strict';

// The converted ship models under src/renderer/ships/<ship>/source/ are generated files
// (scripts/import-ship.mjs). These tests hold them to the record the script wrote beside them, so
// a hand edit, a missing script tag or a model that no longer builds fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BABYLON = require('babylonjs');
const { lf, sha256, fingerprintOf, loadShipModules, rootOf, convertedShip } = require('../scripts/lib/ship-fingerprint.js');
const { scriptTags } = require('./support/renderer-source');

const SHIPS = path.join(__dirname, '..', 'src', 'renderer', 'ships');
const scripts = scriptTags();
const ships = fs.readdirSync(SHIPS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(SHIPS, entry.name, 'source', 'source.json')))
  .map((entry) => entry.name);
const recordOf = (ship) => convertedShip(SHIPS, ship).record;

test('at least one ship model is converted, Petrel with its survey ring as a variant', () => {
  assert.ok(ships.includes('petrel'));
  assert.deepEqual(recordOf('petrel').variants.ring.call, ['setRing', true]);
});

test('Breakwater is built on Petrel: it borrows that ship\'s modules and converts none of them again', () => {
  const { borrows, modules } = recordOf('breakwater');
  assert.equal(borrows, 'petrel');
  assert.deepEqual(Object.keys(modules).filter((stem) => stem in recordOf('petrel').modules), []);
  const yard = fs.readFileSync(path.join(SHIPS, 'breakwater', 'source', 'yard.js'), 'utf8');
  assert.ok(yard.includes("use('petrel/spacecraft')"), 'the ships parked on it are the Petrel the fleet flies');
});

test('the fingerprint covers where each part stands and how it is turned, an instanced part too', () => {
  const yard = (x, turn = 0) => fingerprintOf(BABYLON, (scene) => {
    const root = new BABYLON.TransformNode('root', scene);
    const hull = BABYLON.MeshBuilder.CreateBox('hull', { size: 1 }, scene);
    const parked = hull.createInstance('parked');
    hull.parent = parked.parent = root;
    parked.position.x = x;
    parked.rotation.y = turn;
    return root;
  }).sha256;
  assert.equal(yard(5), yard(5));
  assert.notEqual(yard(5), yard(6), 'the same parts, one parked elsewhere');
  assert.notEqual(yard(5), yard(5, Math.PI / 2), 'the same parts, one turned');
});

test('the fingerprint tells a part that is switched off from the same part shown', () => {
  const ship = (shown) => fingerprintOf(BABYLON, (scene) => {
    const root = new BABYLON.TransformNode('root', scene);
    const ring = BABYLON.MeshBuilder.CreateBox('ring', { size: 1 }, scene);
    ring.parent = root;
    ring.setEnabled(shown);
    return root;
  });
  assert.notEqual(ship(false).sha256, ship(true).sha256);
  assert.deepEqual([ship(false).meshes, ship(false).triangles], [1, 12], 'and still counts it');
});

test('a ship built on one that is not converted, on itself, or on one that is built on another, is refused by name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converted-ship-test-'));
  try {
    const record = (ship, borrows) => {
      fs.mkdirSync(path.join(dir, ship, 'source'), { recursive: true });
      fs.writeFileSync(path.join(dir, ship, 'source', 'source.json'), JSON.stringify({ modules: { hull: {} }, borrows }));
    };
    record('tug', 'barge');
    assert.throws(() => convertedShip(dir, 'tug'), /barge has not been converted \(there is no .+barge[\\/]source[\\/]source\.json\): import barge first\./);
    record('barge', 'tug');
    assert.throws(() => convertedShip(dir, 'tug'), /tug is built on barge, which is built on tug: a ship is built on one that stands by itself\./);
    record('tug', 'tug');
    assert.throws(() => convertedShip(dir, 'tug'), /tug is built on tug, which is built on tug: /);
    record('tug', 'barge');
    record('barge');
    assert.deepEqual(convertedShip(dir, 'tug').files.map((file) => path.relative(dir, file).split(path.sep)[0]), ['barge', 'tug'], 'the ship it is built on first');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the fingerprint does not turn on a number\'s last bit or on the order of the meshes, and refuses a number no geometry holds', () => {
  // Two parts of one name, made in the order given; the smaller one's first coordinate is x, and it stands at `place`.
  const ship = (x, sizes = [1, 2], place = 0) => fingerprintOf(BABYLON, (scene) => {
    const root = new BABYLON.TransformNode('root', scene);
    for (const size of sizes) {
      const box = BABYLON.MeshBuilder.CreateBox('part', { size, updatable: true }, scene);
      box.parent = root;
      if (size !== 1) continue;
      box.setVerticesData('position', [x, ...box.getVerticesData('position').slice(1)]);
      box.position.x = place;
    }
    return root;
  }).sha256;
  // Six decimals ending in 5: half-way between two hundred-thousandths.
  for (const written of [0.282515, -0.282515]) {
    assert.equal(ship(written + 1e-12), ship(written - 1e-12), 'the same number, computed a last bit apart');
    assert.notEqual(ship(written), ship(written + 1e-5), 'a hundred-thousandth is seen');
  }
  assert.equal(ship(0.5), ship(0.5, [2, 1]), 'the same parts, listed the other way round');
  assert.notEqual(ship(0.5), ship(0.5, [1, 2], 0.001), 'the same parts, one a thousandth of a unit aside');
  assert.throws(() => ship(NaN), /part's position data holds NaN/);
  assert.throws(() => ship(3e4), /part's position data holds 30000/, 'past what the fingerprint can count');
  assert.throws(() => ship(0.5, [1, 2], Infinity), /part's place holds (Infinity|NaN)/);
});

test('every folder under ships/ is a converted model with its adapter', () => {
  const folders = fs.readdirSync(SHIPS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(folders, ships);
  for (const ship of ships) assert.ok(fs.existsSync(path.join(SHIPS, ship, 'model.js')), ship + '/model.js');
});

for (const ship of ships) {
  const dir = path.join(SHIPS, ship, 'source');
  const record = recordOf(ship);
  const stems = Object.keys(record.modules);

  test(`${ship}: the folder holds exactly the recorded modules, as the script generated them`, () => {
    assert.equal(record.ship, ship);
    assert.match(record.commit, /^[0-9a-f]{12}$/, 'converted from a clean source commit');
    assert.deepEqual(fs.readdirSync(dir).sort(), [...stems.map((stem) => stem + '.js'), 'source.json'].sort());
    for (const stem of stems) {
      const text = lf(fs.readFileSync(path.join(dir, stem + '.js'), 'utf8'));
      const lines = text.split('\n');
      assert.equal(lines[0], '// @ts-check', stem);
      assert.match(lines[1], /^\/\/ Generated by scripts\/import-ship\.mjs /, stem);
      assert.ok(lines.length <= 400, `${stem}.js is ${lines.length} lines`);
      assert.equal(sha256(text), record.modules[stem].generated,
        `${stem}.js is not what scripts/import-ship.mjs wrote: change the ship at its source and run the script`);
    }
  });

  // A module runs when it is first used, so the order among a ship's modules is free; the registry
  // comes before them, the model registry before the adapter, and all of it before ship-assets. An
  // adapter may read a module's constants as it loads, so it comes after the ship's modules.
  test(`${ship}: index.html loads the registry, the modules, the model registry and the adapter, in that order`, () => {
    const at = (file) => {
      assert.ok(scripts.includes(file), file + ' has a script tag');
      return scripts.indexOf(file);
    };
    const modules = stems.map((stem) => at(`ships/${ship}/source/${stem}.js`));
    assert.ok(Math.min(...modules) > at('ships/modules.js'), 'the modules load after ships/modules.js');
    assert.ok(at('ships/models.js') > at('ships/modules.js'));
    assert.ok(at(`ships/${ship}/model.js`) > at('ships/models.js'), 'the adapter registers with ships/models.js');
    assert.ok(at(`ships/${ship}/model.js`) > Math.max(...modules), 'the adapter finds its ship\'s modules loaded');
    assert.ok(at('ship-assets.js') > at(`ships/${ship}/model.js`), 'ship-assets finds the model registered');
    if (record.borrows) {
      assert.ok(at(`ships/${ship}/model.js`) > at(`ships/${record.borrows}/model.js`), 'its adapter reads the adapter of the ship it is built on');
    }
  });

  test(`${ship}: the modules export what was recorded and build the recorded ship`, () => {
    const use = loadShipModules(BABYLON, path.join(SHIPS, 'modules.js'), convertedShip(SHIPS, ship).files);
    for (const stem of stems) {
      assert.deepEqual(Object.keys(use(`${ship}/${stem}`)), record.modules[stem].exports, stem);
    }
    const [module, build] = record.build;
    // The fingerprint of the ship the recorded build makes, after a variant's call when one is given.
    const built = (call) => fingerprintOf(BABYLON, (scene) => rootOf(use(`${ship}/${module}`)[build](scene), call));
    assert.deepEqual(built(), record.geometry);
    for (const [name, { call, geometry }] of Object.entries(record.variants)) assert.deepEqual(built(call), geometry, name);
  });
}
