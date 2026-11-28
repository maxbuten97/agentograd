/**
 * What the weather looks like in the air: rain and snow, the mist of a fog, lightning.
 * (What it does to the sky is in gfx/sky.ts, to the town in world/scenery.ts.)
 *
 * Nothing here is remembered between frames: where a drop is follows from the time alone.
 * How it is drawn depends on the machine (gfx/machines.ts):
 *   16-bit  two planes of rain, the far one behind the town and the near one in front of it,
 *           splashes on the street, a soft haze for fog, lightning with a glow;
 *   8-bit   one plane of plain dashes that move in steps, fog as drifting meshes, lightning as a white screen.
 */

import { makeCanvas, ctxOf, noise } from '../gfx/pixels.ts';
import type { Air } from '../sim/weather.ts';
import type { Machine } from '../gfx/machines.ts';

const wrap = (value: number, period: number) => ((value % period) + period) % period;

/**
 * A plane of what falls: how fast the town passes behind it (1 is the town's own plane), how fast
 * and how long its drops are, and how many there are per 100 square pixels at the lightest force.
 */
const RAIN = {
  far: { parallax: 0.55, speed: 170, length: 3, density: 0.09, color: 'rgba(190, 208, 240, 0.45)' },
  near: { parallax: 1.15, speed: 280, length: 6, density: 0.11, color: 'rgba(214, 228, 255, 0.8)' },
  flat: { parallax: 1, speed: 240, length: 4, density: 0.1, color: '#a4e4fc' },
};
const SNOW = {
  far: { parallax: 0.55, speed: 18, sway: 5, density: 0.11, big: 0, color: 'rgba(255, 255, 255, 0.65)' },
  near: { parallax: 1.15, speed: 34, sway: 9, density: 0.13, big: 0.45, color: '#ffffff' },
  flat: { parallax: 1, speed: 26, sway: 6, density: 0.14, big: 0.3, color: '#fcfcfc' },
};

/** How far sideways a drop goes for every pixel it falls, in the hardest wind. */
const SLANT = 0.9;
/** How fast the hardest wind carries snow sideways, pixels a second. */
const DRIFT = 40;

interface FallView {
  /** of the view */
  width: number;
  /** how far down the fall reaches, from the top of the view */
  height: number;
  /** world x of the left edge */
  camX: number;
  /** seconds */
  time: number;
  /** how far the wind has carried what drifts in it, in seconds of the hardest wind (Director.windRun) */
  drift: number;
}

/**
 * The most drops or flakes one plane draws. On an ordinary view the densities below stay under it;
 * on a view of many thousands of pixels each way the fall thins out instead of costing a frame.
 */
const MOST = 1500;

/**
 * @param plane one of RAIN. (Its type, `typeof RAIN.far`, is not said, nor is that of the plane of `snow`:
 *        with them, the call in `drawFall` does not pass the compiler, which cannot know that the table
 *        and the painter picked there by the same question go together.)
 * @param stepped the drops move in steps, all at one speed: how an 8-bit machine shows them
 */
function rain(ctx: CanvasRenderingContext2D, { width, height, camX, time }: FallView, air: Air, plane, stepped: boolean) {
  const slant = air.wind * SLANT;
  // a slanting drop enters the view from the windward side: there the field begins that much earlier
  const reach = Math.abs(slant) * height;
  const span = width + reach;
  const fall = height + plane.length;
  const count = Math.min(MOST, Math.round((plane.density * air.force * span * height) / 100));
  const shift = camX * plane.parallax;
  ctx.fillStyle = plane.color;
  for (let i = 0; i < count; i++) {
    const speed = plane.speed * (stepped ? 1 : 0.8 + 0.4 * noise(i, 1, plane.length));
    let y = ((noise(i, 2, plane.length) * fall + time * speed) % fall) - plane.length;
    if (stepped) y = Math.floor(y / 4) * 4;
    const x = wrap(noise(i, 3, plane.length) * span - shift, span) - (slant > 0 ? reach : 0) + slant * y;
    const top = Math.round(y);
    // (a drop ends where the fall does: nothing is drawn below it)
    const length = Math.min(plane.length, height - top);
    if (Math.abs(slant) < 0.12) {
      if (length > 0) ctx.fillRect(Math.round(x), top, 1, length);
    } else {
      for (let k = 0; k < length; k++) ctx.fillRect(Math.round(x + slant * k), top + k, 1, 1);
    }
  }
}

/**
 * @param plane one of SNOW (its type, `typeof SNOW.far`, is not said: see `rain`)
 * @param stepped the flakes sway in steps: how an 8-bit machine shows them
 */
