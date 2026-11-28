/**
 * The sky behind the town. What it is made of depends on the machine (machines.ts `sky`):
 *   deep  a smooth gradient, a sun with a glow, and planes that scroll at their own speeds:
 *         far clouds, mountains, two rows of a distant city, near clouds;
 *   flat  plain bands of colour, with clouds and a skyline on the plane of the town itself.
 * A deep sky is painted in smooth colours; the renderer puts it onto the machine's colours.
 *
 * Both follow the hour of the town's day and its air (sim/weather.ts): clouds gather with the
 * cloud cover, bad weather takes the colour out of the sky and hides the sun, mist hides the distance.
 */

import { DAYLIGHT } from '../config.ts';
import { c3, hexToRgb, mix } from './palette.ts';
import { makeCanvas, ctxOf, rect, blit, seededRandom, softLight } from './pixels.ts';
import { makeCloud } from './props.ts';
import type { Air } from '../sim/weather.ts';
import type { Sprite } from './pixels.ts';

/**
 * Skies of the 8-bit palette: three bands from the zenith to the horizon and the colour of far
 * buildings. An 8-bit sky does not blend from one to the next: the palette is swapped.
 */
const FLAT = {
  night: { bands: ['#000000', '#000000', '#0000bc'], far: '#000000' },
  dawn: { bands: ['#6844fc', '#f878f8', '#fca044'], far: '#4428bc' },
  day: { bands: ['#3cbcfc', '#3cbcfc', '#a4e4fc'], far: '#6888fc' },
  dusk: { bands: ['#4428bc', '#f85898', '#f87858'], far: '#000000' },
  late: { bands: ['#0000bc', '#4428bc', '#940084'], far: '#000000' },
};

/**
 * hour of day -> colours at the top and at the horizon (blended between the hours listed),
 * how much night there is (0..1), and the 8-bit sky of that hour.
 */
const KEYFRAMES: Array<[hour: number, top: string, bottom: string, night: number, flat: typeof FLAT.night]> = [
  [0, '#060a24', '#16264a', 1, FLAT.night],
  [4.5, '#060a24', '#16264a', 1, FLAT.night],
  [6, '#2b3a7a', '#f0a070', 0.5, FLAT.dawn],
  [7.5, '#4a90e0', '#c8e8ff', 0, FLAT.day],
  [17, '#3f86dc', '#bfe4ff', 0, FLAT.day],
  [18.5, '#3b2f78', '#f29a54', 0.4, FLAT.dusk],
  [20, '#141a4a', '#7a4a78', 0.8, FLAT.late],
  [21.5, '#060a24', '#16264a', 1, FLAT.night],
  [24, '#060a24', '#16264a', 1, FLAT.night],
];

/** @param hour of the town's day, 0..24 */
function skyAt(hour: number) {
  let i = 0;
  while (i < KEYFRAMES.length - 2 && hour >= KEYFRAMES[i + 1][0]) i++;
  const from = KEYFRAMES[i];
  const to = KEYFRAMES[i + 1];
  const t = Math.min(1, Math.max(0, (hour - from[0]) / (to[0] - from[0])));
  return {
    top: mix(from[1], to[1], t),
    bottom: mix(from[2], to[2], t),
    night: from[3] + (to[3] - from[3]) * t,
    flat: (t < 0.5 ? from : to)[4],
  };
}

/**
 * The sun crosses the sky between the town's sunrise and sunset (config.ts DAYLIGHT), the moon takes the night shift.
 * @param hour of the town's day, 0..24
 * @returns `progress` runs 0..1 from rising (left) to setting (right)
 */
export function bodyAt(hour: number): {day: boolean, progress: number} {
  const { sunrise, sunset } = DAYLIGHT;
  const day = hour >= sunrise && hour < sunset;
  return { day, progress: day ? (hour - sunrise) / (sunset - sunrise) : ((hour + 24 - sunset) % 24) / (24 - (sunset - sunrise)) };
}

/**
 * What the weather does to the colours of the sky: the colour it lays over it by day, and how much
 * of the sky's own colour that takes away (0..1). A fog is pale and a storm dark, but both leave no blue.
 */
