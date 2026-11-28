/**
 * What the residents paint at the easel. Every picture is composed from a seed (so one resident's
 * pictures differ from another's and from day to day) and comes with the order in which a painter
 * would lay it down: a background wash in broad strokes, then the big shapes, then the details.
 *
 * `composePainting` is pure and runs anywhere; `paintingAt` turns a state of the work into sprites.
 */

import { art, seededRandom } from './pixels.ts';
import type { Sprite } from './pixels.ts';

export const PAINTING = { w: 30, h: 33, easelW: 10, easelH: 11, steps: 16 };

const W = PAINTING.w;
const H = PAINTING.h;

/** When a pixel gets painted: the wash, the shapes, the details. */
const WASH = 0;
const SHAPE = 1;
const DETAIL = 2;

/** A picture being composed: for every pixel its colour, and which part of the work put it there. */
class Sketch {
  /** the row of numbers the picture is composed from (pixels.ts seededRandom) */
  declare random: () => number;
  /** rows of palette keys, one a pixel */
  declare keys: string[][];
  declare stage: Uint8Array<ArrayBuffer>;
  declare part: Uint16Array<ArrayBuffer>;
  declare parts: number;
  declare current: number;

  constructor(random: () => number) {
    this.random = random;
    this.keys = Array.from({ length: H }, () => Array(W).fill('7'));
    this.stage = new Uint8Array(W * H);
    this.part = new Uint16Array(W * H);
    this.parts = 0;
    this.current = WASH;
  }

  /** Starts the next thing to paint; whatever is drawn until the next call belongs to it. */
  begin(stage: number) {
    this.current = stage;
    this.parts++;
    return this;
  }

  dot(x: number, y: number, key: string) {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || px >= W || py < 0 || py >= H) return;
    this.keys[py][px] = key;
    this.stage[py * W + px] = this.current;
    this.part[py * W + px] = this.parts;
  }

  /** @returns the colour of a pixel; null for a point outside the picture */
  keyAt(x: number, y: number): string|null {
    return x >= 0 && x < W && y >= 0 && y < H ? this.keys[y][x] : null;
  }

  box(x0: number, y0: number, x1: number, y1: number, key: string) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.dot(x, y, key);
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, key: string) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.06) this.dot(x, y, key);
      }
    }
  }

  disc(cx: number, cy: number, r: number, key: string) {
    this.ellipse(cx, cy, r, r, key);
  }

  /** Everything from the curve `top(x)` down to the row `bottom`: hills, dunes, a shore. */
  below(top: (x: number) => number, bottom: number, key: string) {
    for (let x = 0; x < W; x++) for (let y = Math.round(top(x)); y <= bottom; y++) this.dot(x, y, key);
  }

  /** A triangle standing on its base; the side away from the light can have its own colour. */
  peak(apexX: number, apexY: number, baseY: number, halfWidth: number, key: string, shade: string = key) {
    for (let y = apexY; y <= baseY; y++) {
      const half = (halfWidth * (y - apexY)) / Math.max(1, baseY - apexY);
      for (let x = Math.ceil(apexX - half); x <= Math.floor(apexX + half); x++) this.dot(x, y, x > apexX ? shade : key);
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, key: string) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) this.dot(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, key);
  }

  /**
   * A wash of colour bands from row y0 to y1 (exclusive), the first band on top.
   * Where two bands meet they are mixed in a checker pattern: the soft edge of wet paint.
   */
  wash(bands: string[], y0: number, y1: number) {
    this.begin(WASH);
    const count = bands.length;
    for (let y = y0; y < y1; y++) {
      const position = ((y - y0) / (y1 - y0)) * count;
      const band = Math.min(count - 1, Math.floor(position));
      const mixing = position - band > 0.72 && band < count - 1;
      for (let x = 0; x < W; x++) this.dot(x, y, bands[mixing && (x + y) % 2 === 0 ? band + 1 : band]);
    }
    return this;
  }

  /**
   * Small marks scattered over rows y0..y1, only on top of the given colours.
   * @param onto those colours (the list is asked about every point tried, and one outside the picture has no colour: null)
   */
  sprinkle(count: number, y0: number, y1: number, keys: string[], onto: Array<string|null>) {
    for (let i = 0; i < count; i++) {
      const x = Math.floor(this.random() * W);
      const y = y0 + Math.floor(this.random() * (y1 - y0 + 1));
      if (onto.includes(this.keyAt(x, y))) this.dot(x, y, keys[Math.floor(this.random() * keys.length)]);
    }
  }
}

