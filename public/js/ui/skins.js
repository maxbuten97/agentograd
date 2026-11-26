/**
 * Interface skins, one per machine (machines.js `skin`). A skin draws the same parts — panel,
 * window frame, button, icon tile, title — in the manner of its console; where they go is hud.js's business.
 *
 * Parts drawn over the town use colours of the grid only: the town scrolls under them, and a pattern
 * made by dithering would crawl. The panel has the screen to itself and may be a smooth ramp.
 */

import { c3, mix } from '../gfx/palette.js';
import { rect } from '../gfx/pixels.js';
import { drawText } from '../gfx/font.js';

/**
 * How a machine draws the parts of the interface.
 * @typedef {object} Skin
 * @property {(ctx: CanvasRenderingContext2D, y: number, width: number, height: number) => void} panel the
 *           status panel: from `y` down, across the whole screen
 * @property {(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill?: string) => void} frame
 *           a window, or the frame of a portrait
 * @property {(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string, state: 'idle'|'lit'|'alarm') => void} button
 * @property {(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string) => void} tile
 *           a light tile for an icon
 * @property {(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) => number} title the name of
 *           the town in the machine's lettering; gives back how wide it came out
 */

/**
 * A rectangle without its four corner pixels.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {string} color
 */
function rounded(ctx, x, y, w, h, color) {
  rect(ctx, x + 1, y, w - 2, h, color);
  rect(ctx, x, y + 1, w, h - 2, color);
}

const SEGA_BUTTONS = {
  idle: { top: c3('236'), bottom: c3('124'), shine: c3('467'), ink: c3('777'), inkShadow: c3('001') },
  lit: { top: c3('774'), bottom: c3('750'), shine: c3('777'), ink: c3('200'), inkShadow: null },
  alarm: { top: c3('733'), bottom: c3('611'), shine: c3('755'), ink: c3('777'), inkShadow: c3('200') },
};

/**
 * 16-bit: glossy two-tone buttons, bevelled frames, a panel that fades from blue to night.
 * @type {Skin}
 */
const sega = {
  panel(ctx, y, width, height) {
    const fill = ctx.createLinearGradient(0, y, 0, y + height);
    fill.addColorStop(0, '#1b3796');
    fill.addColorStop(0.45, '#0c1a5c');
    fill.addColorStop(1, '#03082a');
    ctx.fillStyle = fill;
    ctx.fillRect(0, y, width, height);
    rect(ctx, 0, y, width, 1, c3('001'));
    rect(ctx, 0, y + 1, width, 1, c3('467'));
    rect(ctx, 0, y + 2, width, 1, c3('235'));
  },

  frame(ctx, x, y, w, h, fill = c3('013')) {
    rounded(ctx, x, y, w, h, c3('001'));
    rect(ctx, x + 1, y + 1, w - 2, h - 2, c3('667'));
    rect(ctx, x + 2, y + 2, w - 3, h - 3, c3('235'));
    rect(ctx, x + 2, y + 2, w - 4, h - 4, fill);
  },

  /** @param {'idle'|'lit'|'alarm'} state */
  button(ctx, x, y, w, h, label, state) {
    const look = SEGA_BUTTONS[state];
    rounded(ctx, x, y, w, h, c3('001'));
    rect(ctx, x + 1, y + 1, w - 2, h - 2, look.bottom);
    rect(ctx, x + 1, y + 1, w - 2, (h - 2) >> 1, look.top);
    rect(ctx, x + 2, y + 1, w - 4, 1, look.shine);
    drawText(ctx, label, x + 4, y + 2, look.ink, look.inkShadow ? { shadow: look.inkShadow } : {});
  },

  /** A light tile for an icon, with a shaded foot and a shadow thrown on what is behind it. */
  tile(ctx, x, y, w, h, fill) {
    ctx.fillStyle = 'rgba(4, 8, 40, 0.34)';
    ctx.fillRect(x + 2, y + h, w - 2, 1);
    ctx.fillRect(x + w, y + 2, 1, h - 2);
    rounded(ctx, x, y, w, h, c3('001'));
    rect(ctx, x + 1, y + 1, w - 2, h - 2, fill);
    rect(ctx, x + 1, y + h - 2, w - 2, 1, mix(fill, '#3a4a80', 0.38));
  },

  /** Two-tone lettering: bright on top, deep below, outlined. */
  title(ctx, text, x, y) {
    const width = drawText(ctx, text, x, y, c3('740'), { outline: c3('001') });
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 1, y, width + 2, 3);
    ctx.clip();
    drawText(ctx, text, x, y, c3('774'));
    ctx.restore();
    return width;
  },
};

const DENDY_BUTTONS = {
  idle: { face: c3('000'), ink: c3('777') },
  lit: { face: c3('777'), ink: c3('000') },
  alarm: { face: c3('722'), ink: c3('777') },
};

/**
 * 8-bit: black boxes with a white line around them, nothing else.
 * @type {Skin}
 */
const dendy = {
  panel(ctx, y, width, height) {
    rect(ctx, 0, y, width, height, c3('000'));
    rect(ctx, 0, y, width, 1, c3('777'));
  },

  frame(ctx, x, y, w, h, fill = c3('000')) {
    rect(ctx, x, y, w, h, c3('000'));
    rounded(ctx, x + 1, y + 1, w - 2, h - 2, c3('777'));
    rect(ctx, x + 2, y + 2, w - 4, h - 4, fill);
  },

  button(ctx, x, y, w, h, label, state) {
    const look = DENDY_BUTTONS[state];
    rect(ctx, x, y, w, h, c3('777'));
    rect(ctx, x + 1, y + 1, w - 2, h - 2, look.face);
    drawText(ctx, label, x + 4, y + 2, look.ink);
  },

  tile(ctx, x, y, w, h, fill) {
    rounded(ctx, x, y, w, h, c3('001'));
    rect(ctx, x + 1, y + 1, w - 2, h - 2, fill);
  },

  title(ctx, text, x, y) {
    return drawText(ctx, text, x, y, c3('777'), { outline: c3('000') });
  },
};

export const SKINS = { sega, dendy };