const VEILS = {
  clear: { color: '#aab4c4', share: 0 },
  cloudy: { color: '#aab4c4', share: 0.2 },
  overcast: { color: '#929ba9', share: 0.85 },
  fog: { color: '#c4cad0', share: 0.95 },
  rain: { color: '#7a8392', share: 0.9 },
  snow: { color: '#b2bac6', share: 0.85 },
  storm: { color: '#4c5262', share: 0.95 },
};

/** The veil of the air at an hour that is `night` dark (0..1): by night it is taken down to near black. */
function veilOf(air: Air, night: number) {
  const veil = VEILS[air.sky];
  return { color: mix(veil.color, '#05070f', night * 0.88), share: veil.share };
}

/** How much of the distance the air hides, 0..1: a fog all of it, rain and snow a part. @param air */
function mistOf(air: Air) {
  if (air.sky === 'fog') return 1;
  if (air.fall === 'snow') return 0.3 + 0.15 * air.force;
  if (air.fall === 'rain') return air.thunder ? 0.5 : 0.2 + 0.1 * air.force;
  return 0;
}

/**
 * The cloud cover as the sky shows it: in eighths. Everything that depends on the cover (how many
 * clouds, how much sun, the deck) is worked out from this number, and the sky is repainted when
 * this number changes: so the same air always gives the same sky, whatever came before it.
 */
const coverOf = (air: Air) => Math.round(air.cloud * 8) / 8;

/** How much of the sun (or the moon) comes through a sky with that cover, 0..1. */
const sunlightOf = (sky: Air['sky'], cover: number) => (sky === 'fog' ? 0.3 : Math.min(1, Math.max(0, 1 - (cover - 0.45) / 0.4)));

/** With this much cloud cover, every cloud of a fair day is in the sky; with more, they close up. */
const FAIR_COVER = 0.25;
/** The first clouds of a list, as many as the cover brings. */
const cloudsFor = <T>(list: T[], cover: number) => list.slice(0, Math.round(list.length * Math.min(1, cover / FAIR_COVER)));

/** What a sky is repainted for: the hour in five-minute steps, its height, and the air. */
const skyKey = (hour: number, height: number, air: Air) => `${Math.round(hour * 12)}|${height}|${air.sky}|${air.force}|${coverOf(air)}`;

/** Where the sun or the moon is on a view `viewW` wide whose horizon is at `horizon`. */
function bodyPlace(hour: number, viewW: number, horizon: number) {
  const { day, progress } = bodyAt(hour);
  return {
    day,
    x: Math.round(viewW * (0.12 + 0.76 * progress)),
    y: Math.round(horizon * 0.62 - Math.sin(progress * Math.PI) * horizon * 0.5),
  };
}

function disc(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  for (let y = -r; y <= r; y++) {
    const half = Math.floor(Math.sqrt(r * r - y * y + r * 0.8));
    rect(ctx, cx - half, cy + y, half * 2 + 1, 1, color);
  }
}

/** @param value @param period */
const wrap = (value: number, period: number) => ((value % period) + period) % period;

/** A far building: where it stands in its row, its size, the seed of its lit windows, and whether it has a mast. */
type Building = {x: number, w: number, h: number, seed: number, mast: boolean};

/** A row of far buildings that repeats every `width` pixels. `tall` rows are further away. */
function cityRow(seed: number, width: number, tall: boolean): Building[] {
  const random = seededRandom(seed);
  const buildings: Building[] = [];
  let x = 0;
  while (x < width) {
    const w = 14 + Math.floor(random() * 26);
    const h = (tall ? 34 : 16) + Math.floor(random() * (tall ? 52 : 34));
    buildings.push({ x, w: Math.min(w, width - x), h, seed: Math.floor(random() * 1e6), mast: random() < 0.3 });
    x += w + Math.floor(random() * 5);
  }
  return buildings;
}

/**
 * Paints a row of buildings in one colour with a grid of windows; `lit` windows shine.
 * @param height of the canvas the row is painted on: the buildings stand on its bottom
 * @param wall the colour of the walls
 * @param windows the colours of a window that is lit
 *        and of one that is not, and which share of the windows is lit (0..1)
 */
