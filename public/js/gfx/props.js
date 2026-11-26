/** Small hand-drawn sprites: bubble icons, things agents hold, plants, and generated trees and clouds. */

import { c3 } from './palette.js';
import { art, seededRandom } from './pixels.js';

// ---------------------------------------------------------------------------------------------
// Bubble icons (7x7)
// ---------------------------------------------------------------------------------------------

const ICON_ART = {
  code: ['.....rr', '....oor', '...ooy.', '..ooy..', '.coy...', '0c.....', '.......'],
  search: ['.NNN...', 'N.w.N..', 'Nw..N..', 'N...N..', '.NNN...', '....NN.', '.....NN'],
  term: ['0000000', '0h00000', '00h0000', '0h00000', '0000hh0', '0000000', '.......'],
  web: ['..uuu..', '.uGGUu.', 'uGGUUUu', 'uUGUGGu', 'uUUUGGu', '.uUGGu.', '..uuu..'],
  bot: ['...o...', '.33333.', '.3k3k3.', '.33333.', '.30003.', '.33333.', '.......'],
  plan: ['..000..', '.d000d.', '.d666d.', '.d6g6d.', '.d666d.', '.d6g6d.', '.ddddd.'],
  plug: ['.0...0.', '.0...0.', '.33333.', '.33333.', '..333..', '...3...', '...3...'],
  gear: ['.3.3.3.', '.33333.', '3330333', '.30003.', '3330333', '.33333.', '.3.3.3.'],
  check: ['.......', '......G', '.....GG', 'G...GG.', 'GG.GG..', '.GGG...', '..G....'],
  cup: ['..4.4..', '.4.4...', '.......', 'ooooo0.', 'ooooo.0', 'ooooo0.', '.ooo...'],
  note: ['...00..', '...0.0.', '...0...', '...0...', '.000...', '0000...', '.00....'],
  home: ['...r...', '..rrr..', '.rrrrr.', 'rrrrrrr', '.ddddd.', '.dNdUd.', '.dNddd.'],
  heart: ['.......', '.MM.MM.', 'MMMMMMM', 'MMMMMMM', '.MMMMM.', '..MMM..', '...M...'],
  warn: ['..RR...', '..RR...', '..RR...', '..RR...', '.......', '..RR...', '.......'],
  // an hourglass: waiting for a limit of the account to be lifted
  wait: ['0000000', '0yyyyy0', '.0yyy0.', '..0y0..', '.0.y.0.', '0.yyy.0', '0000000'],
  ask: ['..ooo..', '.o...o.', '.....o.', '....o..', '...o...', '.......', '...o...'],
  stop: ['.......', '.RRRRR.', '.RRRRR.', '.RRRRR.', '.RRRRR.', '.RRRRR.', '.......'],
  game: ['.......', '.22222.', '2222222', '2R222k2', '2222222', '22...22', '.......'],
  book: ['.......', 'rr...rr', 'r6r.r6r', 'r66r66r', 'r66r66r', 'rrrrrrr', '.......'],
};

export const ICONS = Object.fromEntries(Object.entries(ICON_ART).map(([name, rows]) => [name, art(`icon:${name}`, rows)]));

// ---------------------------------------------------------------------------------------------
// Things in hand. `dx, dy` place the sprite relative to the hand pixel (art faces right).
// ---------------------------------------------------------------------------------------------

export const HELD = {
  book: { sprite: art('book', ['r666r', 'r666r', 'rrrrr']), dx: -1, dy: -3 },
  cup: { sprite: art('cup', ['777', '777', '555']), dx: 0, dy: -3 },
  gamepad: { sprite: art('gamepad', ['22222', '2R2k2']), dx: -1, dy: -1 },
  marker: { sprite: art('marker', ['R', '0', '0']), dx: 1, dy: -3 },
  brush: { sprite: art('brush', ['v', 'c', 'c', 'c']), dx: 1, dy: -4 },
  can: { sprite: art('can', ['..kk..', 'TTTT.k', 'TTTTk.', 'TTTT..']), dx: 0, dy: -3 },
  tablet: { sprite: art('tablet', ['0000', '0kk0', '0kk0', '0kk0', '0000']), dx: -1, dy: -4 },
};

