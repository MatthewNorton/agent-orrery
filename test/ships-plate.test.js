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

// The stand-in canvas the models are built on (scripts/lib/ship-fingerprint.js), keeping what is lettered on it.
function recording(Blank) {
  return class extends Blank {
    constructor(width, height) {
      super(width, height);
      this.lettered = [];
      const blank = super.getContext(), state = { font: '10px', fillStyle: '' };
      const own = {
        canvas: this,
        fillText: (text) => this.lettered.push({ text, ink: state.fillStyle }),
        measureText: (text) => ({ width: String(text).length * Number(/(\d+(?:\.\d+)?)px/.exec(state.font)[1]) * 0.6 }),
      };
      this.context = new Proxy(blank, {
        get: (target, key) => (key in own ? own[key] : key in state ? state[key] : target[key]),
        set: (target, key, value) => { state[key] = value; return true; },
      });
    }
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
  const body = (name) => new RegExp(`function ${name}[\\s\\S]*?\\n\\}`).exec(source)[0];
  assert.ok(body('paintSkin').includes(`registry(ctx,'${plate.maps.albedoTexture.ink}');`), 'the paint letters it in its ink');
  assert.ok(body('panelMaps').includes(`registry(ctx,'${plate.maps.metallicTexture.ink}');`), 'the finish letters it in its ink');
  // The paint is a gradient across the map and the finish is brushed in rows: each is painted out the way it keeps one shade.
  assert.ok(body('paintSkin').includes('createLinearGradient(0, 0, 1024, 0)'), 'the paint shades across the map only');
  assert.ok(body('panelMaps').includes('const brushing = 3.5*Math.sin(y*.34)'), 'the finish is brushed in rows');
  assert.deepEqual([plate.maps.albedoTexture.fill, plate.maps.metallicTexture.fill], ['down', 'across']);
  assert.ok(source.includes(`const hull=finish('${plate.finish}',`), 'the finish that carries it');
});

test('a plate reads the ship\'s name over its model, or its provider when no model is known', () => {
  const AUR = loadShipModels();
  assert.deepEqual(AUR.shipPlate.wording({ name: 'Codex-7', provider: 'codex', model: 'gpt-6.2-astra' }), ['CODEX-7', 'GPT-6.2-ASTRA']);
  assert.deepEqual(AUR.shipPlate.wording({ name: 'Claude-3', provider: 'claude' }), ['CLAUDE-3', 'CLAUDE']);
});

test('the stock box holds the stock lettering on a turned, mirrored plate, inside the map', () => {
  const AUR = loadShipModels();
  const plate = AUR.shipModels.model('petrel').plate;
  const box = AUR.shipPlate.stockBox(plate, 1024);
  // Turned a quarter, the lines run down the map and stand across it, the model's line on the left of the name's.
  assert.ok(box.x < plate.frame.at[0] - plate.lines[1].y && box.x + box.width > plate.frame.at[0] + 17, 'both lines, across');
  assert.ok(box.y <= plate.frame.at[1] - 58 && box.y + box.height >= plate.frame.at[1] + 58, 'the longest line, along');
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1024 && box.y + box.height <= 1024);
  const half = AUR.shipPlate.stockBox(plate, 512);
  assert.ok(Math.abs(half.x - box.x / 2) <= 1 && Math.abs(half.width - box.width / 2) <= 1, 'measured in the map\'s own pixels');
});