function paintCity(ctx: CanvasRenderingContext2D, buildings: Building[], height: number, wall: string, { litColor, darkColor, litShare }: {litColor: string, darkColor: string, litShare: number}) {
  for (const b of buildings) {
    rect(ctx, b.x, height - b.h, b.w, b.h, wall);
    if (b.mast) rect(ctx, b.x + (b.w >> 1) - 1, height - b.h - 5, 2, 5, wall);
    const lights = seededRandom(b.seed);
    for (let wy = height - b.h + 3; wy < height - 3; wy += 5) {
      for (let wx = b.x + 2; wx < b.x + b.w - 2; wx += 4) {
        rect(ctx, wx, wy, 2, 2, lights() < litShare ? litColor : darkColor);
      }
    }
  }
}

const CITY_W = 480;
const CITY_H = 96;
const STAR_COUNT = 90;

function makeStars(count: number) {
  const random = seededRandom(42);
  return Array.from({ length: count }, () => ({ x: random(), y: random() * 0.8, phase: random() * 6.28, speed: 0.6 + random() * 1.6, bright: random() < 0.3 }));
}

// ---------------------------------------------------------------------------------------------
// Deep sky: light and planes
// ---------------------------------------------------------------------------------------------

const RIDGE_W = 512;
const RIDGE_H = 120;
/** The banks of an overcast deck stand this far apart, and there are this many of them. */
const DECK_PITCH = 88;
const DECK_BANKS = 9;

/** A bank of cloud for the deep sky: wider and taller than a puff, on a flat base. */
function makeCloudBank(seed: number): Sprite {
  const random = seededRandom(seed);
  const w = 56 + Math.floor(random() * 50);
  const h = 24;
  const canvas = makeCanvas(w, h);
  const ctx = ctxOf(canvas);
  const lobes = 4 + Math.floor(random() * 4);
  for (let i = 0; i < lobes; i++) {
    const x = 10 + (i * (w - 20)) / (lobes - 1);
    // the middle of the bank towers over its ends
    const r = 4 + (3 + random() * 5) * Math.sin(((i + 0.5) / lobes) * Math.PI);
    disc(ctx, Math.round(x), Math.round(h - 7 - r * 0.55), Math.round(r), '#ffffff');
  }
  rect(ctx, 4, h - 9, w - 8, 7, '#ffffff');
  rect(ctx, 6, h - 2, w - 12, 1, '#ffffff');
  ctx.clearRect(4, h - 9, 1, 2);
  ctx.clearRect(w - 5, h - 9, 1, 2);
  return { canvas, w, h };
}

/**
 * A mountain line that repeats every RIDGE_W pixels: a sum of waves with whole numbers of periods.
 * @param base the y the line swings about
 * @param swing how far the largest wave swings
 * @returns the y of the line at every x
 */
function ridgeLine(seed: number, base: number, swing: number): number[] {
  const random = seededRandom(seed);
  const waves = [1, 2, 3, 5, 8, 13].map((periods, k) => ({ periods, size: swing / (k + 1.4), shift: random() * 6.28 }));
  return Array.from({ length: RIDGE_W }, (_, x) => {
    let y = base;
    for (const wave of waves) y += Math.sin((x / RIDGE_W) * 6.283 * wave.periods + wave.shift) * wave.size;
    return Math.round(y);
  });
}

/**
 * Lays a haze over what is painted: nothing at `fromY`, the horizon's colour at the bottom.
 * @param strength 0..1
 */