// ---------------------------------------------------------------------------------------------
// Furniture and plants
// ---------------------------------------------------------------------------------------------

export const CHAIR = art('chair', [
  '.00........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0N0........',
  '0000000000.',
  '0uuuuuuuu0.',
  '.000330000.',
  '....33.....',
  '..0333330..',
  '..0.....0..',
]);

export const PLANT = art('plant', [
  '....h....',
  '..h.G.h..',
  '.hG.G.Gh.',
  '.GGhGhGG.',
  'hGGGGGGGh',
  '.GgGGGgG.',
  '..GgGgG..',
  '...ggg...',
  '.0000000.',
  '.0ooooo0.',
  '..0ooo0..',
  '..0oro0..',
  '..00000..',
]);

export const TALL_PLANT = art('tallPlant', [
  '.....h.....',
  '...h.G.h...',
  '..hG.G.Gh..',
  '.hGG.G.GGh.',
  '.GG.hGh.GG.',
  'hG..GGG..Gh',
  'G..hGgGh..G',
  '...GG.GG...',
  '..hG.g.Gh..',
  '..G..g..G..',
  '.....g.....',
  '.....g.....',
  '.....c.....',
  '.....c.....',
  '.....c.....',
  '.....c.....',
  '..0000000..',
  '..0ooooo0..',
  '..0ooooo0..',
  '...0ooo0...',
  '...0oro0...',
  '...00000...',
]);

export const PIGEON = [
  art('pigeon1', ['.33..', '3334o', '.333.', '.r.r.']),
  art('pigeon2', ['.33..', '3334o', '.333.', 'r...r']),
];

// ---------------------------------------------------------------------------------------------
// Generated shapes: a grid of palette keys built from discs, then outlined.
// ---------------------------------------------------------------------------------------------

/**
 * A grid of palette keys, one a pixel, every one of them clear ('.').
 * @param {number} w
 * @param {number} h
 * @returns {string[][]} rows
 */
function grid(w, h) {
  return Array.from({ length: h }, () => Array(w).fill('.'));
}

/**
 * @param {string[][]} cells
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {string} key the colour of the disc
 * @param {string[]|null} [only] the colours it may be painted over; null: over anything
 */
function disc(cells, cx, cy, r, key, only = null) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (y < 0 || y >= cells.length || x < 0 || x >= cells[0].length) continue;
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r + r * 0.6) continue;
      if (only && !only.includes(cells[y][x])) continue;
      cells[y][x] = key;
    }
  }
}

/** Every clear cell that touches a painted one gets the colour `key`. @param {string[][]} cells @param {string} key */
function outline(cells, key) {
  const h = cells.length;
  const w = cells[0].length;
  const edge = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (cells[y][x] !== '.') continue;
      const touches = (y > 0 && cells[y - 1][x] !== '.') || (y < h - 1 && cells[y + 1][x] !== '.')
        || (x > 0 && cells[y][x - 1] !== '.') || (x < w - 1 && cells[y][x + 1] !== '.');
      if (touches) edge.push([x, y]);
    }
  }
  for (const [x, y] of edge) cells[y][x] = key;
}

/** @param {string} name @param {string[][]} cells @param {Record<string, string>} [legend] */
const toSprite = (name, cells, legend) => art(name, cells.map(row => row.join('')), legend);

/**
 * A line of cells from one point to another: a limb of a bare tree.
 * @param {string[][]} cells
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {string} key
 */
function bough(cells, x0, y0, x1, y1, key) {
  const steps = Math.max(Math.abs(Math.round(x1 - x0)), Math.abs(Math.round(y1 - y0)), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    if (y >= 0 && y < cells.length && x >= 0 && x < cells[0].length) cells[y][x] = key;
  }
}

/**
 * The colours of leaves: the keys of the art (base G, lit h, shine H, shade g) in another season's colours.
 * @param {string} base @param {string} lit @param {string} shine @param {string} shade colours of the grid (palette.js c3)
 */
