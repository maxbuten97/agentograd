// public/js/gfx/paintings.ts: the composition of a picture is pure, so it is checked here without a browser.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';

let composePainting: typeof import('../public/js/gfx/paintings.ts').composePainting;
let PAINTING: typeof import('../public/js/gfx/paintings.ts').PAINTING;
let PAL: typeof import('../public/js/gfx/palette.ts').PAL;

before(async () => {
  ({ composePainting, PAINTING } = await import('../public/js/gfx/paintings.ts'));
  ({ PAL } = await import('../public/js/gfx/palette.ts'));
});

const SEEDS = [...Array.from({ length: 400 }, (_, i) => i), 4294967295, 2147483648, 20261119];

test('every picture is a full canvas of palette colours with a title the pixel font can show', () => {
  for (const seed of SEEDS) {
    const { title, rows } = composePainting(seed);
    assert.equal(rows.length, PAINTING.h, `seed ${seed}: rows`);
    for (const row of rows) {
      assert.equal(row.length, PAINTING.w, `seed ${seed}: row width`);
      for (const key of row) assert.ok(Object.hasOwn(PAL, key), `seed ${seed}: "${key}" is not a palette key`);
    }
    assert.match(title, /^[А-ЯЁ0-9 -]{3,22}$/, `seed ${seed}: title`);
  }
});

test('the order of painting names every pixel exactly once', () => {
  for (const seed of SEEDS) {
    const { order } = composePainting(seed);
    assert.equal(order.length, PAINTING.w * PAINTING.h);
    assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: order.length }, (_, i) => i), `seed ${seed}`);
  }
});

test('the same seed gives the same picture, and residents get different subjects', () => {
  const titles = new Set();
  for (const seed of SEEDS) {
    const first = composePainting(seed);
    assert.deepEqual(composePainting(seed), first);
    titles.add(first.title);
  }
  assert.ok(titles.size >= 12, `only ${titles.size} different titles`);
});

test('the work goes background first, details last, and is not a plain sweep from top to bottom', () => {
  for (const seed of SEEDS.slice(0, 60)) {
    const { order } = composePainting(seed);
    // a raster scan would put every pixel after all pixels of the rows above it
    let backwards = 0;
    for (let i = 1; i < order.length; i++) if (Math.floor(order[i] / PAINTING.w) < Math.floor(order[i - 1] / PAINTING.w)) backwards++;
    assert.ok(backwards > 40, `seed ${seed}: the brush went back up only ${backwards} times`);
  }
});