function haze(ctx: CanvasRenderingContext2D, width: number, fromY: number, toY: number, color: string, strength: number) {
  const [r, g, b] = hexToRgb(color);
  const veil = ctx.createLinearGradient(0, fromY, 0, toY);
  veil.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
  veil.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${strength})`);
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = veil;
  ctx.fillRect(0, fromY, width, toY - fromY);
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * A cloud that drifts across a deep sky: its shape, how high it hangs (`y`, a share of the height of
 * the sky), how fast it drifts (pixels a second) and where it starts.
 */
type DriftingCloud = {shape: Sprite, y: number, speed: number, offset: number};

class DeepSky {
  declare stars: { x: number; y: number; phase: number; speed: number; bright: boolean; }[];
  declare farClouds: DriftingCloud[];
  declare nearClouds: DriftingCloud[];
  declare deck: DriftingCloud[];
  declare farRidge: number[];
  declare nearRidge: number[];
  declare farCity: Building[];
  declare nearCity: Building[];
  declare moon: { canvas: HTMLCanvasElement; w: number; h: number; };
  declare cacheKey: string;
  declare colors: { top: string; bottom: string; night: number; flat: { bands: string[]; far: string; }; };
  declare sunlight: number;
  // (what follows is set by `prepare`: a sky is prepared for a frame before anything is asked of it)
  declare hour: number;
  declare cover: number;
  declare shownFar: DriftingCloud[];
  declare shownNear: DriftingCloud[];
  declare closed: number;
  declare ridge: HTMLCanvasElement;
  declare cityFar: HTMLCanvasElement;
  declare cityNear: HTMLCanvasElement;
  declare cloudTint: string;
  declare cloudBody: { color: string; strength: number; };
  /** the shape of a cloud -> that cloud in the colours of this hour and this weather */
  declare tinted: Map<Sprite, HTMLCanvasElement>;

  constructor() {
    this.stars = makeStars(STAR_COUNT);
    const random = seededRandom(7);
    const cloud = (i: number, depth: {y0: number, ySpan: number, speed: number}): DriftingCloud => ({ shape: makeCloud(i + 1), y: depth.y0 + random() * depth.ySpan, speed: depth.speed * (0.6 + random()), offset: random() * 900 });
    /** planes of clouds: the far ones are high, slow and hardly follow the camera */
    this.farClouds = Array.from({ length: 4 }, (_, i) => cloud(i + 6, { y0: 0.05, ySpan: 0.18, speed: 0.7 }));
    this.nearClouds = Array.from({ length: 4 }, (_, i) => ({ ...cloud(i, { y0: 0.14, ySpan: 0.3, speed: 2.2 }), shape: makeCloudBank(i + 31) }));
    /** the deck of an overcast sky: banks side by side along the top, more solid as the cover grows */
    this.deck = Array.from({ length: DECK_BANKS }, (_, i) => ({ shape: makeCloudBank(i + 51), y: random() * 0.1 - 0.03, speed: 1.2 + random() * 0.8, offset: i * DECK_PITCH + random() * 30 }));
    this.farRidge = ridgeLine(3, 42, 24);
    this.nearRidge = ridgeLine(11, 86, 10);
    this.farCity = cityRow(9, CITY_W, true);
    this.nearCity = cityRow(21, CITY_W, false);

    // the moon: a disc with a bite taken out of it
    const moon = makeCanvas(17, 17);
    const moonCtx = ctxOf(moon);
    disc(moonCtx, 8, 8, 7, c3('667'));
    disc(moonCtx, 6, 6, 2, c3('777'));
    moonCtx.globalCompositeOperation = 'destination-out';
    disc(moonCtx, 12, 6, 6, '#000000');
    this.moon = { canvas: moon, w: 17, h: 17 };

    this.cacheKey = '';
    this.colors = skyAt(12);
    /** how much of the sun comes through, 0..1: daylight indoors follows it */
    this.sunlight = 1;
  }

  /**
   * Repaints the planes when the hour, the height of the sky or the air changed.
   * @param hour of the town's day, 0..24
   * @param height of the sky: from the top of the view to the street
   */
  prepare(hour: number, height: number, air: Air) {
    const key = skyKey(hour, height, air);
    if (key === this.cacheKey) return;
    this.cacheKey = key;
    const fair = skyAt(hour);
    const veil = veilOf(air, fair.night);
    this.colors = { ...fair, top: mix(fair.top, mix(veil.color, '#000000', 0.18), veil.share), bottom: mix(fair.bottom, veil.color, veil.share) };
    this.hour = hour;
    this.cover = coverOf(air);
    this.sunlight = sunlightOf(air.sky, this.cover);
    this.shownFar = cloudsFor(this.farClouds, this.cover);
    this.shownNear = cloudsFor(this.nearClouds, this.cover);
    /** how solid the deck of an overcast sky is, 0..1: it closes from the top as the cover grows */
    this.closed = Math.min(1, Math.max(0, (this.cover - 0.5) / 0.4));
    const mist = mistOf(air);
    const { top, bottom, night } = this.colors;
    const dusk = '#050818';

    // mountains: two ridges, paler with distance, sinking into the haze of the horizon
    const ridge = makeCanvas(RIDGE_W, RIDGE_H);
    const ridgeCtx = ctxOf(ridge);
    const far = mix(mix(bottom, top, 0.62), dusk, 0.1 + night * 0.4);
    const near = mix(mix(mix(bottom, top, 0.78), '#123a2c', 0.3), dusk, 0.2 + night * 0.45);
    const snow = mix(far, '#ffffff', 0.5 * (1 - night * 0.7));
    for (let x = 0; x < RIDGE_W; x++) {
      const peak = this.farRidge[x];
      rect(ridgeCtx, x, peak, 1, RIDGE_H - peak, far);
      // snow on what rises above the snow line, thinner towards it
      if (peak < 34) rect(ridgeCtx, x, peak, 1, Math.min(7, 36 - peak), snow);
    }
    // (mist takes the far ridge first, then the near one)
    haze(ridgeCtx, RIDGE_W, 30 - mist * 30, RIDGE_H, bottom, 0.6 + mist * 0.38);
    for (let x = 0; x < RIDGE_W; x++) rect(ridgeCtx, x, this.nearRidge[x], 1, RIDGE_H - this.nearRidge[x], near);
    haze(ridgeCtx, RIDGE_W, 80 - mist * 50, RIDGE_H, bottom, 0.4 + mist * 0.5);
    this.ridge = ridge;

    // the distant city: a pale far row and a darker near one
    const windows = (wall: string) => ({
      litColor: night > 0.35 ? c3('764') : mix(wall, '#ffffff', 0.2),
      darkColor: mix(wall, '#000000', 0.25),
      litShare: night > 0.35 ? 0.3 : 0.5,
    });
    const farWall = mix(mix(bottom, top, 0.45), dusk, 0.15 + night * 0.45);
    const nearWall = mix(mix(bottom, top, 0.8), dusk, 0.3 + night * 0.45);
    this.cityFar = makeCanvas(CITY_W, CITY_H);
    paintCity(ctxOf(this.cityFar), this.farCity, CITY_H, farWall, windows(farWall));
    haze(ctxOf(this.cityFar), CITY_W, 20 - mist * 20, CITY_H, bottom, 0.45 + mist * 0.5);
    this.cityNear = makeCanvas(CITY_W, CITY_H);
    paintCity(ctxOf(this.cityNear), this.nearCity, CITY_H, nearWall, windows(nearWall));
    if (mist > 0) haze(ctxOf(this.cityNear), CITY_W, 0, CITY_H, bottom, mist * 0.8);

    // clouds take the colour of the horizon on their undersides, and the colour of the weather all over
    this.cloudTint = mix(bottom, '#8fa4c8', 0.5);
    this.cloudBody = { color: veil.color, strength: veil.share * 0.8 };
    this.tinted = new Map();
  }

  /** A cloud lit from above: its underside turns towards the colour of the horizon. */
  shaded(shape: Sprite): HTMLCanvasElement {
    let canvas = this.tinted.get(shape);
    if (!canvas) {
      canvas = makeCanvas(shape.w, shape.h);
      const ctx = ctxOf(canvas);
      ctx.drawImage(shape.canvas, 0, 0);
      if (this.cloudBody.strength > 0) {
        const [r, g, b] = hexToRgb(this.cloudBody.color);
        ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${this.cloudBody.strength})`;
        ctx.fillRect(0, 0, shape.w, shape.h);
        ctx.globalCompositeOperation = 'source-over';
      }
      haze(ctx, shape.w, 3, shape.h, this.cloudTint, 0.75);
      this.tinted.set(shape, canvas);
    }
    return canvas;
  }

  /**
   * A plane of clouds: each drifts at its own speed and comes round again.
   * @param shift how far the camera has carried the plane
   * @param time seconds
   */
  clouds(ctx: CanvasRenderingContext2D, list: DriftingCloud[], viewW: number, horizon: number, shift: number, time: number) {
    const span = viewW + 140;
    for (const cloud of list) {
      const x = wrap(cloud.offset + time * cloud.speed - shift, span) - 70;
      ctx.drawImage(this.shaded(cloud.shape), Math.round(x), Math.round(horizon * cloud.y));
    }
  }

  /**
   * A painted plane that repeats across the view.
   * @param shift how far the camera has carried the plane
   */
  plane(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, viewW: number, shift: number, y: number) {
    for (let x = -wrap(Math.floor(shift), canvas.width); x < viewW; x += canvas.width) ctx.drawImage(canvas, x, y);
  }

  /**
   * @param viewW visible width in pixels
   * @param horizon screen y of the street level
   * @param camX world x of the left edge of the view
   * @param time seconds, for clouds and twinkling
   */
  draw(ctx: CanvasRenderingContext2D, viewW: number, horizon: number, camX: number, time: number) {
    const { top, bottom, night } = this.colors;
    const gradient = ctx.createLinearGradient(0, 0, 0, horizon);
    gradient.addColorStop(0, top);
    gradient.addColorStop(0.55, mix(top, bottom, 0.38));
    gradient.addColorStop(1, bottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, viewW, horizon);

    if (night > 0.25 && this.cover < 0.6) {
      for (const star of this.stars) {
        const shine = Math.sin(time * star.speed + star.phase);
        if (shine < -0.55) continue;
        const x = Math.floor(star.x * viewW);
        const y = Math.floor(star.y * horizon);
        const strong = star.bright && night >= 0.7;
        rect(ctx, x, y, 1, 1, strong ? c3('777') : c3('445'));
        if (strong && shine > 0.8) {
          rect(ctx, x - 1, y, 3, 1, c3('556'));
          rect(ctx, x, y - 1, 1, 3, c3('556'));
          rect(ctx, x, y, 1, 1, c3('777'));
        }
      }
    }

    const body = bodyPlace(this.hour, viewW, horizon);
    if (this.sunlight > 0.05) {
      // through thin cloud the sun is a pale disc
      ctx.globalAlpha = this.sunlight;
      if (body.day) {
        softLight(ctx, body.x, body.y, 46, '255, 242, 176', 0.5);
        disc(ctx, body.x, body.y, 9, c3('763'));
        disc(ctx, body.x, body.y, 7, c3('774'));
        disc(ctx, body.x - 2, body.y - 2, 3, c3('777'));
      } else {
        softLight(ctx, body.x, body.y, 30, '200, 212, 255', 0.28);
        blit(ctx, this.moon, body.x - 8, body.y - 8);
      }
    }

    // the deck of an overcast sky: its banks come round every `span`, as many times as the view is wide
    if (this.closed > 0) {
      ctx.globalAlpha = this.closed * (1 - night * 0.6);
      const span = DECK_BANKS * DECK_PITCH;
      for (const bank of this.deck) {
        const first = wrap(bank.offset + time * bank.speed - camX * 0.06, span) - 110;
        for (let x = first; x < viewW; x += span) ctx.drawImage(this.shaded(bank.shape), Math.round(x), Math.round(horizon * bank.y));
      }
    }

    ctx.globalAlpha = 1 - night * 0.75;
    this.clouds(ctx, this.shownFar, viewW, horizon, camX * 0.04, time);
    ctx.globalAlpha = 1;
    this.plane(ctx, this.ridge, viewW, camX * 0.08, horizon - RIDGE_H + 2);
    this.plane(ctx, this.cityFar, viewW, camX * 0.18, horizon - CITY_H + 2);
    ctx.globalAlpha = 1 - night * 0.8;
    this.clouds(ctx, this.shownNear, viewW, horizon, camX * 0.12, time);
    ctx.globalAlpha = 1;
    this.plane(ctx, this.cityNear, viewW, camX * 0.32, horizon - CITY_H + 2);
  }
}