const leaves = (base, lit, shine, shade) => ({ G: c3(base), h: c3(lit), H: c3(shine), g: c3(shade) });

/**
 * Leaves by season. Summer is the palette's own greens. In autumn every tree turns its own way:
 * amber, rust, crimson, or still green.
 */
const FOLIAGE = {
  spring: [leaves('252', '473', '675', '131')],
  summer: [{}],
  autumn: [leaves('740', '762', '774', '520'), leaves('620', '741', '763', '410'), leaves('511', '722', '743', '300'), leaves('342', '562', '674', '221')],
};

/** What a bush is made of when its leaves are gone: twigs. */
const TWIGS = { ...leaves('431', '542', '653', '210'), M: c3('431'), Y: c3('542') };
const BUSH_LEAVES = { spring: FOLIAGE.spring[0], summer: {}, autumn: { ...leaves('640', '751', '763', '410'), M: c3('740'), Y: c3('774') }, winter: TWIGS };

/**
 * A street tree, about 34x52; the trunk stands on the bottom row.
 * @param {number} seed which tree it is: the same seed grows the same tree
 * @param {'winter'|'spring'|'summer'|'autumn'} [season] in leaf, in blossom, turning, or bare
 */
export function makeTree(seed, season = 'summer') {
  const random = seededRandom(seed);
  const w = 36;
  const h = 52;
  const cells = grid(w, h);
  const cx = w / 2;
  // trunk first, so the crown hangs over it
  for (let y = 28; y < h; y++) {
    for (let x = cx - 2; x < cx + 2; x++) cells[y][x] = x < cx ? 'c' : 'b';
  }
  cells[h - 1][cx - 3] = 'c';
  cells[h - 1][cx + 2] = 'b';
  const lobes = [[cx, 17, 12], [cx - 8, 22, 8], [cx + 8, 22, 8], [cx - 4, 10, 8], [cx + 5, 11, 7], [cx, 27, 8]];

  if (season === 'winter') {
    // no crown: the trunk runs on up, and limbs bow out from it to where the edge of the crown was
    for (let y = 12; y < 28; y++) {
      cells[y][cx - 1] = 'c';
      cells[y][cx] = 'b';
    }
    outline(cells, '0');
    for (const [x, y] of [[cx, 3], [cx - 9, 6], [cx + 9, 7], [cx - 15, 15], [cx + 15, 16], [cx - 13, 25], [cx + 13, 24]]) {
      const tipX = x + (random() - 0.5) * 3;
      const tipY = y + (random() - 0.5) * 3;
      const outward = tipX < cx ? -1 : 1;
      const rootX = outward < 0 ? cx - 1 : cx;
      const rootY = Math.min(27, Math.max(13, tipY + 5 + random() * 5));
      const bendX = rootX + (tipX - rootX) * 0.55;
      const bendY = rootY + (tipY - rootY) * 0.4;
      // thick where it leaves the trunk, thin towards its tip
      bough(cells, rootX, rootY, bendX, bendY, 'c');
      bough(cells, rootX, rootY + 1, bendX, bendY + 1, 'b');
      bough(cells, bendX, bendY, tipX, tipY, 'c');
      for (let k = 0; k < 4; k++) {
        const along = 0.15 + random() * 0.8;
        const [fromX, fromY] = along < 0.5
          ? [rootX + (bendX - rootX) * along * 2, rootY + (bendY - rootY) * along * 2]
          : [bendX + (tipX - bendX) * (along * 2 - 1), bendY + (tipY - bendY) * (along * 2 - 1)];
        bough(cells, fromX, fromY, fromX + (random() - 0.3) * 9 * outward, fromY - 3 - random() * 5, 'b');
      }
    }
    return toSprite('tree', cells);
  }

  // crown: a few overlapping discs
  for (const [x, y, r] of lobes) disc(cells, x + (random() - 0.5) * 2, y, r, 'G');
  // light from the upper left, shade at the lower right
  for (const [x, y, r] of lobes) disc(cells, x - r * 0.35, y - r * 0.4, r * 0.55, 'h', ['G']);
  for (const [x, y, r] of lobes.slice(0, 3)) disc(cells, x + r * 0.45, y + r * 0.5, r * 0.5, 'g', ['G']);
  for (let i = 0; i < 26; i++) {
    const x = Math.floor(random() * w);
    const y = Math.floor(random() * 34);
    if (cells[y][x] === 'G') cells[y][x] = random() < 0.5 ? 'h' : 'g';
    else if (cells[y][x] === 'h' && random() < 0.4) cells[y][x] = 'H';
  }
  if (season === 'spring') {
    // in blossom
    for (let i = 0; i < 34; i++) {
      const x = Math.floor(random() * w);
      const y = Math.floor(random() * 34);
      if ('GhHg'.includes(cells[y][x])) cells[y][x] = random() < 0.6 ? 'i' : '7';
    }
  }
  outline(cells, '0');
  const turns = FOLIAGE[season];
  return toSprite('tree', cells, turns[seed % turns.length]);
}