const whole = (random: () => number, from: number, to: number) => from + Math.floor(random() * (to - from + 1));
const oneOf = <T>(random: () => number, list: T[]): T => list[Math.floor(random() * list.length)];

function shuffled<T>(random: () => number, list: T[]): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function birds(s: Sketch, count: number, y0: number, y1: number, key: string) {
  for (let i = 0; i < count; i++) {
    const x = whole(s.random, 2, W - 5);
    const y = whole(s.random, y0, y1);
    s.dot(x, y, key);
    s.dot(x + 1, y + 1, key);
    s.dot(x + 2, y, key);
  }
}

// ---------------------------------------------------------------------------------------------
// Motifs. Each paints a sketch and returns the title of the picture.
// ---------------------------------------------------------------------------------------------

function hills(s: Sketch, random: () => number) {
  const dusk = random() < 0.6;
  const horizon = 21;
  s.wash(dusk ? ['P', 'm', 'o', 'y'] : ['N', 'v', 'i', 'Y'], 0, horizon + 3);
  const sunX = whole(random, 8, 21);
  s.begin(SHAPE).disc(sunX, horizon - whole(random, 0, 3), 4, 'Y');
  s.disc(sunX, horizon - 2, 1.6, '7');
  const far = random() * 6;
  const near = random() * 6;
  s.begin(SHAPE).below(x => horizon - 2 - Math.sin(x * 0.32 + far) * 2.5, H - 1, dusk ? 'P' : 'G');
  s.begin(SHAPE).below(x => horizon + 3 - Math.sin(x * 0.21 + near) * 3, H - 1, dusk ? 'p' : 'g');
  s.begin(SHAPE).below(x => 29 - Math.sin(x * 0.45 + far) * 1.2, H - 1, dusk ? '1' : 'h');
  const treeX = whole(random, 4, 25);
  const treeY = Math.round(horizon + 3 - Math.sin(treeX * 0.21 + near) * 3);
  s.begin(DETAIL).box(treeX, treeY - 4, treeX, treeY, dusk ? '1' : 'b');
  s.disc(treeX, treeY - 6, 2.2, dusk ? '1' : 'G');
  s.begin(DETAIL);
  birds(s, whole(random, 2, 3), 3, 9, dusk ? '1' : '2');
  if (!dusk) s.sprinkle(10, 28, 32, ['Y', '7', 'M'], ['h']);
  return dusk ? 'ЗАКАТ НАД ХОЛМАМИ' : 'РАССВЕТ НАД ХОЛМАМИ';
}

function lake(s: Sketch, random: () => number) {
  const dawn = random() < 0.4;
  const horizon = 17;
  s.wash(dawn ? ['N', 'v', 'i'] : ['u', 'U', 'w'], 0, horizon);
  s.wash(dawn ? ['v', 'N', 'n'] : ['U', 'u', 'N'], horizon, H);
  const peaks = [];
  for (let x = whole(random, 3, 6); x < W - 2; x += whole(random, 8, 11)) peaks.push({ x, top: whole(random, 4, 8), half: whole(random, 7, 10) });
  for (const peak of peaks) {
    s.begin(SHAPE).peak(peak.x, peak.top, horizon - 1, peak.half, '5', '3');
    s.peak(peak.x, peak.top, peak.top + 3, 2.2, '7', '6');
  }
  s.begin(SHAPE).below(x => horizon - 1 - (Math.sin(x * 1.3) > 0.2 ? 1 : 0), horizon, 'g');
  for (let x = whole(random, 1, 3); x < W; x += whole(random, 4, 7)) s.begin(DETAIL).peak(x, horizon - 5, horizon - 1, 1.6, 'G', 'g');
  s.begin(DETAIL);
  for (const peak of peaks) {
    for (let y = horizon + 1; y < horizon + 8; y += 2) {
      const half = Math.max(1, Math.round(peak.half * (1 - (y - horizon) / 9) * 0.5));
      s.box(peak.x - half, y, peak.x + half, y, '4');
    }
  }
  for (let i = 0; i < 9; i++) {
    const x = whole(random, 0, W - 4);
    const y = whole(random, horizon + 2, H - 2);
    s.box(x, y, x + whole(random, 1, 3), y, 'w');
  }
  return dawn ? 'ОЗЕРО НА РАССВЕТЕ' : 'ГОРНОЕ ОЗЕРО';
}

