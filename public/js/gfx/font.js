/**
 * The console font: 7px-tall proportional caps, Latin + Cyrillic.
 * Like on an 8/16-bit console there is no lower case: text is upper-cased when drawn.
 */

import { PAL } from './palette.js';
import { makeCanvas, ctxOf } from './pixels.js';

export const GLYPH_H = 7;
export const LINE_H = 9;

/** One string per glyph: 7 rows separated by spaces, '#' = ink. */
const GLYPHS = {
  ' ': '... ... ... ... ... ... ...',
  A: '.###. #...# #...# ##### #...# #...# #...#',
  B: '####. #...# #...# ####. #...# #...# ####.',
  C: '.###. #...# #.... #.... #.... #...# .###.',
  D: '####. #...# #...# #...# #...# #...# ####.',
  E: '##### #.... #.... ####. #.... #.... #####',
  F: '##### #.... #.... ####. #.... #.... #....',
  G: '.###. #...# #.... #.### #...# #...# .###.',
  H: '#...# #...# #...# ##### #...# #...# #...#',
  I: '### .#. .#. .#. .#. .#. ###',
  J: '..### ...#. ...#. ...#. ...#. #..#. .##..',
  K: '#...# #..#. #.#.. ##... #.#.. #..#. #...#',
  L: '#.... #.... #.... #.... #.... #.... #####',
  M: '#...# ##.## #.#.# #.#.# #...# #...# #...#',
  N: '#...# ##..# ##..# #.#.# #..## #..## #...#',
  O: '.###. #...# #...# #...# #...# #...# .###.',
  P: '####. #...# #...# ####. #.... #.... #....',
  Q: '.###. #...# #...# #...# #.#.# #..#. .##.#',
  R: '####. #...# #...# ####. #.#.. #..#. #...#',
  S: '.#### #.... #.... .###. ....# ....# ####.',
  T: '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
  U: '#...# #...# #...# #...# #...# #...# .###.',
  V: '#...# #...# #...# #...# #...# .#.#. ..#..',
  W: '#...# #...# #...# #.#.# #.#.# ##.## #...#',
  X: '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
  Y: '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..',
  Z: '##### ....# ...#. ..#.. .#... #.... #####',
  0: '.###. #...# #..## #.#.# ##..# #...# .###.',
  1: '..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.',
  2: '.###. #...# ....# ...#. ..#.. .#... #####',
  3: '.###. #...# ....# ..##. ....# #...# .###.',
  4: '...#. ..##. .#.#. #..#. ##### ...#. ...#.',
  5: '##### #.... ####. ....# ....# #...# .###.',
  6: '..##. .#... #.... ####. #...# #...# .###.',
  7: '##### ....# ...#. ..#.. .#... .#... .#...',
  8: '.###. #...# #...# .###. #...# #...# .###.',
  9: '.###. #...# #...# .#### ....# ...#. .##..',
  Б: '##### #.... #.... ####. #...# #...# ####.',
  Г: '##### #.... #.... #.... #.... #.... #....',
  Д: '..##. .#.#. .#.#. .#.#. .#.#. ##### #...#',
  Ё: '.#.#. ##### #.... ####. #.... #.... #####',
  Ж: '#.#.# #.#.# .###. ..#.. .###. #.#.# #.#.#',
  З: '.###. #...# ....# ..##. ....# #...# .###.',
  И: '#...# #...# #..## #.#.# ##..# #...# #...#',
  Й: '.#.#. ..#.. #...# #..## #.#.# ##..# #...#',
  Л: '..### .#..# .#..# .#..# .#..# .#..# #...#',
  П: '##### #...# #...# #...# #...# #...# #...#',
  У: '#...# #...# #...# .#### ....# #...# .###.',
  Ф: '..#.. .###. #.#.# #.#.# #.#.# .###. ..#..',
  Ц: '#..#. #..#. #..#. #..#. #..#. ##### ....#',
  Ч: '#...# #...# #...# .#### ....# ....# ....#',
  Ш: '#.#.# #.#.# #.#.# #.#.# #.#.# #.#.# #####',
  Щ: '#.#.#. #.#.#. #.#.#. #.#.#. #.#.#. ###### .....#',
  Ъ: '##... .#... .#... .###. .#..# .#..# .###.',
  Ы: '#...# #...# #...# ##..# #.#.# #.#.# ##..#',
  Ь: '#... #... #... ###. #..# #..# ###.',
  Э: '.###. #...# ....# ..### ....# #...# .###.',
  Ю: '#..#. #.#.# #.#.# ###.# #.#.# #.#.# #..#.',
  Я: '.#### #...# #...# .#### ..#.# .#..# #...#',
  '.': '. . . . . . #',
  ',': '.. .. .. .. .. .# #.',
  ':': '. . # . . # .',
  ';': '.. .. .# .. .. .# #.',
  '!': '# # # # # . #',
  '?': '.###. #...# ....# ...#. ..#.. ..... ..#..',
  '-': '... ... ... ### ... ... ...',
  '+': '... ... .#. ### .#. ... ...',
  '=': '... ... ### ... ### ... ...',
  '/': '..# ..# .#. .#. .#. #.. #..',
  '\\': '#.. #.. .#. .#. .#. ..# ..#',
  '(': '.# #. #. #. #. #. .#',
  ')': '#. .# .# .# .# .# #.',
  '[': '## #. #. #. #. #. ##',
  ']': '## .# .# .# .# .# ##',
  '{': '.## .#. .#. #.. .#. .#. .##',
  '}': '##. .#. .#. ..# .#. .#. ##.',
  '<': '... ..# .#. #.. .#. ..# ...',
  '>': '... #.. .#. ..# .#. #.. ...',
  "'": '# # . . . . .',
  '"': '#.# #.# ... ... ... ... ...',
  '`': '#. .# .. .. .. .. ..',
  _: '.... .... .... .... .... .... ####',
  '*': '... #.# .#. #.# ... ... ...',
  '#': '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.',
  '%': '##..# ##.#. ...#. ..#.. .#... .#.## #..##',
  '&': '.##.. #..#. #.#.. .#... #.#.# #..#. .##.#',
  '@': '.###. #...# #.### #.#.# #.### #.... .###.',
  $: '..#.. .#### #.#.. .###. ..#.# ####. ..#..',
  '~': '..... ..... .#... #.#.# ...#. ..... .....',
  '^': '.#. #.# ... ... ... ... ...',
  '°': '.#. #.# .#. ... ... ... ...',
  '|': '# # # # # # #',
  '·': '. . . # . . .',
  '…': '..... ..... ..... ..... ..... ..... #.#.#',
  '►': '#... ##.. ###. #### ###. ##.. #...',
  '◄': '...# ..## .### #### .### ..## ...#',
  '▲': '..... ..#.. ..#.. .###. .###. ##### .....',
  '▼': '..... ##### .###. .###. ..#.. ..#.. .....',
  '→': '..... ..#.. ...#. ##### ...#. ..#.. .....',
  '←': '..... ..#.. .#... ##### .#... ..#.. .....',
  '✓': '..... ....# ....# ...#. #.#.. .#... .....',
  '♥': '..... .#.#. ##### ##### .###. ..#.. .....',
  '●': '.... .##. #### #### .##. .... ....',
  // (a cog-wheel: the button of the settings)
  '⚙': '.#.#.#. ####### .##.##. ##...## .##.##. ####### .#.#.#.',
};

