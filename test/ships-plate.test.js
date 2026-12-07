'use strict';

// A ship's own name on its hull (src/renderer/ships/plate.js): the Petrel's stock plate, where its
// converted source letters it, and the hull a ship has apart in focus mode lettered for that ship
// on the real Babylon build.
const test = require('node:test');
const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { readRenderer } = require('./support/renderer-source');
const { hullOf, ship, sameItems } = require('./support/ship-assets');
const { loadShipModels, onSystem } = require('./support/ships-models');

const FADED = 0.16;
const petrelPlate = () => loadShipModels().shipModels.model('petrel').plate;

// A 2D canvas that keeps what is lettered on it, for the canvases the plate makes.
function recordingCanvas() {
  return class {
    constructor(width, height) {
      Object.assign(this, { width, height, lettered: [] });
      const canvas = this;
      const state = { font: '', fillStyle: '' };
      const known = {
        canvas,
        fillText: (text, x, y) => canvas.lettered.push({ text, y, font: state.font, ink: state.fillStyle }),
        measureText: (text) => ({ width: String(text).length * Number((/(\d+(?:\.\d+)?)px/.exec(state.font) || [0, 10])[1]) * 0.6 }),
        getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      };
      this.context = new Proxy(known, {
        get: (target, key) => (key in target ? target[key] : key in state ? state[key] : () => {}),
        set: (target, key, value) => { state[key] = value; return true; },
      });
    }
    getContext() { return this.context; }
  };
}

test("the Petrel's plate is where its converted source letters the registry, in the inks it letters it in", () => {
  const plate = petrelPlate();
  const source = readRenderer('ships/petrel/source/surfaces.js');
  const registry = /function registry\(ctx,ink\) \{([\s\S]*?)\n\}/.exec(source)[1];
  const frame = /ctx\.translate\(([\d.]+),([\d.]+)\); ctx\.rotate\(([^)]+)\);( ctx\.scale\(1,-1\);)?/.exec(registry);
  assert.deepEqual(plate.frame, {
    at: [Number(frame[1]), Number(frame[2])], turn: Function('return ' + frame[3])(), mirror: Boolean(frame[4]),
  });
  const lines = [...registry.matchAll(/ctx\.font='([^']+)'; ctx\.fillText\('([^']+)',0,(-?[\d.]+)\);/g)];
  assert.deepEqual(plate.lines.map(({ stock, font, y }) => ({ stock, font, y })),
    lines.map(([, font, stock, y]) => ({ stock, font, y: Number(y) })), 'the stock lines, as the source letters them');
  assert.match(source, /hull\.albedoTexture=paintTexture\(scene,'airframe livery',paintSkin,1024\);/);
  assert.match(source, /surfaceMap\(hull,maps\.finish\);/, 'the finish map is the hull\'s metallic texture');
  assert.match(/function paintSkin[\s\S]*?\n\}/.exec(source)[0], new RegExp(`registry\\(ctx,'${plate.maps.albedoTexture}'\\);`));
  assert.match(/function panelMaps[\s\S]*?\n\}/.exec(source)[0], new RegExp(`registry\\(ctx,'${plate.maps.metallicTexture.replace(/[()]/g, '\\$&')}'\\);`));
  assert.ok(source.includes(`const hull=finish('${plate.finish}',`), 'the finish that carries it');
});

test('a plate reads the ship\'s name over its model, or its provider when no model is known', () => {
  const AUR = loadShipModels();
  assert.deepEqual(AUR.shipPlate.wording({ name: 'Codex-7', provider: 'codex', model: 'gpt-6.2-astra' }), ['CODEX-7', 'GPT-6.2-ASTRA']);
  assert.deepEqual(AUR.shipPlate.wording({ name: 'Claude-3', provider: 'claude' }), ['CLAUDE-3', 'CLAUDE']);
});

