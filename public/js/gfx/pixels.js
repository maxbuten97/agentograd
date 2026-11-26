/** Low-level pixel helpers: canvases, text-art sprites, rectangles. */

import { PAL } from './palette.js';

/**
 * A sprite: a small canvas with a picture on it, and its size in pixels.
 * @typedef {{canvas: HTMLCanvasElement, w: number, h: number}} Sprite
 */

/** @param {number} w @param {number} h */
export function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  return canvas;
}

/**
 * The context a canvas is painted through, set for pixels: nothing is smoothed.
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2DSettings} [options]
 */
export function ctxOf(canvas, options) {
  const ctx = canvas.getContext('2d', options);
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/**
 * Builds a sprite from text art: one string per row, one character per pixel.
 * '.' and ' ' are transparent; other characters are looked up in `legend`, then in the palette.
 * @param {string} name what the sprite is, for the message of a mistake in its art
 * @param {string[]} rows
 * @param {Record<string, string>} [legend] the colours of this sprite's own characters
 * @returns {Sprite}
 */
export function art(name, rows, legend = {}) {
  const h = rows.length;
  const w = rows[0].length;
  const canvas = makeCanvas(w, h);
  const ctx = ctxOf(canvas);
  rows.forEach((row, y) => {
    if (row.length !== w) throw new Error(`sprite "${name}": row ${y} is ${row.length} wide, expected ${w}`);
    for (let x = 0; x < w; x++) {
      const key = row[x];
      if (key === '.' || key === ' ') continue;
      const color = legend[key] || PAL[key];
      if (!color) throw new Error(`sprite "${name}": unknown colour key "${key}" at ${x},${y}`);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  });
  return { canvas, w, h };
}

/** @type {WeakMap<Sprite, Sprite>} */
const mirrors = new WeakMap();

/**
 * The horizontally mirrored twin of a sprite (cached).
 * @param {Sprite} sprite
 */
function mirrored(sprite) {
  let twin = mirrors.get(sprite);
  if (!twin) {
    const canvas = makeCanvas(sprite.w, sprite.h);
    const ctx = ctxOf(canvas);
    ctx.translate(sprite.w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(sprite.canvas, 0, 0);
    twin = { canvas, w: sprite.w, h: sprite.h };
    mirrors.set(sprite, twin);
  }
  return twin;
}

/**
 * Draws a sprite with its top-left corner at (x, y).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Sprite} sprite
 * @param {number} x
 * @param {number} y
 * @param {boolean} [flip] mirrored: the art faces right, this draws it facing left
 */
export function blit(ctx, sprite, x, y, flip = false) {
  ctx.drawImage((flip ? mirrored(sprite) : sprite).canvas, Math.round(x), Math.round(y));
}

/**
 * Filled rectangle; `color` is a palette key (one character) or any CSS colour.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {string} color
 */
export function rect(ctx, x, y, w, h, color) {
  ctx.fillStyle = color.length === 1 ? PAL[color] : color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

/**
 * A soft round light: `strength` of the colour at its centre, nothing at `radius`.
 * Smooth, so only for machines that can show it (see machines.js `dithers`).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} radius
 * @param {string} rgb the colour as "r, g, b"
 * @param {number} strength 0..1
 */
export function softLight(ctx, x, y, radius, rgb, strength) {
  const light = ctx.createRadialGradient(x, y, 1, x, y, radius);
  light.addColorStop(0, `rgba(${rgb}, ${strength})`);
  light.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/**
 * A box with a 1px outline: the basic building block of furniture.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {string} fill a palette key or any CSS colour, as for `rect`
 * @param {string} [outline]
 */
export function box(ctx, x, y, w, h, fill, outline = '0') {
  rect(ctx, x, y, w, h, outline);
  rect(ctx, x + 1, y + 1, w - 2, h - 2, fill);
}

/**
 * Deterministic pseudo-random generator (mulberry32), so the town looks the same on every load.
 * @param {number} seed
 * @returns {() => number} every call gives the next number of the row, 0..1 (1 excluded)
 */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic noise in 0..1 of three whole numbers: for blinking lights, scrolling code, and
 * rain drops that need no memory of where they were a frame ago.
 * @param {number} a
 * @param {number} b
 * @param {number} c
 */
export function noise(a, b, c) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Stable 32-bit hash of a string (FNV-1a). @param {string} text */
export function hashString(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
