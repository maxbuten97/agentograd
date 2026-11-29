// The two machines the town is shown on: their colours (gfx/palette.ts), how they finish flat art
// (gfx/finish.ts) and what they say they can do (gfx/machines.ts). All pure: no browser needed.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';

let palette: typeof import('../public/js/gfx/palette.ts');
let finish: typeof import('../public/js/gfx/finish.ts');
let machines: typeof import('../public/js/gfx/machines.ts');

before(async () => {
  [palette, finish, machines] = await Promise.all([import('../public/js/gfx/palette.ts'), import('../public/js/gfx/finish.ts'), import('../public/js/gfx/machines.ts')]);
});

/** RGBA pixel data from rows of [r, g, b] (or null for a clear pixel). */
function pixels(rows: number[][][] | (number[] | null)[][]) {
  const data = new Uint8ClampedArray(rows.length * rows[0].length * 4);
  rows.flat().forEach((color, i) => {
    if (color) data.set([...color, 255], i * 4);
  });
  return data;
}

const pixelAt = (data: Uint8ClampedArray<ArrayBuffer>, width: number, x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
const onGrid = (value: number) => palette.LEVELS.includes(value);

// ---------------------------------------------------------------------------------------------

test('machineOf knows the machines and falls back to the 16-bit one', () => {
  assert.equal(machines.machineOf('dendy').id, 'dendy');
  assert.equal(machines.machineOf('sega').id, 'sega');
  for (const odd of [undefined, null, '', 'constructor', '__proto__', 'snes']) assert.equal(machines.machineOf(odd!).id, 'sega', String(odd));
});

test('the machines differ in what they may paint, not only in colours', () => {
  const { sega, dendy } = machines.MACHINES;
  assert.equal(sega.dithers, true);
  assert.equal(dendy.dithers, false);
  assert.ok(sega.surfaces.tones > dendy.surfaces.tones);
  assert.equal(dendy.surfaces.softLines, null);
  assert.notEqual(sega.sky, dendy.sky);
  assert.notEqual(sega.skin, dendy.skin);
  for (const ability of ['rooms', 'shadows', 'sunbeams', 'halos'] as const) {
    assert.equal(sega.light[ability], true, ability);
    assert.equal(dendy.light[ability], false, ability);
  }
});

// ---------------------------------------------------------------------------------------------

test('16-bit colours: what is on the grid passes unchanged, wherever the pattern is anchored', () => {
  const quantize = palette.quantizerFor('grid512');
  const row = palette.LEVELS.map(level => [level, 255 - level === 0 ? 0 : palette.LEVELS[7 - palette.LEVELS.indexOf(level)], level]);
  for (const [phaseX, phaseY] of [[0, 0], [1, 0], [0, 1], [-3, 7], [1001, -205]]) {
    const data = pixels([row, row, row]);
    const before = [...data];
    quantize(data, row.length, phaseX, phaseY);
    assert.deepEqual([...data], before, `phase ${phaseX},${phaseY}`);
  }
});

test('16-bit colours: a value between two levels becomes a pattern of exactly those two', () => {
  const quantize = palette.quantizerFor('grid512');
  const [low, high] = [palette.LEVELS[3], palette.LEVELS[4]];
  const share = (value: number) => {
    const data = pixels(Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => [value, value, value])));
    quantize(data, 4);
    const seen = [];
    for (let i = 0; i < data.length; i += 4) seen.push(data[i]);
    assert.ok(seen.every(v => v === low || v === high), `${value} gave ${[...new Set(seen)]}`);
    return seen.filter(v => v === high).length / seen.length;
  };
  const span = high - low;
  assert.equal(share(Math.round(low + span * 0.5)), 0.5, 'halfway is a checker');
  assert.equal(share(Math.round(low + span * 0.25)), 0.25);
  assert.equal(share(Math.round(low + span * 0.75)), 0.75);
  assert.equal(share(low + 2), 0, 'next to a level is that level');
  assert.equal(share(high - 2), 1);
});

test('16-bit colours: the pattern is anchored by the phase, so a piece of a picture matches the whole', () => {
  const quantize = palette.quantizerFor('grid512');
  const width = 9;
  const height = 6;
  const value = (x: number, y: number) => (x * 23 + y * 37) % 256;
  const whole = pixels(Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => [value(x, y), value(x + 1, y), value(x, y + 1)])));
  quantize(whole, width, 0, 0);
  for (const [left, top] of [[1, 0], [0, 1], [3, 2], [4, 3]]) {
    const w = width - left;
    const h = height - top;
    const piece = pixels(Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => [value(x + left, y + top), value(x + left + 1, y + top), value(x + left, y + top + 1)])));
    quantize(piece, w, left, top);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) assert.deepEqual(pixelAt(piece, w, x, y), pixelAt(whole, width, x + left, y + top), `piece at ${left},${top}: pixel ${x},${y}`);
    }
  }
});

test('16-bit colours: transparency is left alone', () => {
  const quantize = palette.quantizerFor('grid512');
  const data = new Uint8ClampedArray([10, 20, 30, 0, 200, 100, 50, 128]);
  quantize(data, 2);
  assert.equal(data[3], 0);
  assert.equal(data[7], 128);
});