function snow(ctx: CanvasRenderingContext2D, { width, height, camX, time, drift }: FallView, air: Air, plane, stepped: boolean) {
  const span = width + 24;
  const count = Math.min(MOST, Math.round((plane.density * air.force * span * height) / 100));
  // (the drift is the wind added up over time: a change of the wind turns the flakes, it does not move them)
  const shift = camX * plane.parallax - drift * DRIFT;
  ctx.fillStyle = plane.color;
  for (let i = 0; i < count; i++) {
    const speed = plane.speed * (0.7 + 0.6 * noise(i, 1, plane.sway));
    const y = (noise(i, 2, plane.sway) * height + time * speed) % height;
    let swing = Math.sin(time * (0.6 + noise(i, 4, plane.sway)) + noise(i, 5, plane.sway) * 6.283) * plane.sway;
    if (stepped) swing = Math.round(swing / 3) * 3;
    const x = wrap(noise(i, 3, plane.sway) * span + swing - shift, span) - 12;
    const top = Math.round(y);
    const size = noise(i, 6, plane.sway) < plane.big ? 2 : 1;
    ctx.fillRect(Math.round(x), top, size, Math.min(size, height - top));
  }
}

/**
 * Rain or snow, as the air has it, in one plane of the picture.
 * @param air with `fall` set
 * @param plane 'far' is drawn behind the town (only on a machine with two planes), 'near' in front of it
 */
export function drawFall(ctx: CanvasRenderingContext2D, air: Air, machine: Machine, plane: 'far'|'near', view: FallView) {
  const planes = air.fall === 'snow' ? SNOW : RAIN;
  const single = machine.weather.planes < 2;
  (air.fall === 'snow' ? snow : rain)(ctx, view, air, single ? planes.flat : planes[plane], single);
}

/** Drops hitting the street: a dot, then a little crown. For machines that say they show them. */
export function drawSplashes(ctx: CanvasRenderingContext2D, air: Air, { width, groundY, streetH, camX, time }: {width: number, groundY: number, streetH: number, camX: number, time: number}) {
  const span = width + 64;
  const count = Math.round(span * air.force * 0.05);
  ctx.fillStyle = 'rgba(214, 228, 255, 0.7)';
  for (let i = 0; i < count; i++) {
    const period = 0.5 + noise(i, 1, 9) * 0.5;
    const turn = time / period + noise(i, 2, 9);
    const cycle = Math.floor(turn);
    const phase = turn - cycle;
    if (phase > 0.3) continue;
    // every splash is at a new place, and stays there while the camera moves
    const x = Math.round(wrap(noise(i, cycle, 5) * span - camX, span)) - 32;
    const y = groundY + 1 + Math.floor(noise(i, cycle, 6) * (streetH - 3));
    if (phase < 0.12) {
      ctx.fillRect(x, y, 1, 1);
    } else {
      ctx.fillRect(x - 1, y - 1, 1, 1);
      ctx.fillRect(x + 1, y - 1, 1, 1);
    }
  }
}

let mesh: CanvasPattern|null = null;

/** A checkerboard of fog colour and nothing: how an 8-bit machine shows something half there. */
function meshOf(ctx: CanvasRenderingContext2D): CanvasPattern {
  if (!mesh) {
    const tile = makeCanvas(2, 2);
    const tileCtx = ctxOf(tile);
    tileCtx.fillStyle = '#f8f8f8';
    tileCtx.fillRect(0, 0, 1, 1);
    tileCtx.fillRect(1, 1, 1, 1);
    // (a pattern of a canvas is always made: there is none only of a picture that has not loaded)
    mesh = ctx.createPattern(tile, 'repeat')!;
  }
  return mesh;
}

const FOG = '200, 206, 212';

/** The paints of a soft mist, made once for a canvas and a height: context -> { height, veil, bank }. */
const mists: WeakMap<CanvasRenderingContext2D, {height: number, veil: CanvasGradient, bank: CanvasGradient}> = new WeakMap();

function mistFor(ctx: CanvasRenderingContext2D, height: number) {
  let mist = mists.get(ctx);
  if (!mist || mist.height !== height) {
    // a veil that thickens towards the ground, and the bank that drifts through it (drawn stretched, about its own middle)
    const veil = ctx.createLinearGradient(0, 0, 0, height);
    veil.addColorStop(0, `rgba(${FOG}, 0.28)`);
    veil.addColorStop(1, `rgba(${FOG}, 0.6)`);
    const bank = ctx.createRadialGradient(0, 0, 1, 0, 0, 46);
    bank.addColorStop(0, `rgba(${FOG}, 0.34)`);
    bank.addColorStop(1, `rgba(${FOG}, 0)`);
    mist = { height, veil, bank };
    mists.set(ctx, mist);
  }
  return mist;
}
/**
 * Banks of fog on an 8-bit machine: how far above the end of the street each row begins, how tall it is
 * and how fast it drifts. The lowest lies on the pavement, the others hang over the park and the roofs.
 */
const MESH_ROWS = [{ above: 44, tall: 16, speed: 7 }, { above: 84, tall: 10, speed: 11 }, { above: 130, tall: 8, speed: 5 }];