/** Characters drawn with another glyph: Cyrillic letters shaped like Latin ones, typographic variants. */
const ALIASES = {
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X',
  '«': '"', '»': '"', '“': '"', '”': '"', '„': '"', '’': "'", '‘': "'",
  '—': '-', '–': '-', '−': '-', '№': 'N', '×': 'X', '•': '·', '\t': ' ', '\n': ' ', ' ': ' ',
};

/**
 * Where every glyph stands in the atlas and how wide it is. Known from the table alone, with nothing
 * painted: how wide a text is can be asked wherever there is no canvas to paint on.
 * @type {Map<string, {x: number, w: number}>}
 */
const slots = new Map();
const PARSED = Object.entries(GLYPHS).map(([char, source]) => {
  const rows = source.split(' ');
  if (rows.length !== GLYPH_H || rows.some(row => row.length !== rows[0].length)) {
    throw new Error(`font: glyph "${char}" must be ${GLYPH_H} rows of equal width`);
  }
  return { char, rows };
});
let atlasW = 0;
for (const { char, rows } of PARSED) {
  slots.set(char, { x: atlasW, w: rows[0].length });
  atlasW += rows[0].length + 1;
}

/** every glyph in white, side by side: painted when the first text is drawn @type {HTMLCanvasElement|null} */
let whiteAtlas = null;
/** colour -> the same atlas in that colour @type {Map<string, HTMLCanvasElement>} */
const tintedAtlases = new Map();

