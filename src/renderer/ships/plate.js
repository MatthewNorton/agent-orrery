// @ts-check
// A ship's own name on its hull. A model paints a stock plate into the maps of one of its finishes
// (`plate` on its registration says where, and how it letters it); the hull a ship has apart in
// focus mode, the chase camera's, wears a copy of that finish whose maps carry the ship's name and
// model in the plate's place, lettered as the stock plate is. Only that hull pays for the two maps;
// the fleet's instances keep the model's own.
'use strict';

/**
 * @typedef {object} PlateLine one line of a plate, in the plate's frame
 * @property {string} stock what the model letters there
 * @property {string} font the canvas font it letters it in
 * @property {number} y where the line's middle sits
 * @property {number} width the longest a line may run there; a longer one is lettered smaller
 * @typedef {object} ShipPlate where a model's maps carry its plate, in the 1024 units they are painted in
 * @property {string} finish the finish whose maps carry it
 * @property {Record<string, { ink: string, fill: 'down' | 'across' }>} maps by material slot: the ink
 *   the plate is lettered in on that map, and the way its paint keeps one shade (down the map's
 *   columns or across its rows), along which the stock lettering is painted out
 * @property {{ at: number[], turn: number, mirror: boolean }} frame the plate's middle on the maps,
 *   the turn its text takes there, and whether the text is mirrored (to read true on the hull)
 * @property {PlateLine[]} lines the name's line, then the model's
 */