// ---------------------------------------------------------------------------------------------
// Flat sky: bands of colour on the plane of the town
// ---------------------------------------------------------------------------------------------

/** How far apart the clouds of the flat sky stand in the world, and how many there are. */
const FLAT_CLOUD_PITCH = 150;
const FLAT_CLOUDS = 12;

/**
 * Skies of the 8-bit palette under bad weather, by day: its greys, the colour of far buildings (none
 * where they cannot be seen) and the colour of the clouds. At night the sky is black whatever the weather.
 */
const GREY: Partial<Record<Air['sky'], {bands: string[], far: string|null, cloud: string}>> = {
  overcast: { bands: ['#bcbcbc', '#bcbcbc', '#f8f8f8'], far: '#7c7c7c', cloud: '#f8f8f8' },
  snow: { bands: ['#bcbcbc', '#bcbcbc', '#f8f8f8'], far: '#7c7c7c', cloud: '#f8f8f8' },
  fog: { bands: ['#bcbcbc', '#f8f8f8', '#f8f8f8'], far: null, cloud: '#f8f8f8' },
  rain: { bands: ['#7c7c7c', '#7c7c7c', '#bcbcbc'], far: '#004058', cloud: '#bcbcbc' },
  storm: { bands: ['#004058', '#7c7c7c', '#7c7c7c'], far: '#000000', cloud: '#bcbcbc' },
};