test('the hull a ship has apart in focus mode is lettered for it; the fleet keeps the stock plate, and the plate goes with the hull', () =>
  onSystem(async (scene, AUR, fly) => {
    const plate = AUR.shipModels.model('petrel').plate;
    const root = await fly('a', 0);
    await fly('b', 0);
    // A model learned after the ship spawned: the same look, so the hull stays as it is.
    assert.equal(await AUR.ships.refresh(scene, ship('a', 0, { name: 'Claude-7', model: 'fable' })), null);
    const fleet = hullOf(root).sourceMesh.material;
    const stock = fleet.subMaterials.find((finish) => finish.name.startsWith(plate.finish));
    const before = new Set(scene.textures);

    const platedFinish = () => hullOf(root).sourceMesh.material.subMaterials.find((each) => each.name.startsWith(plate.finish));
    const gone = (made) => !scene.materials.includes(made) && !scene.multiMaterials.includes(made) && !scene.textures.includes(made);
    globalThis.OffscreenCanvas = recording(globalThis.OffscreenCanvas); // withCanvas puts its own back
    AUR.ships.fade(scene, FADED, { shipId: 'a', visibility: 1 });
    const worn = hullOf(root).sourceMesh.material;
    assert.notEqual(worn, fleet, 'a material of its own');
    const finish = platedFinish();
    assert.notEqual(finish, stock);
    assert.ok(worn.subMaterials.every((each) => each === finish || fleet.subMaterials.includes(each)), 'every other finish the fleet\'s');
    for (const [slot, { ink }] of Object.entries(plate.maps)) {
      assert.ok(finish[slot] !== stock[slot] && !before.has(finish[slot]), slot + ' is a map of its own');
      const lettered = finish[slot].getContext().canvas.lettered;
      assert.deepEqual(lettered.map(({ text, ink: used }) => [text, used]), [['CLAUDE-7', ink], ['F A B L E', ink]], slot + ' lettered in its ink');
    }
    for (const slot of ['bumpTexture', 'emissiveTexture']) assert.equal(finish[slot], stock[slot], slot + ' shared');
    assert.equal(stock.albedoTexture.getContext().canvas.lettered, undefined, 'the stock maps are not painted on');

    // Its model changes while it is apart: the plate is lettered again, and the old one goes.
    const first = [worn, finish, finish.albedoTexture, finish.metallicTexture];
    await AUR.ships.refresh(scene, ship('a', 0, { name: 'Claude-7', model: 'opus' }));
    const again = platedFinish();
    assert.deepEqual(again.albedoTexture.getContext().canvas.lettered.map(({ text }) => text), ['CLAUDE-7', 'O P U S']);
    assert.ok(first.every(gone), 'the old plate went');
    await AUR.ships.refresh(scene, ship('a', 0, { name: 'Claude-7', model: 'opus' }));
    assert.equal(platedFinish(), again, 'the same words letter nothing again');

    const plated = [hullOf(root).sourceMesh.material, again, again.albedoTexture, again.metallicTexture];
    AUR.ships.fade(scene, 1);
    assert.equal(hullOf(root).sourceMesh.material, fleet, 'back on the fleet\'s template');
    assert.ok(plated.every(gone), 'the plate went with its hull');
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

// A box of one-channel pixels (kept in the red of RGBA), as getImageData gives them, and what unletter() puts back.
function pixels(rows) {
  const width = rows[0].length;
  const data = new Uint8ClampedArray(rows.length * width * 4);
  rows.flat().forEach((value, i) => { data[4 * i] = value; data[4 * i + 3] = 255; });
  let put = null;
  const ctx = { getImageData: () => ({ data }), putImageData: (image) => { put = image; } };
  const red = () => rows.map((row, y) => row.map((_, x) => put.data[4 * (y * width + x)]));
  return { ctx, red };
}

test('the stock lettering is painted out the way the map keeps one shade, and a line it fills end to end is left alone', () => {
  const { unletter } = loadShipModels().shipPlate;
  const box = { x: 0, y: 0, width: 3, height: 4 };
  const mask = Uint8Array.from([
    0, 1, 1,
    1, 1, 1,
    1, 0, 1,
    0, 1, 1,
  ]);
  const map = [
    [10, 99, 99],
    [99, 99, 99],
    [99, 40, 99],
    [70, 99, 99],
  ];
  const down = pixels(map);
  unletter(down.ctx, box, mask, 'down');
  assert.deepEqual(down.red(), [
    [10, 40, 99], // the middle column's runs take its one clear pixel; the last column is lettering end to end
    [30, 40, 99],
    [50, 40, 99], // the first column blends 10 into 70 over its run
    [70, 40, 99],
  ]);
  const across = pixels(map);
  unletter(across.ctx, box, mask, 'across');
  assert.deepEqual(across.red(), [
    [10, 10, 10], // a run that reaches a row's end takes the clear pixel before it
    [99, 99, 99], // a row lettered end to end is left alone
    [40, 40, 40],
    [70, 70, 70],
  ]);
});