(function () {
  const AUR = window.AUR;
  const { sampling } = AUR.shipRecipe;
  const UNITS = 1024; // what a plate's frame is measured in

  /** What a ship's plate reads: its name, and its model (its provider's name when none is known). */
  function wording(ship) {
    const model = AUR.modelLabel(ship) || AUR.providerMeta(ship && ship.provider).label;
    return [String(ship && ship.name || ''), String(model || '')].map((text) => text.toUpperCase());
  }

  /** Runs `draw(ctx)` in the plate's frame on a map `size` pixels square. */
  function inFrame(ctx, size, frame, draw) {
    ctx.save();
    ctx.scale(size / UNITS, size / UNITS);
    ctx.translate(frame.at[0], frame.at[1]);
    ctx.rotate(frame.turn);
    if (frame.mirror) ctx.scale(1, -1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    draw(ctx);
    ctx.restore();
  }

  /** Sets the line's font, as much smaller as `text` needs to run no longer than the line may. */
  function fit(ctx, line, text) {
    ctx.font = line.font;
    const width = ctx.measureText(text).width;
    if (!(width > line.width)) return;
    ctx.font = line.font.replace(/(\d+(?:\.\d+)?)px/, (_, px) => (Number(px) * line.width / width).toFixed(2) + 'px');
  }

  /** A model line spaced out, as the stock one is, while it still fits. */
  function spaced(ctx, line, text) {
    if (!/\s/.test(line.stock) || /\s/.test(text)) return text;
    const wide = text.split('').join(' ');
    ctx.font = line.font;
    return ctx.measureText(wide).width <= line.width ? wide : text;
  }

  /**
   * The box, in map pixels, that holds every stock line: the lines run at most their width along
   * the plate and a font's height across it, wherever the frame turns them.
   */
  function stockBox(plate, size) {
    const k = size / UNITS;
    const { at, turn, mirror } = plate.frame;
    const along = Math.max(...plate.lines.map((line) => line.width)) / 2 + 4;
    const tall = Math.max(...plate.lines.map((line) => Number((/(\d+(?:\.\d+)?)px/.exec(line.font) || [0, 40])[1])));
    const ys = plate.lines.map((line) => line.y * (mirror ? -1 : 1));
    const corners = [-along, along].flatMap((x) => [Math.min(...ys) - tall, Math.max(...ys) + tall].map((y) => [
      at[0] + x * Math.cos(turn) - y * Math.sin(turn), at[1] + x * Math.sin(turn) + y * Math.cos(turn)]));
    const xs = corners.map(([x]) => x * k), rows = corners.map(([, y]) => y * k);
    const x = Math.max(0, Math.floor(Math.min(...xs))), y = Math.max(0, Math.floor(Math.min(...rows)));
    return { x, y, width: Math.min(size, Math.ceil(Math.max(...xs))) - x, height: Math.min(size, Math.ceil(Math.max(...rows))) - y };
  }

  /** Which pixels of `box` the stock lettering touches, a pixel around included. */
  function stockMask(engine, plate, size, box) {
    const canvas = engine.createCanvas(box.width, box.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.translate(-box.x, -box.y);
    inFrame(ctx, size, plate.frame, () => {
      ctx.fillStyle = ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.5 * UNITS / size;
      for (const line of plate.lines) {
        ctx.font = line.font;
        ctx.fillText(line.stock, 0, line.y);
        ctx.strokeText(line.stock, 0, line.y);
      }
    });
    const alpha = ctx.getImageData(0, 0, box.width, box.height).data;
    return Uint8Array.from({ length: box.width * box.height }, (_, i) => (alpha[4 * i + 3] > 0 ? 1 : 0));
  }

  /**
   * Paints over the stock lettering with the paint around it: along each column of the box
   * (`fill` 'down') or each row ('across'), a run the lettering touches takes the blend of the
   * pixels just before and after it, so the shade the map keeps that way, and a seam running
   * that way, carry through. A line the lettering fills end to end is left as it is.
   * @param {{ getImageData: Function, putImageData: Function }} ctx
   * @param {{ x: number, y: number, width: number, height: number }} box @param {Uint8Array} mask
   * @param {'down' | 'across'} fill
   */
  function unletter(ctx, box, mask, fill) {
    const image = ctx.getImageData(box.x, box.y, box.width, box.height);
    const { data } = image;
    const { width, height } = box;
    const across = fill === 'across';
    const [lines, length] = across ? [height, width] : [width, height];
    const at = across ? (line, i) => line * width + i : (line, i) => i * width + line;
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < length; i++) {
        if (!mask[at(line, i)]) continue;
        let end = i;
        while (end < length && mask[at(line, end)]) end++;
        const from = i > 0 ? i - 1 : end, to = end < length ? end : i - 1;
        if (from < length && to >= 0) {
          for (let k = i; k < end; k++) {
            const t = to === from ? 0 : (k - from) / (to - from);
            for (let c = 0; c < 4; c++) {
              data[4 * at(line, k) + c] = data[4 * at(line, from) + c] * (1 - t) + data[4 * at(line, to) + c] * t;
            }
          }
        }
        i = end;
      }
    }
    ctx.putImageData(image, box.x, box.y);
  }

  /** A copy of `map` with the ship's lines in place of the stock ones, sampled as the map is. */
  function lettered(map, plate, { ink, fill }, words, { mask, box }) {
    const { width: size } = map.getSize();
    const mipmaps = !map.noMipmap;
    return AUR.dressed(new BABYLON.DynamicTexture(map.name + ' plated', { width: size, height: size }, map.getScene(), mipmaps, map.samplingMode), (copy) => {
      Object.assign(copy, sampling(map));
      const ctx = copy.getContext();
      ctx.drawImage(map.getContext().canvas, 0, 0);
      unletter(ctx, box, mask, fill);
      inFrame(ctx, size, plate.frame, () => {
        ctx.fillStyle = ink;
        plate.lines.forEach((line, i) => {
          const text = i ? spaced(ctx, line, words[i]) : words[i];
          fit(ctx, line, text);
          ctx.fillText(text, 0, line.y);
        });
      });
      copy.update();
    });
  }

  /**
   * Plates the hull `meshes` of an own template for `ship`: each wearing the model's plated finish
   * gets a copy of its material with that finish lettered for the ship. Returns what was made, for
   * the template to dispose with itself (the copied finish's other maps are the scene's).
   * @param {BABYLON.AbstractMesh[]} meshes @param {{ plate?: ShipPlate }} model @param {any} ship
   * @returns {{ dispose(): void }[]}
   */
  function wear(meshes, model, ship) {
    const plate = model.plate;
    if (!plate) return [];
    const made = [];
    /** @type {Array<[BABYLON.AbstractMesh, BABYLON.Material]>} */
    const worn = [];
    const words = wording(ship);
    const stocks = new Map(); // map size -> where the stock lettering is on a map that size
    try {
      for (const mesh of meshes) {
        const material = mesh.material;
        const finishes = material instanceof BABYLON.MultiMaterial ? material.subMaterials : [material];
        const at = finishes.findIndex((finish) => finish && finish.name.startsWith(plate.finish));
        if (at < 0) continue;
        const finish = /** @type {BABYLON.PBRMaterial} */ (finishes[at]);
        const copy = AUR.shipModels.copyMaterial(finish, finish.name + ' plated');
        made.push(copy);
        for (const [slot, look] of Object.entries(plate.maps)) {
          const map = /** @type {BABYLON.DynamicTexture} */ (finish[slot]);
          const size = map.getSize().width;
          const stock = AUR.memo(stocks, size, () => {
            const box = stockBox(plate, size);
            return { box, mask: stockMask(map.getScene().getEngine(), plate, size, box) };
          });
          copy[slot] = lettered(map, plate, look, words, stock);
          made.push(copy[slot]);
        }
        if (material instanceof BABYLON.MultiMaterial) {
          const plated = new BABYLON.MultiMaterial(material.name + ' plated', material.getScene());
          made.push(plated);
          plated.subMaterials = finishes.map((each, i) => (i === at ? copy : each));
          worn.push([mesh, plated]);
        } else {
          worn.push([mesh, copy]);
        }
      }
    } catch (error) {
      for (const each of made) AUR.disposeLogged(each, 'A part-made plate');
      throw error;
    }
    // Worn only once all of it is made: a failed plate leaves the hull as it was.
    for (const [mesh, plated] of worn) mesh.material = plated;
    return made;
  }

  AUR.shipPlate = { wording, stockBox, unletter, wear };
})();
