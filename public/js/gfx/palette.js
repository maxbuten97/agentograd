/**
 * Colours. Everything is authored on the 512-colour grid of a 16-bit console (3 bits per channel);
 * the last step of every frame puts the picture onto the colours of the machine it is shown on
 * (see machines.js): the same grid with ordered dithering, or the fixed palette of an 8-bit one.
 */

/** Output levels of a 3-bit colour channel. */
export const LEVELS = [0, 36, 73, 109, 146, 182, 219, 255];

/** 8-bit channel value -> its level on the grid (0..7). */
export const LEVEL_OF = Uint8Array.from({ length: 256 }, (_, value) => Math.round((value / 255) * 7));

/** @param {number} v a channel, 0..255 */
const hex2 = v => v.toString(16).padStart(2, '0');

/** '247' -> '#4992ff' (one digit 0..7 per channel). @param {string} code */
export function c3(code) {
  return '#' + hex2(LEVELS[+code[0]]) + hex2(LEVELS[+code[1]]) + hex2(LEVELS[+code[2]]);
}

/** '#4992ff' -> [73, 146, 255] @param {string} hex @returns {[number, number, number]} */
export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** @param {number} r @param {number} g @param {number} b */
function rgbToHex(r, g, b) {
  return '#' + hex2(Math.round(r)) + hex2(Math.round(g)) + hex2(Math.round(b));
}

/**
 * A colour moved along the grid: every channel `steps` levels lighter, or darker when negative.
 * @param {string} hex
 * @param {number} steps
 */
export function shade(hex, steps) {
  return '#' + hexToRgb(hex).map(value => hex2(LEVELS[Math.min(7, Math.max(0, LEVEL_OF[value] + steps))])).join('');
}

/**
 * A colour between two: `t` of the way from the first to the second, 0..1.
 * @param {string} hexA
 * @param {string} hexB
 * @param {number} t
 */
export function mix(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

/** Named palette: one character per colour, used by all pixel art. */
const CODES = {
  // neutrals (cool)
  '0': '000', '1': '112', '2': '223', '3': '334', '4': '445', '5': '556', '6': '667', '7': '777',
  // wood / earth
  a: '210', b: '321', c: '432', d: '542', e: '653', f: '764',
  // reds, oranges, yellows
  q: '300', r: '511', R: '722', o: '630', y: '750', Y: '774',
  // greens
  g: '021', G: '142', h: '362', H: '574',
  // teals
  t: '033', T: '055', k: '277', K: '577',
  // blues
  n: '013', N: '125', u: '247', U: '467', w: '677',
  // purples and pinks
  p: '203', P: '415', v: '637', V: '757', m: '513', M: '735', i: '756',
};

export const PAL = Object.fromEntries(Object.entries(CODES).map(([key, code]) => [key, c3(code)]));

/** The 2C02 (8-bit console) master palette, without its duplicate blacks. */
const NES = [
  '7c7c7c', '0000fc', '0000bc', '4428bc', '940084', 'a80020', 'a81000', '881400', '503000', '007800', '006800', '005800', '004058', '000000',
  'bcbcbc', '0078f8', '0058f8', '6844fc', 'd800cc', 'e40058', 'f83800', 'e45c10', 'ac7c00', '00b800', '00a800', '00a844', '008888',
  'f8f8f8', '3cbcfc', '6888fc', '9878f8', 'f878f8', 'f85898', 'f87858', 'fca044', 'f8b800', 'b8f818', '58d854', '58f898', '00e8d8', '787878',
  'fcfcfc', 'a4e4fc', 'b8b8f8', 'd8b8f8', 'f8b8f8', 'f8a4c0', 'f0d0b0', 'fce0a8', 'f8d878', 'd8f878', 'b8f8b8', 'b8f8d8', '00fcfc', 'f8d8f8',
].map(code => hexToRgb('#' + code));

function buildNesLut() {
  const lut = new Uint8Array(32768 * 3);
  for (let i = 0; i < 32768; i++) {
    const r = ((i >> 10) & 31) * 8 + 4;
    const g = ((i >> 5) & 31) * 8 + 4;
    const b = (i & 31) * 8 + 4;
    let best = 0;
    let bestDistance = Infinity;
    for (let k = 0; k < NES.length; k++) {
      const dr = r - NES[k][0];
      const dg = g - NES[k][1];
      const db = b - NES[k][2];
      // "redmean" weighting: a cheap perceptual distance, so dark blues do not turn purple
      const mean = (r + NES[k][0]) / 2;
      const distance = (2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = k;
      }
    }
    lut.set(NES[best], i * 3);
  }
  return lut;
}

/**
 * A quantiser puts RGBA pixel data onto a machine's colours, in place.
 * @typedef {(data: Uint8ClampedArray, width: number, phaseX?: number, phaseY?: number) => void} Quantizer
 * `width` is the length of a row; the phases say where the dither pattern is anchored (see below).
 */

/**
 * The 512-colour grid with 2x2 ordered dithering: a colour between two grid levels is shown as a
 * pattern of the two (one pixel in four, a checker, three in four), which is how a 16-bit console
 * shows light, haze and shadow. Colours that are on the grid already pass unchanged.
 *
 * The pattern has to stand still on whatever it shades, or it shimmers when that thing moves across
 * the screen: `phaseX, phaseY` are the coordinates of the data's first pixel in the space the pattern
 * is anchored to (0, 0 for the screen itself; the camera position for the world).
 * @returns {Quantizer}
 */
function gridQuantizer() {
  const step = 255 / 7;
  // one table per cell of the pattern: 8-bit value -> the grid level it shows there
  const tables = [0, 2, 3, 1].map(rank => {
    const nudge = ((rank + 0.5) / 4 - 0.5) * step;
    return Uint8Array.from({ length: 256 }, (_, value) => LEVELS[Math.min(7, Math.max(0, Math.round((value + nudge) / step)))]);
  });
  return (data, width, phaseX = 0, phaseY = 0) => {
    const rows = data.length / 4 / width;
    let i = 0;
    for (let y = 0; y < rows; y++) {
      const row = ((y + phaseY) & 1) << 1;
      for (let x = 0; x < width; x++, i += 4) {
        const table = tables[row | ((x + phaseX) & 1)];
        data[i] = table[data[i]];
        data[i + 1] = table[data[i + 1]];
        data[i + 2] = table[data[i + 2]];
      }
    }
  };
}

/** The nearest of the 55 colours of the 8-bit console: flat, no patterns. @returns {Quantizer} */
function nesQuantizer() {
  const lut = buildNesLut();
  return data => {
    for (let i = 0; i < data.length; i += 4) {
      const k = (((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)) * 3;
      data[i] = lut[k];
      data[i + 1] = lut[k + 1];
      data[i + 2] = lut[k + 2];
    }
  };
}

const QUANTIZERS = { grid512: gridQuantizer, nes: nesQuantizer };
const built = new Map();

/** @param {'grid512'|'nes'} colors the colour system of a machine @returns {Quantizer} */
export function quantizerFor(colors) {
  if (!built.has(colors)) built.set(colors, QUANTIZERS[colors]());
  return built.get(colors);
}