/** A sprite filled with one colour: under a grey sky an 8-bit cloud is a plain shape. */
function silhouette(sprite: Sprite, color: string): Sprite {
  const canvas = makeCanvas(sprite.w, sprite.h);
  const ctx = ctxOf(canvas);
  ctx.drawImage(sprite.canvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, sprite.w, sprite.h);
  return { canvas, w: sprite.w, h: sprite.h };
}

class FlatSky {
  declare stars: { x: number; y: number; phase: number; speed: number; bright: boolean; }[];
  declare cloudList: { shape: Sprite; x: number; y: number; }[];
  declare city: Building[];
  declare cacheKey: string;
  declare colors: { top: string; bottom: string; night: number; flat: { bands: string[]; far: string; }; };
  declare sunlight: number;
  declare greyClouds: Map<string, Sprite[]>;
  // (what follows is set by `prepare`: a sky is prepared for a frame before anything is asked of it)
  declare hour: number;
  declare cover: number;
  declare dark: boolean;
  /** the bands of the sky from the top down: the y each begins at, and its colour */
  declare bands: Array<[from: number, color: string]>;
  /** the far buildings, painted; null where the air hides them */
  declare skyline: HTMLCanvasElement | null;
  /** the clouds that are in the sky now: of `cloudList`, as they are or as plain shapes */
  declare shown: FlatSky['cloudList'];