/**
 * A low round bush, 14x9: green, flowering, turning, or twigs.
 * @param {number} seed
 * @param {'winter'|'spring'|'summer'|'autumn'} [season]
 */
export function makeBush(seed, season = 'summer') {
  const random = seededRandom(seed);
  const cells = grid(16, 10);
  disc(cells, 5, 6, 4, 'G');
  disc(cells, 10, 6, 4, 'G');
  disc(cells, 8, 4, 4, 'G');
  disc(cells, 6, 3, 2, 'h', ['G']);
  disc(cells, 11, 7, 2, 'g', ['G']);
  for (let i = 0; i < 4; i++) {
    const x = 2 + Math.floor(random() * 12);
    const y = 2 + Math.floor(random() * 6);
    if (cells[y][x] !== '.') cells[y][x] = random() < 0.5 ? 'M' : 'Y';
  }
  for (let x = 0; x < 16; x++) if (cells[9][x] !== '.') cells[9][x] = 'g';
  outline(cells, '0');
  return toSprite('bush', cells, BUSH_LEAVES[season]);
}

/** A cloud with a flat bottom. @param {number} seed */
export function makeCloud(seed) {
  const random = seededRandom(seed);
  const w = 30 + Math.floor(random() * 22);
  const cells = grid(w, 13);
  const lobes = 3 + Math.floor(random() * 3);
  for (let i = 0; i < lobes; i++) {
    const x = 6 + (i * (w - 12)) / Math.max(1, lobes - 1);
    const r = 3.5 + random() * 2.5;
    disc(cells, x, 9 - r * 0.5, r, '7');
  }
  for (let x = 2; x < w - 2; x++) {
    if (cells[8][x] !== '.' || cells[7][x] !== '.') {
      cells[9][x] = '7';
      cells[10][x] = '7';
      cells[11][x] = 'w';
    }
  }
  for (let y = 0; y < 13; y++) for (let x = 0; x < w; x++) if (y > 11) cells[y][x] = '.';
  return toSprite('cloud', cells);
}

/** The rooftop dish, seen from the front: 22x18. */
export function makeDish() {
  const cells = grid(24, 19);
  for (let y = 0; y < 17; y++) {
    for (let x = 0; x < 24; x++) {
      const d = ((x - 11.5) / 11) ** 2 + ((y - 8) / 8) ** 2;
      if (d <= 1) cells[y][x] = d > 0.78 ? '4' : (x - 11.5) + (y - 8) < -5 ? '7' : (x - 11.5) + (y - 8) > 7 ? '5' : '6';
    }
  }
  // feed horn on three struts
  for (let i = 1; i <= 6; i++) {
    cells[8 - i][Math.round(11.5 - i * 1.2)] = '3';
    cells[8 - i][Math.round(11.5 + i * 1.2)] = '3';
    cells[8 + i][11] = '3';
  }
  cells[8][11] = '2';
  cells[8][12] = '2';
  cells[7][11] = '2';
  cells[7][12] = '2';
  outline(cells, '0');
  return toSprite('dish', cells);
}