function sailboat(s: Sketch, random: () => number) {
  const horizon = 19;
  s.wash(['u', 'U', 'w'], 0, horizon);
  s.wash(['u', 'N', 'n'], horizon, H);
  const sunLeft = random() < 0.5;
  s.begin(SHAPE).disc(sunLeft ? 5 : 24, 5, 3, 'Y');
  const cloudX = sunLeft ? whole(random, 16, 22) : whole(random, 5, 11);
  s.begin(SHAPE).disc(cloudX, 6, 2.4, '7');
  s.disc(cloudX + 3, 5, 2.8, '7');
  s.disc(cloudX + 6, 6, 2.2, '7');
  s.box(cloudX - 1, 8, cloudX + 7, 8, '6');
  const boat = whole(random, 11, 18);
  s.begin(SHAPE).box(boat - 5, 22, boat + 5, 22, 'c');
  s.box(boat - 4, 23, boat + 4, 23, 'b');
  s.box(boat - 3, 24, boat + 3, 24, 'a');
  s.begin(SHAPE).box(boat, 7, boat, 21, '1');
  const sail = oneOf(random, [['7', '6'], ['Y', 'y'], ['i', 'M']]);
  for (let y = 8; y <= 20; y++) {
    const reach = Math.round((y - 8) * 0.6) + 1;
    s.box(boat + 1, y, boat + reach, y, sail[0]);
    s.dot(boat + reach, y, sail[1]);
    if (y >= 12) s.box(boat - 1 - Math.round((y - 12) * 0.45), y, boat - 1, y, sail[1]);
  }
  s.begin(DETAIL).box(boat + 1, 6, boat + 2, 7, 'R');
  for (let y = 26; y < 30; y += 2) s.box(boat - 3 + (y % 4), y, boat + 2, y, '5');
  for (let i = 0; i < 10; i++) {
    const x = whole(random, 0, W - 4);
    const y = whole(random, horizon + 1, H - 1);
    if (Math.abs(x - boat) > 6 || y > 25) s.box(x, y, x + whole(random, 1, 3), y, 'U');
  }
  birds(s, 2, 10, 15, '1');
  return 'ПАРУС В МОРЕ';
}

function nightCity(s: Sketch, random: () => number) {
  s.wash(['0', 'n', 'n', 'N'], 0, H);
  const moonX = whole(random, 5, 24);
  const moonY = whole(random, 4, 8);
  s.begin(SHAPE).disc(moonX, moonY, 3.4, '6');
  if (random() < 0.7) s.disc(moonX + 2, moonY - 1, 2.8, 'n');
  const towers = [];
  for (let x = 0; x < W;) {
    const width = whole(random, 3, 6);
    const top = whole(random, 12, 23);
    const key = oneOf(random, ['1', '2', '1']);
    towers.push({ x, width, top });
    s.begin(SHAPE).box(x, top, x + width - 1, H - 1, key);
    if (random() < 0.3) s.box(x + (width >> 1), top - 3, x + (width >> 1), top - 1, key);
    x += width + (random() < 0.25 ? 1 : 0);
  }
  s.begin(SHAPE).box(0, 30, W - 1, H - 1, '0');
  s.begin(DETAIL);
  for (const tower of towers) {
    for (let y = tower.top + 2; y < 29; y += 2) {
      for (let x = tower.x + 1; x < tower.x + tower.width - 1; x += 2) {
        if (random() < 0.45) s.dot(x, y, random() < 0.8 ? 'Y' : 'o');
      }
    }
  }
  s.sprinkle(26, 0, 11, ['7', '5', '7'], ['0', 'n']);
  for (let x = 2; x < W; x += 7) s.dot(x, 31, 'y');
  return 'НОЧНОЙ ГОРОД';
}

