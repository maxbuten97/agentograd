/**
 * Finishing passes of a 16-bit machine. All art of the town is drawn flat: plain fills and pure
 * black outlines. A machine that can afford more colours softens the outlines into dark shades of
 * what they surround and gives surfaces a hint of volume; an 8-bit one leaves the art as it is.
 *
 * The passes work in place on RGBA pixel data whose pixels are either opaque or clear.
 */

import { LEVELS, LEVEL_OF } from './palette.js';

const CLEAR = 0;
const LINE = 1;
const FILL = 2;

/**
 * What every pixel is: nothing, a pure black outline, or a surface.
 * @param {Uint8ClampedArray} data RGBA pixels
 * @param {number} count how many pixels there are
 */
function classify(data, count) {
  const kind = new Uint8Array(count);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    if (data[p + 3] < 128) kind[i] = CLEAR;
    else kind[i] = (data[p] | data[p + 1] | data[p + 2]) === 0 ? LINE : FILL;
  }
  return kind;
}

/**
 * Moves a pixel `steps` levels along the colour grid, every channel alike.
 * @param {Uint8ClampedArray} data
 * @param {number} p where the pixel begins in the data
 * @param {number} steps
 */
function lift(data, p, steps) {
  for (let c = 0; c < 3; c++) data[p + c] = LEVELS[Math.min(7, Math.max(0, LEVEL_OF[data[p + c]] + steps))];
}

/**
 * Light from above: under an outline the first row of a surface is a level lighter, above an
 * outline its last row is a level darker. Surfaces thinner than three rows are left alone.
 * @param {Uint8ClampedArray} data
 * @param {Uint8Array} kind what every pixel is (see classify)
 * @param {number} w
 * @param {number} h
 */
function bevel(data, kind, w, h) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (kind[i] !== FILL) continue;
      const above = y > 0 ? kind[i - w] : CLEAR;
      const below = y < h - 1 ? kind[i + w] : CLEAR;
      if (above === LINE && below === FILL && y < h - 2 && kind[i + 2 * w] === FILL) lift(data, i * 4, 1);
      else if (below === LINE && above === FILL && y > 1 && kind[i - 2 * w] === FILL) lift(data, i * 4, -1);
    }
  }
}

/** The eight neighbours: [dx, dy, weight]; the four that share an edge count double. */
const AROUND = [[0, -1, 2], [-1, 0, 2], [1, 0, 2], [0, 1, 2], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]];

/**
 * Black outlines become dark shades of the surfaces they touch. An outline on the silhouette
 * (next to nothing) stays darker than a line inside the shape.
 * @param {Uint8ClampedArray} data
 * @param {Uint8Array} kind what every pixel is (see classify)
 * @param {number} w
 * @param {number} h
 * @param {{outer: number, inner: number}} depth how much of the surface colour is left in the line (0..1)
 */
function softenLines(data, kind, w, h, depth) {
  const changes = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (kind[i] !== LINE) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      let open = false;
      for (const [dx, dy, share] of AROUND) {
        const nx = x + dx;
        const ny = y + dy;
        const inside = nx >= 0 && ny >= 0 && nx < w && ny < h;
        const neighbour = inside ? kind[ny * w + nx] : CLEAR;
        if (neighbour === FILL) {
          const p = (ny * w + nx) * 4;
          r += data[p] * share;
          g += data[p + 1] * share;
          b += data[p + 2] * share;
          weight += share;
        } else if (neighbour === CLEAR && share === 2) {
          open = true;
        }
      }
      if (!weight) continue; // inside a black mass: it stays black
      const keep = (open ? depth.outer : depth.inner) / weight;
      // shadows lean towards blue: the blue channel keeps a little more than the others
      changes.push(i * 4, LEVELS[LEVEL_OF[Math.round(r * keep)]], LEVELS[LEVEL_OF[Math.round(g * keep)]], LEVELS[LEVEL_OF[Math.min(255, Math.round(b * keep * 1.25))]]);
    }
  }
  // written together, so that a line is never shaded from a neighbour that has just been changed
  for (let k = 0; k < changes.length; k += 4) {
    const p = changes[k];
    data[p] = changes[k + 1];
    data[p + 1] = changes[k + 2];
    data[p + 2] = changes[k + 3];
  }
}

/**
 * Finishes flat art the way the machine does, in place.
 * @param {Uint8ClampedArray} data RGBA pixels, row after row
 * @param {number} width of the picture, in pixels
 * @param {number} height
 * @param {{softLines: {outer: number, inner: number}|null, bevel: boolean}} surfaces see machines.js
 */
export function finishPixels(data, width, height, surfaces) {
  const kind = classify(data, width * height);
  if (surfaces.bevel) bevel(data, kind, width, height);
  if (surfaces.softLines) softenLines(data, kind, width, height, surfaces.softLines);
}

/**
 * Finishes a canvas of flat art the way the machine does.
 * @param {HTMLCanvasElement} canvas
 * @param {{softLines: {outer: number, inner: number}|null, bevel: boolean}} surfaces see machines.js
 */
export function finishSurfaces(canvas, surfaces) {
  if (!surfaces.softLines && !surfaces.bevel) return;
  const ctx = canvas.getContext('2d');
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  finishPixels(image.data, canvas.width, canvas.height, surfaces);
  ctx.putImageData(image, 0, 0);
}