/**
 * The mist of a fog over everything outdoors.
 * @param view `height` is where the street ends
 */
export function drawMist(ctx: CanvasRenderingContext2D, machine: Machine, { width, height, camX, time }: Omit<FallView, 'drift'>) {
  if (machine.dithers) {
    const { veil, bank } = mistFor(ctx, height);
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, width, height);
    const span = width + 260;
    for (let i = 0; i < 6; i++) {
      const x = wrap(noise(i, 1, 2) * span + time * (4 + noise(i, 2, 2) * 6) - camX * 0.8, span) - 130;
      const y = height * (0.4 + noise(i, 3, 2) * 0.5);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(2.6, 1);
      ctx.fillStyle = bank;
      ctx.fillRect(-46, -46, 92, 92);
      ctx.restore();
    }
    return;
  }
  ctx.fillStyle = meshOf(ctx);
  const span = width + 200;
  MESH_ROWS.forEach((row, k) => {
    for (let i = 0; i < Math.ceil(span / 120); i++) {
      const length = 60 + Math.floor(noise(i, k, 3) * 50);
      const x = Math.round(wrap(i * 120 + noise(i, k, 4) * 40 + time * row.speed - camX, span)) - 100;
      // (an even position keeps the mesh from flickering as the bank moves)
      ctx.fillRect(x & ~1, height - row.above, length, row.tall);
    }
  });
}

/** How long a stroke of lightning lasts, seconds: two flashes and an afterglow. */
export const STRIKE_SECONDS = 0.6;

/** A stroke of lightning: seconds since it struck, which bolt it is, and where across the view it came down (0..1). */
export type Strike = {age: number, seed: number, at: number};

/** How bright the sky is `age` seconds into a stroke, 0..1, and whether the bolt itself is seen. */
export function flashAt(age: number): {level: number, bolt: boolean} {
  if (age < 0.08) return { level: 1, bolt: true };
  if (age < 0.16) return { level: 0.25, bolt: false };
  if (age < 0.24) return { level: 0.8, bolt: true };
  return { level: Math.max(0, 0.5 * (1 - (age - 0.24) / (STRIKE_SECONDS - 0.24))), bolt: false };
}

/** A point of the view: [x, y]. */
type Point = [x: number, y: number];

/** The path of a bolt: from the clouds down, in jagged steps, with one branch. */
function boltPath(seed: number, x: number, bottom: number): Point[][] {
  const points: Point[] = [[x, 0]];
  let y = 0;
  for (let i = 0; y < bottom; i++) {
    y = Math.min(bottom, y + 8 + noise(seed, i, 1) * 8);
    x += (noise(seed, i, 2) - 0.5) * 16;
    points.push([Math.round(x), Math.round(y)]);
  }
  const fork = Math.max(1, Math.floor(points.length * 0.4));
  const branch = [points[fork]];
  for (let i = 1; i <= 3; i++) {
    const [bx, by] = branch[i - 1];
    branch.push([Math.round(bx + (noise(seed, 7, 1) < 0.5 ? -1 : 1) * (5 + noise(seed, i, 3) * 6)), Math.round(by + 6 + noise(seed, i, 4) * 6)]);
  }
  return [points, branch];
}

function stroke(ctx: CanvasRenderingContext2D, points: Point[], thick: number) {
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let k = 0; k <= steps; k++) {
      ctx.fillRect(Math.round(x0 + ((x1 - x0) * k) / steps) - (thick >> 1), Math.round(y0 + ((y1 - y0) * k) / steps), thick, 1);
    }
  }
}

/**
 * A stroke of lightning in the far sky, behind the town.
 * @param strike seconds since it struck, which bolt it is, and where
 *        across the view it came down (0..1)
 */
export function drawLightning(ctx: CanvasRenderingContext2D, strike: Strike, machine: Machine, { width, horizon }: {width: number, horizon: number}) {
  const { level, bolt } = flashAt(strike.age);
  if (machine.dithers) {
    ctx.fillStyle = `rgba(236, 240, 255, ${level * 0.42})`;
    ctx.fillRect(0, 0, width, horizon);
  } else if (level === 1) {
    // an 8-bit sky cannot glow: for an instant it is all white
    ctx.fillStyle = '#fcfcfc';
    ctx.fillRect(0, 0, width, horizon);
    return;
  }
  if (!bolt) return;
  const paths = boltPath(strike.seed, Math.round(width * strike.at), Math.round(horizon * (0.6 + noise(strike.seed, 5, 5) * 0.3)));
  if (machine.dithers) {
    ctx.fillStyle = 'rgba(190, 204, 255, 0.4)';
    for (const path of paths) stroke(ctx, path, 3);
  }
  ctx.fillStyle = '#ffffff';
  for (const path of paths) stroke(ctx, path, 1);
}