test('8-bit colours: every pixel becomes one of few fixed colours, and no pattern appears', () => {
  const quantize = palette.quantizerFor('nes');
  const ramp = Array.from({ length: 64 }, (_, i) => [i * 4, 255 - i * 4, (i * 9) % 256]);
  const data = pixels([ramp, ramp]);
  quantize(data, ramp.length, 5, 3);
  const colors = new Set();
  for (let x = 0; x < ramp.length; x++) {
    assert.deepEqual(pixelAt(data, ramp.length, x, 0), pixelAt(data, ramp.length, x, 1), 'both rows alike: the phase means nothing here');
    colors.add(pixelAt(data, ramp.length, x, 0).join());
  }
  assert.ok(colors.size <= 55, `${colors.size} colours`);
  const flat = pixels([Array.from({ length: 8 }, () => [130, 130, 130])]);
  quantize(flat, 8);
  assert.equal(new Set(Array.from({ length: 8 }, (_, x) => pixelAt(flat, 8, x, 0).join())).size, 1);
});

// ---------------------------------------------------------------------------------------------

const BLACK = [0, 0, 0];
const WALL = [146, 182, 219];
const WOOD = [182, 109, 36];
const SEGA = () => machines.MACHINES.sega.surfaces;

/** A wooden box with a black outline on a wall: 7 wide, 7 tall, inside a 9x9 picture. */
function boxOnWall() {
  const rows = Array.from({ length: 9 }, (_, y) => Array.from({ length: 9 }, (_, x) => {
    const inBox = x >= 1 && x <= 7 && y >= 1 && y <= 7;
    if (!inBox) return WALL;
    return x === 1 || x === 7 || y === 1 || y === 7 ? BLACK : WOOD;
  }));
  return pixels(rows);
}

test('the 8-bit machine leaves flat art exactly as it is drawn', () => {
  const data = boxOnWall();
  const before = [...data];
  finish.finishPixels(data, 9, 9, machines.MACHINES.dendy.surfaces);
  assert.deepEqual([...data], before);
});

test('the 16-bit machine turns a black outline into a dark shade of what it surrounds', () => {
  const data = boxOnWall();
  finish.finishPixels(data, 9, 9, SEGA());
  const line = pixelAt(data, 9, 4, 1);
  assert.notDeepEqual(line, BLACK);
  assert.ok(line.every(onGrid), `outline ${line} is on the colour grid`);
  const brightness = (color: number[]) => color[0] + color[1] + color[2];
  assert.ok(brightness(line) < brightness(WOOD) && brightness(line) < brightness(WALL), 'darker than both neighbours');
});

test('an outline on the silhouette stays darker than a line inside the shape', () => {
  // a shape standing in nothing, with a line across its middle
  const rows = Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) => {
    if (x === 0 || x === 6 || y === 0 || y === 6) return null;
    if (x === 1 || x === 5 || y === 1 || y === 5 || y === 3) return BLACK;
    return WOOD;
  }));
  const data = pixels(rows);
  finish.finishPixels(data, 7, 7, { ...SEGA(), bevel: false });
  const outer = pixelAt(data, 7, 3, 1);
  const inner = pixelAt(data, 7, 3, 3);
  assert.ok(outer[0] < inner[0], `outer ${outer} against inner ${inner}`);
  assert.equal(data[3], 0, 'what was clear stays clear');
});

test('a black mass keeps its black heart: only its rim is shaded', () => {
  const rows = Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) => (x === 0 || x === 6 || y === 0 || y === 6 ? WALL : BLACK)));
  const data = pixels(rows);
  finish.finishPixels(data, 7, 7, SEGA());
  assert.deepEqual(pixelAt(data, 7, 3, 3), BLACK);
  assert.notDeepEqual(pixelAt(data, 7, 1, 3), BLACK);
});

test('light from above: the first row under an outline is lighter, the last row above one is darker', () => {
  const data = boxOnWall();
  finish.finishPixels(data, 9, 9, { softLines: null, bevel: true });
  const top = pixelAt(data, 9, 4, 2);
  const middle = pixelAt(data, 9, 4, 4);
  const bottom = pixelAt(data, 9, 4, 6);
  assert.deepEqual(middle, WOOD);
  assert.ok(top[0] > WOOD[0] && top[1] > WOOD[1], `top ${top}`);
  assert.ok(bottom[0] < WOOD[0] && bottom[1] < WOOD[1], `bottom ${bottom}`);
  for (const color of [top, bottom]) assert.ok(color.every(onGrid), `${color} is on the colour grid`);
});

test('a surface too thin for volume is left alone', () => {
  // two rows of wood between two outlines
  const rows = [[WALL, WALL, WALL], [BLACK, BLACK, BLACK], [WOOD, WOOD, WOOD], [WOOD, WOOD, WOOD], [BLACK, BLACK, BLACK], [WALL, WALL, WALL]];
  const data = pixels(rows);
  finish.finishPixels(data, 3, 6, { softLines: null, bevel: true });
  assert.deepEqual(pixelAt(data, 3, 1, 2), WOOD);
  assert.deepEqual(pixelAt(data, 3, 1, 3), WOOD);
});
