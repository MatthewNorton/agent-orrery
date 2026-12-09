// @ts-check
'use strict';

// The tray image, drawn in code: the repository has no app icon, and assets/ is frozen. It is the
// orbit glyph scripts/windows-shortcuts.ps1 draws for the shortcuts (New-AgentOrreryIcon), on a
// 64-unit grid: a navy disc, a cyan and a gold orbit, a violet glow and a pale core. The macOS
// menu-bar variant is a template image: the orbits and core in black, which macOS tints.

const SUPERSAMPLE = 4;
const SCALE_FACTORS = [1, 1.5, 2];

/** @typedef {[number, number, number, number]} Rgba straight color, channels 0..255 */
/**
 * @typedef {{ kind: 'disc', r: number, color: Rgba }
 *   | { kind: 'ring', rx: number, ry: number, angle: number, color: Rgba }} Shape
 */

/** @type {Shape[]} */
const COLOR_GLYPH = [
  { kind: 'disc', r: 30, color: [8, 13, 27, 255] },
  { kind: 'ring', rx: 25, ry: 10, angle: -24, color: [95, 221, 255, 235] },
  { kind: 'ring', rx: 22, ry: 8, angle: 24, color: [255, 190, 72, 220] },
  { kind: 'disc', r: 9, color: [126, 91, 239, 155] },
  { kind: 'disc', r: 5, color: [235, 224, 255, 255] },
];

/** @type {Shape[]} */
const TEMPLATE_GLYPH = [
  { kind: 'ring', rx: 25, ry: 10, angle: -24, color: [0, 0, 0, 255] },
  { kind: 'ring', rx: 22, ry: 8, angle: 24, color: [0, 0, 0, 255] },
  { kind: 'disc', r: 7, color: [0, 0, 0, 255] },
];

/**
 * @param {Shape} shape
 * @param {number} x units from the center
 * @param {number} y
 * @param {number} halfStroke
 */
function covers(shape, x, y, halfStroke) {
  if (shape.kind === 'disc') return x * x + y * y <= shape.r * shape.r;
  const a = (-shape.angle * Math.PI) / 180;
  const u = x * Math.cos(a) - y * Math.sin(a);
  const v = x * Math.sin(a) + y * Math.cos(a);
  const outer = (u / (shape.rx + halfStroke)) ** 2 + (v / (shape.ry + halfStroke)) ** 2;
  const inner = (u / (shape.rx - halfStroke)) ** 2 + (v / (shape.ry - halfStroke)) ** 2;
  return outer <= 1 && inner >= 1;
}

/**
 * Raw pixels of the glyph at one size: premultiplied BGRA, what nativeImage takes as a bitmap.
 * @param {number} size pixels per side
 * @param {{ template?: boolean }} [options]
 * @returns {Buffer}
 */
function glyphPixels(size, { template = false } = {}) {
  const shapes = template ? TEMPLATE_GLYPH : COLOR_GLYPH;
  const unitsPerPixel = 64 / size;
  // The orbits stay at least a pixel wide at tray sizes.
  const halfStroke = Math.max(1.7, unitsPerPixel) / 2;
  const out = Buffer.alloc(size * size * 4);
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let s = 0; s < samples; s++) {
        const x = (px + ((s % SUPERSAMPLE) + 0.5) / SUPERSAMPLE) * unitsPerPixel - 32;
        const y = (py + (Math.floor(s / SUPERSAMPLE) + 0.5) / SUPERSAMPLE) * unitsPerPixel - 32;
        // Source-over, premultiplied, back to front.
        let sr = 0, sg = 0, sb = 0, sa = 0;
        for (const shape of shapes) {
          if (!covers(shape, x, y, halfStroke)) continue;
          const a = shape.color[3] / 255;
          sr = shape.color[0] * a + sr * (1 - a);
          sg = shape.color[1] * a + sg * (1 - a);
          sb = shape.color[2] * a + sb * (1 - a);
          sa = a + sa * (1 - a);
        }
        r += sr; g += sg; b += sb; alpha += sa;
      }
      const i = (py * size + px) * 4;
      out[i] = Math.round(b / samples);
      out[i + 1] = Math.round(g / samples);
      out[i + 2] = Math.round(r / samples);
      out[i + 3] = Math.round((alpha / samples) * 255);
    }
  }
  return out;
}

/** Tray icon size in points: 16 in the Windows notification area and the macOS menu bar. */
function trayIconSize(platform) {
  return platform === 'linux' ? 22 : 16;
}

/**
 * @param {Pick<typeof import('electron').nativeImage, 'createEmpty'>} nativeImage
 * @param {NodeJS.Platform} platform
 */
function createTrayImage(nativeImage, platform) {
  const template = platform === 'darwin';
  const base = trayIconSize(platform);
  const image = nativeImage.createEmpty();
  for (const scaleFactor of SCALE_FACTORS) {
    const size = Math.round(base * scaleFactor);
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer: glyphPixels(size, { template }) });
  }
  if (template) image.setTemplateImage(true);
  return image;
}

module.exports = { glyphPixels, trayIconSize, createTrayImage };