  constructor() {
    this.stars = makeStars(40);
    const random = seededRandom(5);
    this.cloudList = Array.from({ length: FLAT_CLOUDS }, (_, i) => ({ shape: makeCloud(i + 1), x: i * FLAT_CLOUD_PITCH + random() * 60, y: 0.08 + random() * 0.4 }));
    this.city = cityRow(9, CITY_W, false);
    this.cacheKey = '';
    this.colors = skyAt(12);
    this.sunlight = 1;
    /** colour -> the clouds as plain shapes of that colour */
    this.greyClouds = new Map();
  }

  /**
   * Swaps the palette of the sky when the hour, its height or the air changed.
   * @param hour of the town's day, 0..24
   * @param height of the sky: from the top of the view to the street
   */
  prepare(hour: number, height: number, air: Air) {
    const key = skyKey(hour, height, air);
    if (key === this.cacheKey) return;
    this.cacheKey = key;
    this.colors = skyAt(hour);
    this.hour = hour;
    this.cover = coverOf(air);
    const { night } = this.colors;
    // An 8-bit sky has no in-between: the weather swaps the palette of the hour for a grey one.
    // The palettes of the dark hours stay: at night a sky is black under any weather.
    this.dark = this.colors.flat === FLAT.night || this.colors.flat === FLAT.late;
    const grey = !this.dark && Object.hasOwn(GREY, air.sky) ? GREY[air.sky] : null;
    const flat = grey || this.colors.flat;
    // and its sun is either there or not
    this.sunlight = sunlightOf(air.sky, this.cover) >= 0.5 ? 1 : 0;

    // three plain bands: the zenith, the band above the horizon, the horizon
    const starts = [0, Math.round(height * 0.69), Math.round(height * 0.87)];
    this.bands = flat.bands.map((color, i) => [starts[i], color]);

    // far buildings, where the air lets them be seen
    this.skyline = null;
    if (flat.far) {
      this.skyline = makeCanvas(CITY_W, CITY_H);
      paintCity(ctxOf(this.skyline), this.city, CITY_H, flat.far, {
        litColor: night > 0.35 ? c3('774') : mix(flat.far, '#ffffff', 0.4),
        darkColor: flat.far,
        litShare: night > 0.35 ? 0.3 : 0.45,
      });
    }

    this.shown = cloudsFor(this.cloudList, this.cover);
    if (grey) {
      if (!this.greyClouds.has(grey.cloud)) this.greyClouds.set(grey.cloud, this.cloudList.map(cloud => silhouette(cloud.shape, grey.cloud)));
      // (there by now: made on the line above where they were not)
      const shapes = this.greyClouds.get(grey.cloud)!;
      this.shown = this.shown.map((cloud, i) => ({ ...cloud, shape: shapes[i] }));
    }
  }