function loneTree(s: Sketch, random: () => number) {
  const horizon = 21;
  const season = oneOf(random, [
    { title: 'ДЕРЕВО В ПОЛЕ', crown: ['G', 'h', 'g'], field: ['h', 'G', 'G', 'g'] },
    { title: 'ДЕРЕВО В ПОЛЕ', crown: ['G', 'H', 'g'], field: ['H', 'h', 'G', 'g'] },
    { title: 'ОСЕННЕЕ ДЕРЕВО', crown: ['o', 'y', 'r'], field: ['e', 'd', 'c', 'b'] },
    { title: 'ЦВЕТУЩЕЕ ДЕРЕВО', crown: ['M', 'i', 'm'], field: ['H', 'h', 'G', 'g'] },
  ]);
  s.wash(['u', 'U', 'w'], 0, horizon);
  s.wash(season.field, horizon, H);
  const tree = whole(random, 11, 18);
  s.begin(SHAPE).disc(tree < 15 ? 25 : 4, 5, 3, 'Y');
  const far = random() * 6;
  s.begin(SHAPE).below(x => horizon - 1 - Math.sin(x * 0.25 + far) * 1.5, horizon, season.field[2]);
  s.begin(SHAPE).ellipse(tree + 3, 27, 7, 1.3, season.field[3]);
  s.begin(SHAPE).box(tree - 1, 16, tree + 1, 26, 'b');
  s.box(tree - 1, 16, tree - 1, 26, 'c');
  const [base, light, dark] = season.crown;
  s.begin(SHAPE);
  for (const [dx, dy, r] of [[0, 11, 6.5], [-5, 14, 4], [5, 14, 4], [-1, 6, 4], [3, 8, 3.5]]) s.disc(tree + dx, dy, r, base);
  s.begin(SHAPE);
  for (const [dx, dy, r] of [[-2, 9, 3], [-6, 13, 2], [-2, 5, 2]]) s.disc(tree + dx, dy, r, light);
  for (const [dx, dy, r] of [[4, 15, 2.6], [2, 12, 2], [6, 16, 1.6]]) s.disc(tree + dx, dy, r, dark);
  s.begin(DETAIL);
  s.sprinkle(14, 23, 32, ['Y', '7', 'R', 'M'], season.field.slice(0, 3));
  birds(s, 2, 2, 7, '1');
  return season.title;
}

function cactus(s: Sketch, random: () => number) {
  const dusk = random() < 0.35;
  const horizon = 22;
  s.wash(dusk ? ['P', 'M', 'o'] : ['o', 'y', 'Y'], 0, horizon);
  s.wash(['e', 'd', 'c'], horizon, H);
  s.begin(SHAPE).disc(whole(random, 4, 25), whole(random, 5, 9), 4.6, 'Y');
  const mesa = whole(random, 0, 14);
  s.begin(SHAPE).box(mesa, horizon - 4, mesa + whole(random, 8, 13), horizon - 1, dusk ? 'q' : 'r');
  s.box(mesa + 2, horizon - 6, mesa + 6, horizon - 5, dusk ? 'q' : 'r');
  const dune = random() * 6;
  s.begin(SHAPE).below(x => horizon + 2 + Math.sin(x * 0.22 + dune) * 2, horizon + 5, 'f');
  const stem = whole(random, 10, 19);
  s.begin(SHAPE).box(stem - 2, 10, stem + 2, 27, 'G');
  s.disc(stem, 10, 2.4, 'G');
  s.box(stem - 7, 14, stem - 5, 19, 'G');
  s.box(stem - 5, 18, stem - 3, 20, 'G');
  s.box(stem + 5, 11, stem + 7, 17, 'G');
  s.box(stem + 3, 15, stem + 5, 17, 'G');
  s.begin(DETAIL).box(stem - 1, 9, stem - 1, 27, 'h');
  s.box(stem + 2, 11, stem + 2, 27, 'g');
  s.box(stem - 7, 14, stem - 7, 18, 'h');
  s.box(stem + 7, 12, stem + 7, 17, 'g');
  s.box(stem - 1, 7, stem, 8, 'M');
  s.begin(DETAIL).ellipse(stem + 3, 28, 6, 1, 'b');
  for (let i = 0; i < 5; i++) {
    const x = whole(random, 1, W - 3);
    if (Math.abs(x - stem) > 5) s.box(x, 30 + (i % 2), x + 1, 30 + (i % 2), oneOf(random, ['b', 'c', '3']));
  }
  return 'КАКТУС В ПУСТЫНЕ';
}

