'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { glyphPixels, trayIconSize, createTrayImage } = require('../src/main/tray/icon');

function pixel(buffer, size, x, y) {
  const i = (y * size + x) * 4;
  return { b: buffer[i], g: buffer[i + 1], r: buffer[i + 2], a: buffer[i + 3] };
}

test('the glyph is a square BGRA bitmap with transparent corners and an opaque center', () => {
  for (const size of [16, 24, 32]) {
    const pixels = glyphPixels(size);
    assert.equal(pixels.length, size * size * 4);
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
      assert.equal(pixel(pixels, size, x, y).a, 0, `corner ${x},${y} at ${size}`);
    }
    const center = pixel(pixels, size, size / 2, size / 2);
    assert.equal(center.a, 255);
    assert.ok(center.r > 200 && center.b > 200, 'the pale core');
  }
});

test('premultiplied: no channel is above its alpha', () => {
  const pixels = glyphPixels(24);
  for (let i = 0; i < pixels.length; i += 4) {
    assert.ok(Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) <= pixels[i + 3], `pixel ${i / 4}`);
  }
});

test('the template variant is black, shaped by alpha alone, with a see-through ground', () => {
  const size = 32;
  const pixels = glyphPixels(size, { template: true });
  let opaque = 0;
  let clear = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    assert.equal(pixels[i] + pixels[i + 1] + pixels[i + 2], 0, `pixel ${i / 4} is black`);
    if (pixels[i + 3] === 255) opaque++;
    if (pixels[i + 3] === 0) clear++;
  }
  assert.ok(opaque > 20, 'the orbits and core show');
  assert.ok(clear > size * size / 2, 'no backing disc: most of the square is clear');
});

test('the tray image carries 1x, 1.5x and 2x, and is a template only on macOS', () => {
  const made = [];
  const nativeImage = {
    createEmpty() {
      const image = { reps: [], template: false };
      image.addRepresentation = (rep) => image.reps.push(rep);
      image.setTemplateImage = (on) => { image.template = on; };
      made.push(image);
      return image;
    },
  };
  const win = createTrayImage(nativeImage, 'win32');
  assert.deepEqual(win.reps.map((rep) => [rep.scaleFactor, rep.width, rep.height]), [[1, 16, 16], [1.5, 24, 24], [2, 32, 32]]);
  assert.ok(win.reps.every((rep) => rep.buffer.length === rep.width * rep.height * 4));
  assert.equal(win.template, false);
  assert.equal(createTrayImage(nativeImage, 'darwin').template, true);
  assert.equal(createTrayImage(nativeImage, 'linux').reps[0].width, 22);
  assert.equal(trayIconSize('win32'), 16);
});