  /**
   * @param viewW visible width in pixels
   * @param horizon screen y of the street level
   * @param camX world x of the left edge of the view
   * @param time seconds, for the twinkling
   */
  draw(ctx: CanvasRenderingContext2D, viewW: number, horizon: number, camX: number, time: number) {
    const { night } = this.colors;
    this.bands.forEach(([from, color], i) => {
      const to = i + 1 < this.bands.length ? this.bands[i + 1][0] : horizon;
      rect(ctx, 0, from, viewW, to - from, color);
    });

    if (night > 0.25 && this.cover < 0.6) {
      // an 8-bit star is on or off
      for (const star of this.stars) {
        if (Math.sin(time * star.speed + star.phase) < 0) continue;
        rect(ctx, Math.floor(star.x * viewW), Math.floor(star.y * horizon), 1, 1, c3('777'));
      }
    }

    const body = bodyPlace(this.hour, viewW, horizon);
    if (this.sunlight && body.day) {
      disc(ctx, body.x, body.y, 8, c3('774'));
      disc(ctx, body.x, body.y, 5, c3('777'));
    } else if (this.sunlight) {
      disc(ctx, body.x, body.y, 7, c3('777'));
      disc(ctx, body.x + 3, body.y - 2, 6, this.bands[0][1]);
    }

    // everything else stands in the world and scrolls with it: the clouds come round every `span`
    if (!this.dark) {
      const span = FLAT_CLOUDS * FLAT_CLOUD_PITCH;
      for (const cloud of this.shown) {
        for (let x = wrap(cloud.x - camX + 80, span) - 80; x < viewW; x += span) blit(ctx, cloud.shape, x, Math.round(horizon * cloud.y));
      }
    }
    if (this.skyline) {
      for (let x = -wrap(Math.round(camX), CITY_W); x < viewW; x += CITY_W) ctx.drawImage(this.skyline, x, horizon - CITY_H + 2);
    }
  }
}

const KINDS = { deep: DeepSky, flat: FlatSky };
const skies: Map<'deep'|'flat', DeepSky|FlatSky> = new Map();

/** @param machine @returns the sky of that machine */
export function skyFor(machine: import('./machines.ts').Machine): DeepSky|FlatSky {
  if (!skies.has(machine.sky)) skies.set(machine.sky, new KINDS[machine.sky]());
  // (there by now: made on the line above where it was not)
  return skies.get(machine.sky)!;
}

// (what a sky is, for whoever keeps one: the skies themselves are made here, by `skyFor`)
export type { DeepSky, FlatSky };