function buildAtlas() {
  const canvas = makeCanvas(atlasW, GLYPH_H);
  const ctx = ctxOf(canvas);
  ctx.fillStyle = '#fff';
  for (const { char, rows } of PARSED) {
    const { x, w } = slots.get(char);
    rows.forEach((row, y) => {
      for (let i = 0; i < w; i++) if (row[i] === '#') ctx.fillRect(x + i, y, 1, 1);
    });
  }
  return canvas;
}

/** @param {string} color a CSS colour */
function atlasFor(color) {
  if (!whiteAtlas) whiteAtlas = buildAtlas();
  let atlas = tintedAtlases.get(color);
  if (!atlas) {
    atlas = makeCanvas(whiteAtlas.width, GLYPH_H);
    const ctx = ctxOf(atlas);
    ctx.drawImage(whiteAtlas, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, atlas.width, GLYPH_H);
    tintedAtlases.set(color, atlas);
  }
  return atlas;
}

/** text -> the glyphs it is drawn with, for the texts drawn lately @type {Map<string, Array<{x: number, w: number}>>} */
const prepared = new Map();

/** Maps a string to the glyphs that will be drawn for it. @param {string} text */
function glyphsOf(text) {
  let list = prepared.get(text);
  if (list) return list;
  list = [];
  for (const raw of String(text).toUpperCase()) {
    let char = ALIASES[raw] || raw;
    if (!slots.has(char)) {
      // accented Latin letters fall back to their base letter (É -> E)
      const base = char.normalize('NFD')[0];
      char = slots.has(base) ? base : '?';
    }
    list.push(slots.get(char));
  }
  if (prepared.size > 3000) prepared.clear();
  prepared.set(text, list);
  return list;
}

/** @param {string} text @returns {number} how many pixels wide the text is drawn (at scale 1) */
export function textWidth(text) {
  const list = glyphsOf(text);
  let width = 0;
  for (const slot of list) width += slot.w + 1;
  return Math.max(0, width - 1);
}

/**
 * Cuts `text` so it fits `maxWidth` pixels, ending with an ellipsis when something was cut.
 * @param {string} text
 * @param {number} maxWidth
 */
export function fitText(text, maxWidth) {
  if (textWidth(text) <= maxWidth) return text;
  const chars = [...String(text)];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(chars.slice(0, mid).join('') + '…') <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join('').trimEnd() + '…';
}

/**
 * Breaks `text` into lines of at most `maxWidth` pixels, between its words. A word wider than a
 * whole line is cut (see fitText).
 * @param {string} text
 * @param {number} maxWidth
 * @returns {string[]} the lines; one empty line for a text without words
 */
export function wrapText(text, maxWidth) {
  /** @type {string[]} */
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const longer = line ? `${line} ${word}` : word;
    if (textWidth(longer) <= maxWidth) {
      line = longer;
      continue;
    }
    if (line) lines.push(line);
    line = fitText(word, maxWidth);
  }
  lines.push(line);
  return lines;
}

/** @param {string} color a palette key (one character) or any CSS colour */
const resolve = color => (color.length === 1 ? PAL[color] : color);

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{x: number, w: number}>} list the glyphs: where each stands in the atlas, and how wide it is
 * @param {number} x
 * @param {number} y
 * @param {string} color
 * @param {number} scale
 */
function drawRun(ctx, list, x, y, color, scale) {
  const atlas = atlasFor(resolve(color));
  let cx = x;
  for (const slot of list) {
    ctx.drawImage(atlas, slot.x, 0, slot.w, GLYPH_H, cx, y, slot.w * scale, GLYPH_H * scale);
    cx += (slot.w + 1) * scale;
  }
}

/**
 * Draws text with its top-left corner at (x, y).
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {string} [color] a palette key (one character) or any CSS colour
 * @param {{shadow?: string, outline?: string, scale?: number, align?: 'left'|'center'|'right'}} [options]
 * @returns {number} width of the drawn text in pixels
 */
export function drawText(ctx, text, x, y, color = '7', options = {}) {
  const { shadow = null, outline = null, scale = 1, align = 'left' } = options;
  const list = glyphsOf(text);
  const width = textWidth(text) * scale;
  let left = Math.round(x);
  if (align === 'center') left = Math.round(x - width / 2);
  else if (align === 'right') left = Math.round(x - width);
  const top = Math.round(y);
  if (outline) {
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      drawRun(ctx, list, left + dx * scale, top + dy * scale, outline, scale);
    }
  } else if (shadow) {
    drawRun(ctx, list, left + scale, top + scale, shadow, scale);
  }
  drawRun(ctx, list, left, top, color, scale);
  return width;
}