test('the stock box holds the stock lettering on a turned, mirrored plate, inside the map', () => {
  const plate = petrelPlate();
  const box = loadShipModels().shipPlate.stockBox(plate, 1024);
  // Turned a quarter, the lines run down the map and stand across it, the model's line on the left of the name's.
  assert.ok(box.x < plate.frame.at[0] - plate.lines[1].y && box.x + box.width > plate.frame.at[0] + 17, 'both lines, across');
  assert.ok(box.y <= plate.frame.at[1] - 58 && box.y + box.height >= plate.frame.at[1] + 58, 'the longest line, along');
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1024 && box.y + box.height <= 1024);
  const half = loadShipModels().shipPlate.stockBox(plate, 512);
  assert.ok(Math.abs(half.x - box.x / 2) <= 1 && Math.abs(half.width - box.width / 2) <= 1, 'measured in the map\'s own pixels');
});

test('the hull a ship has apart in focus mode is lettered for it; the fleet keeps the stock plate, and the plate goes with the hull', () =>
  onSystem(async (scene, AUR, fly) => {
    const plate = AUR.shipModels.model('petrel').plate;
    const root = await fly('a', 0);
    Object.assign(AUR.shipAssets.sceneStates.get(scene).ships.get('a').ship, { name: 'Claude-7', model: 'fable' });
    await fly('b', 0);
    const fleet = hullOf(root).sourceMesh.material;
    const stock = fleet.subMaterials.find((finish) => finish.name.startsWith(plate.finish));
    const before = new Set(scene.textures);

    globalThis.OffscreenCanvas = recordingCanvas();
    AUR.ships.fade(scene, FADED, { shipId: 'a', visibility: 1 });
    const worn = hullOf(root).sourceMesh.material;
    assert.notEqual(worn, fleet, 'a material of its own');
    const finish = worn.subMaterials.find((each) => each.name.startsWith(plate.finish));
    assert.notEqual(finish, stock);
    assert.ok(worn.subMaterials.every((each) => each === finish || fleet.subMaterials.includes(each)), 'every other finish the fleet\'s');
    for (const [slot, ink] of Object.entries(plate.maps)) {
      assert.ok(finish[slot] !== stock[slot] && !before.has(finish[slot]), slot + ' is a map of its own');
      const lettered = finish[slot].getContext().canvas.lettered;
      assert.deepEqual(lettered.map(({ text, ink: used }) => [text, used]), [['CLAUDE-7', ink], ['F A B L E', ink]], slot + ' lettered in its ink');
    }
    for (const slot of ['bumpTexture', 'emissiveTexture']) assert.equal(finish[slot], stock[slot], slot + ' shared');
    assert.ok(stock.albedoTexture.getContext().canvas.lettered === undefined, 'the stock maps are not painted on');

    const plated = [worn, finish, finish.albedoTexture, finish.metallicTexture];
    AUR.ships.fade(scene, 1);
    assert.equal(hullOf(root).sourceMesh.material, fleet, 'back on the fleet\'s template');
    assert.ok(plated.every((made) => !scene.materials.includes(made) && !scene.multiMaterials.includes(made) && !scene.textures.includes(made)),
      'the plate went with its hull');
    assert.ok(sameItems(scene.textures.filter((texture) => before.has(texture)), [...before]), 'nothing of the fleet\'s went with it');
  }));

test('a plate that cannot be lettered leaves the hull with the stock plate, and says so', () =>
  onSystem(async (scene, AUR, fly) => {
    const root = await fly('a', 0);
    const fleet = hullOf(root).sourceMesh.material;
    const logged = [];
    AUR.logOnce = (key, message) => logged.push(message);
    AUR.shipPlate.wear = () => { throw new Error('no canvas'); };
    AUR.ships.fade(scene, FADED, { shipId: 'a', visibility: 1 });
    const own = hullOf(root).sourceMesh;
    assert.notEqual(own, AUR.shipAssets.sceneStates.get(scene).templates.values().next().value.meshes[0], 'still apart');
    assert.equal(own.material, fleet, 'in the stock finishes');
    assert.equal(logged.length, 1);
    assert.match(logged[0], /could not be lettered \(no canvas\); its hull keeps the stock plate/);
  }));