function stillLife(s: Sketch, random: () => number) {
  const wall = oneOf(random, [['t', 'T'], ['p', 'P'], ['q', 'r'], ['n', 'N'], ['a', 'b']]);
  const table = 22;
  s.wash(wall, 0, table);
  s.wash(['d', 'c', 'b'], table, H);
  s.begin(SHAPE).box(0, table, W - 1, table, 'e');
  const vase = whole(random, 8, 12);
  // the vase must stand out from the wall behind it
  const glaze = oneOf(random, [['N', 'u', 'n'], ['5', '7', '3'], ['m', 'M', 'p'], ['T', 'k', 't'], ['y', 'Y', 'o']].filter(colours => !wall.includes(colours[0]) && !wall.includes(colours[2])));
  s.begin(SHAPE).ellipse(vase + 1, 25, 6, 1.3, 'a');
  s.ellipse(vase + 12, 25, 6, 1.2, 'a');
  s.begin(SHAPE);
  for (const [dx, dy] of [[-4, 4], [0, 2], [4, 5], [-2, 7], [3, 8]]) s.line(vase, 11, vase + dx, dy + 2, 'G');
  s.begin(SHAPE).ellipse(vase, 19, 4, 5, glaze[0]);
  s.box(vase - 1, 11, vase + 1, 14, glaze[0]);
  s.box(vase - 2, 10, vase + 2, 10, glaze[1]);
  s.box(vase - 3, 16, vase - 3, 21, glaze[1]);
  s.box(vase + 3, 17, vase + 3, 22, glaze[2]);
  const blossoms = ['R', 'Y', 'M', 'v', '7', 'o'];
  s.begin(SHAPE);
  for (const [dx, dy] of [[-4, 4], [0, 2], [4, 5], [-2, 7], [3, 8]]) s.disc(vase + dx, dy, 1.8, oneOf(random, blossoms));
  s.begin(SHAPE).disc(vase + 10, 21, 3, 'R');
  s.disc(vase + 15, 22, 2.4, 'o');
  s.begin(DETAIL);
  for (const [dx, dy] of [[-4, 4], [0, 2], [4, 5], [-2, 7], [3, 8]]) s.dot(vase + dx, dy, 'y');
  s.dot(vase + 9, 20, 'i');
  s.box(vase + 12, 22, vase + 12, 23, 'q');
  s.dot(vase + 10, 17, '0');
  s.dot(vase + 14, 21, 'y');
  s.dot(vase - 2, 17, '7');
  return 'НАТЮРМОРТ С ВАЗОЙ';
}

function cat(s: Sketch, random: () => number) {
  const [base, light, dark] = oneOf(random, [['o', 'y', 'c'], ['4', '5', '2'], ['2', '3', '1'], ['e', 'f', 'c'], ['6', '7', '4']]);
  const iris = oneOf(random, ['Y', 'h', 'k']);
  s.wash(oneOf(random, [['p', 'P'], ['t', 'T'], ['n', 'u'], ['q', 'r'], ['g', 'G']]), 0, H);
  s.begin(SHAPE).ellipse(15, 35, 12, 10, base);
  s.begin(SHAPE).peak(8, 3, 12, 4.2, base, base);
  s.peak(22, 3, 12, 4.2, base, dark);
  s.begin(SHAPE).disc(15, 16, 9, base);
  s.begin(SHAPE).peak(8, 6, 11, 2, 'M', 'M');
  s.peak(22, 6, 11, 2, 'M', 'M');
  s.ellipse(15, 21, 4.4, 3, light);
  s.begin(DETAIL).ellipse(11, 15, 2, 2, iris);
  s.ellipse(19, 15, 2, 2, iris);
  s.box(11, 14, 11, 16, '0');
  s.box(19, 14, 19, 16, '0');
  s.box(14, 19, 15, 19, 'M');
  s.dot(14, 21, '0');
  s.dot(16, 21, '0');
  s.dot(15, 20, '0');
  s.begin(DETAIL).box(8, 27, 22, 28, 'R');
  s.box(14, 28, 15, 29, 'Y');
  const whisker = base === '6' ? '2' : '7';
  s.begin(DETAIL);
  for (const side of [-1, 1]) {
    s.line(15 + side * 5, 20, 15 + side * 12, 19, whisker);
    s.line(15 + side * 5, 22, 15 + side * 12, 23, whisker);
  }
  if (random() < 0.6) for (const x of [12, 15, 18]) s.box(x, 8, x, 10, dark);
  return 'ПОРТРЕТ КОТА';
}

