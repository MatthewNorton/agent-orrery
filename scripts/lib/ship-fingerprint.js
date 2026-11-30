'use strict';

// Ship models in Node: converted ship modules run against the real Babylon build on a NullEngine
// (with a stand-in 2D canvas, since a model paints its own textures), and a built ship reduces to
// a fingerprint of its geometry. scripts/import-ship.mjs and the tests share this.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const lf = (text) => text.replace(/\r\n/g, '\n');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// A 2D context that accepts every call and returns blank pixels.
function blankContext() {
  const nothing = () => {};
  const gradient = { addColorStop: nothing };
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  const known = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    getImageData: (x, y, width, height) => pixels(width, height),
    createImageData: pixels,
    measureText: () => ({ width: 0 }),
  };
  return new Proxy(known, { get: (target, key) => (key in target ? target[key] : nothing), set: () => true });
}

class BlankCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.context = blankContext();
  }
  getContext() { return this.context; }
}

/** Returns what `work()` returns and runs `cleanUp`: at once, or when the promise it returns settles. */
function cleanUpAfter(work, cleanUp) {
  let result;
  try {
    result = work();
  } finally {
    if (!(result instanceof Promise)) cleanUp();
  }
  return result instanceof Promise ? result.finally(cleanUp) : result;
}

/** Runs `work` with a stand-in for the canvas Babylon makes a DynamicTexture from. */
function withCanvas(work) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'OffscreenCanvas');
  const before = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = BlankCanvas;
  return cleanUpAfter(work, () => {
    if (had) globalThis.OffscreenCanvas = before;
    else delete globalThis.OffscreenCanvas;
  });
}

/** Runs `work(scene)` on a scene of its own (a NullEngine), which is gone once the work is done. */
function onNullScene(BABYLON, work) {
  const engine = new BABYLON.NullEngine();
  return cleanUpAfter(() => work(new BABYLON.Scene(engine)), () => engine.dispose());
}

// A number is rounded where it lies 0.382 of the way from one whole number to the next (the golden
// section, this far short of half-way): a number written in a few decimals or as a simple fraction
// does not lie there, where its last bit would decide which way it rounds.
const GRID_OFFSET = 0.11803398875;

/** `values` as whole numbers of `perUnit` to a unit, as bytes. A number no geometry holds is refused. */
function rounded(values, perUnit, what) {
  const steps = new Int32Array(values ? values.length : 0);
  for (let i = 0; i < steps.length; i++) {
    const step = Math.round(values[i] * perUnit + GRID_OFFSET);
    if (!(Math.abs(step) < 2 ** 31)) throw new RangeError(`${what} holds ${values[i]}, which no ship's geometry does.`);
    steps[i] = step;
  }
  return Buffer.from(steps.buffer);
}

// Each mesh's positions, normals and UVs, rounded to 1e-5, and where it stands: its world matrix,
// since an instance has its source's vertices and a place of its own. Babylon keeps a matrix as
// 32-bit floats, so it is rounded to 1e-4, and a part moved by less than that is not seen. Each
// mesh is hashed by itself and the hashes are sorted, so the order Babylon lists a ship's meshes
// in is no part of the result.
function fingerprint(root) {
  let triangles = 0;
  const hashes = root.getChildMeshes(false).map((mesh) => {
    const hash = crypto.createHash('sha256');
    const part = (kind, bytes) => hash.update(kind + ' ' + bytes.length + '\n').update(bytes);
    // A part that is switched off is told from the same part shown.
    hash.update(mesh.name + '|' + (mesh.parent ? mesh.parent.name : '') + (mesh.isEnabled() ? '' : '|off') + '\n');
    part('place', rounded(mesh.computeWorldMatrix(true).m, 1e4, `${mesh.name}'s place`));
    for (const kind of ['position', 'normal', 'uv']) part(kind, rounded(mesh.getVerticesData(kind), 1e5, `${mesh.name}'s ${kind} data`));
    const indices = Uint32Array.from(mesh.getIndices() || []);
    part('index', Buffer.from(indices.buffer));
    triangles += indices.length / 3;
    return hash.digest('hex');
  });
  return { meshes: hashes.length, triangles, sha256: sha256(hashes.sort().join('\n')) };
}

/**
 * Runs the renderer's ship module registry and the given renderer files as the page would, on
 * the AUR given (the helpers those files read), and returns the registry's `use`: `use(name)`
 * gives a module's exports.
 */
function loadShipModules(BABYLON, registryFile, moduleFiles, AUR = {}) {
  const window = { AUR };
  for (const file of [registryFile, ...moduleFiles]) {
    new Function('window', 'BABYLON', lf(fs.readFileSync(file, 'utf8')))(window, BABYLON);
  }
  return window.AUR.useShipModule;
}

/** The fingerprint of the ship `build(scene)` returns the root of. */
function fingerprintOf(BABYLON, build) {
  return withCanvas(() => onNullScene(BABYLON, (scene) => fingerprint(build(scene))));
}

/** The root of a ship a model's build returned, after a variant's call on it ([method, ...arguments]) when one is given. */
function rootOf(ship, call) {
  if (call) ship[call[0]](...call.slice(1));
  return ship.root;
}

/**
 * A converted ship under `shipsDir` (src/renderer/ships): its source.json, and its converted
 * modules as files, after those of the ship it is built on when it borrows one's.
 */
function convertedShip(shipsDir, ship) {
  const read = (name) => {
    const dir = path.join(shipsDir, name, 'source');
    const recordFile = path.join(dir, 'source.json');
    if (!fs.existsSync(recordFile)) throw new Error(`${name} has not been converted (there is no ${recordFile}): import ${name} first.`);
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    return { record, files: Object.keys(record.modules).map((stem) => path.join(dir, stem + '.js')) };
  };
  const { record, files } = read(ship);
  if (!record.borrows) return { record, files };
  // The importer lets a ship reach into one folder beside its own, so the ship it is built on stands by itself.
  const lender = read(record.borrows);
  if (lender.record.borrows) throw new Error(`${ship} is built on ${record.borrows}, which is built on ${lender.record.borrows}: a ship is built on one that stands by itself.`);
  return { record, files: [...lender.files, ...files] };
}

module.exports = { lf, sha256, withCanvas, onNullScene, fingerprintOf, loadShipModules, rootOf, convertedShip };
