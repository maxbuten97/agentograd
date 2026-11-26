/**
 * The machine being switched on: what its screen shows for a moment before the town.
 * Each machine does it in its own manner, as with everything else (gfx/machines.js):
 *
 *   sega   the screen warms up to a deep blue; the name of the town comes in from the left behind a
 *          bar of light, in two tones; a gleam runs over it; what the town is stands under it.
 *   dendy  a black screen; the name is typed a letter at a time behind a block that blinks; a word
 *          under it; then "СТАРТ" blinks, as if somebody were about to press it.
 *
 * These are pictures of this project's own: no machine that ever existed greeted anybody like this.
 * What is painted here goes onto the machine's colours like every other picture (render.js).
 */

import { c3 } from '../gfx/palette.js';
import { rect } from '../gfx/pixels.js';
import { drawText, textWidth, GLYPH_H } from '../gfx/font.js';

const NAME = 'АГЕНТОГРАД';
const WHAT = 'ГОРОДОК АГЕНТОВ';

/**
 * How a machine is switched on: how long that takes, and what its screen shows `t` seconds into it.
 * @typedef {{seconds: number, paint: (ctx: CanvasRenderingContext2D, width: number, height: number, t: number) => void}} Boot
 */

/** @param {number} value */
const clamp = value => Math.min(1, Math.max(0, value));

/**
 * How many times larger than the font the name is written: as large as the screen has room for, four times at most.
 * @param {number} width of the screen, in game pixels
 */
const nameScale = width => Math.max(1, Math.min(4, Math.floor((width - 16) / textWidth(NAME))));

/**
 * Where the name stands, a little above the middle: its left edge, its top, its width and how large it is written.
 * @param {number} width of the screen, in game pixels
 * @param {number} height
 */
function nameBox(width, height) {
  const scale = nameScale(width);
  const w = textWidth(NAME) * scale;
  return { scale, w, x: Math.round((width - w) / 2), y: Math.round(height * 0.42 - (GLYPH_H * scale) / 2) };
}

/** @type {Boot} */
const sega = {
  seconds: 2.6,
  /** @param {number} t seconds since the machine was switched on */
  paint(ctx, width, height, t) {
    rect(ctx, 0, 0, width, height, '#000000');
    // the screen warms up: the blue of the machine's own panel, lighter at the top
    const glow = ctx.createLinearGradient(0, 0, 0, height);
    glow.addColorStop(0, '#1b3796');
    glow.addColorStop(0.45, '#0c1a5c');
    glow.addColorStop(1, '#03082a');
    ctx.globalAlpha = clamp(t / 0.5);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;

    const { scale, w, x, y } = nameBox(width, height);
    // the name comes in from the left, behind a bar of light
    const shown = clamp((t - 0.4) / 0.9);
    if (shown > 0) {
      const edge = Math.round((w + 2 * scale) * shown);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x - scale, y - scale, edge, (GLYPH_H + 2) * scale);
      ctx.clip();
      // two tones, as the titles of this machine are: deep below, bright above, a dark line around
      drawText(ctx, NAME, x, y, c3('740'), { scale, outline: c3('001') });
      ctx.beginPath();
      ctx.rect(x - scale, y, w + 2 * scale, 3 * scale);
      ctx.clip();
      drawText(ctx, NAME, x, y, c3('774'), { scale });
      ctx.restore();
      if (shown < 1) rect(ctx, x - scale + edge, y - 2 * scale, scale, (GLYPH_H + 4) * scale, c3('777'));
    }
    // once it is all there, a gleam runs over it
    const gleam = (t - 1.5) / 0.45;
    if (gleam > 0 && gleam < 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + Math.round((w + 2 * scale) * gleam) - 2 * scale, y, 2 * scale, GLYPH_H * scale);
      ctx.clip();
      drawText(ctx, NAME, x, y, c3('777'), { scale });
      ctx.restore();
    }
    if (t >= 1.35) drawText(ctx, WHAT, width / 2, y + (GLYPH_H + 5) * scale, c3('467'), { align: 'center', shadow: c3('001') });
  },
};

/** @type {Boot} */
const dendy = {
  seconds: 2.4,
  paint(ctx, width, height, t) {
    rect(ctx, 0, 0, width, height, c3('000'));
    const { scale, x, y } = nameBox(width, height);
    // the name is typed, a letter at a time, behind a block that blinks once all of it is there
    const letters = [...NAME];
    const typed = Math.max(0, Math.min(letters.length, Math.floor((t - 0.2) / 0.09)));
    const text = letters.slice(0, typed).join('');
    if (typed) drawText(ctx, text, x, y, c3('777'), { scale });
    if (typed < letters.length || Math.floor(t * 4) % 2 === 0) {
      rect(ctx, x + (typed ? textWidth(text) + 1 : 0) * scale, y, 4 * scale, GLYPH_H * scale, c3('777'));
    }
    if (t >= 1.3) drawText(ctx, WHAT, width / 2, y + (GLYPH_H + 5) * scale, c3('067'), { align: 'center' });
    if (t >= 1.6 && Math.floor(t * 5) % 2 === 0) drawText(ctx, '► СТАРТ', width / 2, y + (GLYPH_H + 5) * scale + 18, c3('777'), { align: 'center' });
  },
};

const BOOTS = { sega, dendy };

/**
 * How a machine is switched on.
 * @param {import('../gfx/machines.js').Machine} machine
 * @returns {Boot} how long it takes, and its screen `t` seconds after it was switched on
 */
export const bootOf = machine => BOOTS[machine.id];