function lighthouse(s: Sketch, random: () => number) {
  const night = random() < 0.5;
  const horizon = 22;
  s.wash(night ? ['0', 'n', 'n', 'N'] : ['n', 'N', 'P', 'm'], 0, horizon);
  s.wash(['N', 'n', '0'], horizon, H);
  const tower = whole(random, 19, 23);
  s.begin(SHAPE).below(x => (x < tower - 9 ? H : 27 - Math.min(6, (x - (tower - 9)) * 0.8)), H - 1, 'b');
  s.begin(SHAPE);
  for (let y = 6; y <= 21; y++) {
    const half = 1.5 + (y - 6) / 15;
    const stripe = (y >= 9 && y <= 11) || (y >= 15 && y <= 17);
    for (let x = Math.ceil(tower - half); x <= Math.floor(tower + half); x++) s.dot(x, y, stripe ? (x > tower ? 'q' : 'R') : x > tower ? '5' : '7');
  }
  s.box(tower - 2, 3, tower + 2, 5, '1');
  s.peak(tower, 1, 2, 2, 'R', 'q');
  s.begin(DETAIL).box(tower - 1, 4, tower + 1, 4, 'Y');
  for (let x = tower - 3; x >= 0; x--) {
    const half = Math.round((tower - 3 - x) * 0.2);
    for (let y = 4 - half; y <= 4 + half; y++) if ((x + y) % 2 === 0) s.dot(x, y, 'Y');
  }
  s.begin(DETAIL);
  s.sprinkle(night ? 16 : 6, 0, 12, ['7', '5'], ['0', 'n', 'N']);
  for (let x = tower - 9; x < W; x += 3) s.dot(x, Math.round(27 - Math.min(6, (x - (tower - 9)) * 0.8)), 'c');
  for (let i = 0; i < 8; i++) {
    const x = whole(random, 0, tower - 8);
    const y = whole(random, horizon + 1, H - 2);
    s.box(x, y, x + whole(random, 1, 3), y, i % 3 ? 'u' : '6');
  }
  return 'МАЯК НА СКАЛЕ';
}

function shapes(s: Sketch, random: () => number) {
  s.wash(oneOf(random, [['f', 'e'], ['w', 'U'], ['i', 'V'], ['6', '5'], ['Y', 'y']]), 0, H);
  const paints = shuffled(random, ['R', 'u', 'y', 'G', 'P', 'o', 'T', 'M', '1']);
  const count = whole(random, 5, 7);
  for (let i = 0; i < count; i++) {
    const x = whole(random, 5, W - 6);
    const y = whole(random, 5, H - 6);
    const key = paints[i % paints.length];
    s.begin(SHAPE);
    if (i % 3 === 0) s.disc(x, y, whole(random, 3, 6), key);
    else if (i % 3 === 1) s.peak(x, y - whole(random, 3, 6), y + whole(random, 3, 5), whole(random, 4, 7), key, key);
    else s.box(x - whole(random, 2, 5), y - whole(random, 2, 4), x + whole(random, 2, 5), y + whole(random, 2, 4), key);
  }
  const ringX = whole(random, 8, 21);
  const ringY = whole(random, 8, 24);
  s.begin(SHAPE).disc(ringX, ringY, 4, '7');
  s.disc(ringX, ringY, 2.2, paints[count % paints.length]);
  s.begin(DETAIL);
  for (let i = 0; i < 3; i++) s.line(whole(random, 0, 8), whole(random, 2, H - 3), whole(random, 20, W - 1), whole(random, 2, H - 3), '0');
  s.sprinkle(8, 2, H - 3, ['0', '7'], paints);
  return 'КРУГИ И ТРЕУГОЛЬНИКИ';
}

function robot(s: Sketch, random: () => number) {
  const [metal, shine, shadow] = oneOf(random, [['5', '6', '4'], ['U', 'w', 'u'], ['e', 'f', 'd'], ['H', '7', 'h'], ['i', '7', 'M']]);
  const lamp = oneOf(random, ['k', 'Y', 'R', 'h']);
  s.wash(oneOf(random, [['T', 'k'], ['u', 'U'], ['P', 'v'], ['o', 'y'], ['n', 'N']]), 0, H);
  s.begin(SHAPE).box(4, 27, 25, H - 1, shadow);
  s.box(4, 27, 25, 27, metal);
  s.box(13, 24, 16, 26, '3');
  s.begin(SHAPE).box(7, 8, 22, 23, metal);
  s.box(7, 8, 7, 23, shine);
  s.box(7, 8, 22, 8, shine);
  s.box(22, 9, 22, 23, shadow);
  s.box(8, 23, 22, 23, shadow);
  s.begin(SHAPE).box(5, 13, 6, 18, '3');
  s.box(23, 13, 24, 18, '3');
  s.box(15, 4, 15, 7, '2');
  s.disc(15, 3, 1.5, 'R');
  s.begin(SHAPE).box(9, 11, 20, 15, '1');
  s.box(11, 18, 18, 20, '2');
  s.begin(DETAIL).box(11, 12, 12, 14, lamp);
  s.box(17, 12, 18, 14, lamp);
  s.dot(11, 12, '7');
  s.dot(17, 12, '7');
  for (let x = 12; x <= 17; x += 2) s.box(x, 18, x, 20, shine);
  for (const [x, y] of [[9, 9], [20, 9], [9, 22], [20, 22]]) s.dot(x, y, '3');
  s.box(8, 29, 9, 30, 'Y');
  s.box(11, 29, 12, 30, 'R');
  s.box(19, 29, 21, 29, '2');
  s.box(19, 31, 21, 31, '2');
  return 'ПОРТРЕТ РОБОТА';
}

function meadow(s: Sketch, random: () => number) {
  const horizon = 14;
  s.wash(['U', 'w'], 0, horizon);
  s.wash(['h', 'G', 'G', 'g'], horizon, H);
  const far = random() * 6;
  s.begin(SHAPE).below(x => horizon - 1 - (Math.sin(x * 0.9 + far) > 0 ? 1 : 0), horizon, 'g');
  s.begin(SHAPE).disc(whole(random, 4, 25), 4, 3, 'Y');
  const blossoms = ['R', 'M', 'Y', 'v', '7', 'o'];
  for (let x = whole(random, 3, 5); x < W - 2; x += whole(random, 5, 7)) {
    const top = whole(random, 16, 23);
    const radius = oneOf(random, [2.4, 2.8, 3.2]);
    s.begin(SHAPE).box(x, top, x, H - 1, 'g');
    s.box(x + 1, top + 5, x + 2, top + 5, 'G');
    s.box(x - 2, top + 8, x - 1, top + 8, 'G');
    s.disc(x, top, radius, oneOf(random, blossoms));
    s.begin(DETAIL).disc(x, top, 1, random() < 0.5 ? 'y' : 'a');
  }
  s.begin(DETAIL);
  s.sprinkle(16, 18, H - 1, ['7', 'Y', 'M', 'i'], ['h', 'G']);
  for (let i = 0; i < 9; i++) {
    const x = whole(random, 0, W - 1);
    s.box(x, H - whole(random, 2, 4), x, H - 1, 'H');
  }
  const flutter = whole(random, 3, W - 4);
  s.dot(flutter, 9, 'M');
  s.dot(flutter + 2, 9, 'M');
  s.dot(flutter + 1, 10, '1');
  return 'ЦВЕТЫ НА ЛУГУ';
}

const MOTIFS = [hills, lake, sailboat, nightCity, loneTree, cactus, stillLife, cat, lighthouse, shapes, robot, meadow];

// ---------------------------------------------------------------------------------------------
// The order of the work
// ---------------------------------------------------------------------------------------------

/**
 * In which order the pixels are laid down.
 *   wash    – broad strokes three pixels tall and a third of the canvas long, roughly from the top
 *             down, but with neighbouring strokes overtaking each other, alternately left and right;
 *   shapes  – one after another, each filled in short rows going back and forth;
 *   details – last, one after another.
 */
function strokeOrder(sketch: Sketch) {
  const random = sketch.random;
  const bands = Math.ceil(H / 3);
  const strokes = Array.from({ length: bands }, (_, band) => {
    const first = whole(random, 7, 12);
    const second = whole(random, 17, 23);
    return [[0, first], [first, second], [second, W]].map(([x0, x1], i) => ({
      x0, x1,
      turn: band + random() * 1.9 - 0.4,
      leftToRight: (band + i) % 2 === 0,
    }));
  });

  const moment = new Float64Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const index = y * W + x;
      const stage = sketch.stage[index];
      if (stage === WASH) {
        // (one of them it is: the three strokes of a band lie end to end across the whole canvas)
        const stroke = strokes[Math.floor(y / 3)].find(candidate => x >= candidate.x0 && x < candidate.x1)!;
        const along = stroke.leftToRight ? x - stroke.x0 : stroke.x1 - 1 - x;
        moment[index] = stroke.turn * 100 + along * 3 + (y % 3);
      } else if (stage === SHAPE) {
        const row = Math.floor(y / 2);
        const along = row % 2 ? W - 1 - x : x;
        moment[index] = 1e6 + sketch.part[index] * 4000 + row * 64 + along * 2 + (y % 2);
      } else {
        moment[index] = 1e9 + sketch.part[index] * 4000 + y * W + x;
      }
    }
  }
  return Array.from({ length: W * H }, (_, index) => index).sort((a, b) => moment[a] - moment[b]);
}

/** seed -> the picture composed from it, for the pictures asked for lately */
const composed: Map<number, ReturnType<typeof composePainting>> = new Map();

/**
 * Composes the picture of a seed. Pure and deterministic.
 * @param seed 32-bit unsigned integer
 * @returns the title (Russian capitals), 33 rows of
 *          30 palette keys, and every pixel index (y * 30 + x) once, in the order of painting
 */
export function composePainting(seed: number): {title: string, rows: string[], order: number[]} {
  const key = seed >>> 0;
  let picture = composed.get(key);
  if (!picture) {
    const random = seededRandom(key);
    const motif = MOTIFS[Math.floor(random() * MOTIFS.length)];
    const sketch = new Sketch(random);
    const title = motif(sketch, random);
    picture = { title, rows: sketch.keys.map(row => row.join('')), order: strokeOrder(sketch) };
    if (composed.size > 64) composed.clear();
    composed.set(key, picture);
  }
  return picture;
}

// ---------------------------------------------------------------------------------------------
// Sprites
// ---------------------------------------------------------------------------------------------

/**
 * Primed canvas: white, with a few off-white flecks so that it does not look like a hole.
 * rows of palette keys, one a pixel
 */
const BARE: string[][] = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => ((x * 7 + y * 13) % 23 === 0 ? '6' : '7')));

/** "seed:step of the work" -> the picture at that step, for the ones asked for lately */
const sprites: Map<string, ReturnType<typeof paintingAt>> = new Map();

/**
 * The picture of a seed at a moment of the work.
 * @param progress 0 (bare canvas) .. 1 (finished)
 * @returns the picture at full size (30x33)
 *          and as it shows on the easel in the town (10x11)
 */
export function paintingAt(seed: number, progress: number): {large: Sprite, easel: Sprite, title: string} {
  const level = Math.round(Math.min(1, Math.max(0, progress)) * PAINTING.steps);
  const key = `${seed >>> 0}:${level}`;
  let state = sprites.get(key);
  if (!state) {
    const { title, rows, order } = composePainting(seed);
    const cells = BARE.map(row => [...row]);
    const painted = Math.round((order.length * level) / PAINTING.steps);
    for (let i = 0; i < painted; i++) {
      const x = order[i] % W;
      const y = (order[i] - x) / W;
      cells[y][x] = rows[y][x];
    }
    // the easel in the town is a third of the size: it shows the middle pixel of every 3x3 block
    const small = Array.from({ length: PAINTING.easelH }, (_, y) => Array.from({ length: PAINTING.easelW }, (_, x) => cells[y * 3 + 1][x * 3 + 1]).join(''));
    state = { title, large: art(`painting:${key}`, cells.map(row => row.join(''))), easel: art(`easel:${key}`, small) };
    if (sprites.size > 200) sprites.clear();
    sprites.set(key, state);
  }
  return state;
}
