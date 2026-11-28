/**
 * The parts of the town that never change, painted once per machine into layers:
 *   outBack  – buildings from outside, trees, street furniture (gets the night tint)
 *   inBack   – rooms: walls and furniture behind the agents (windows are holes showing the sky)
 *   inLit    – the same rooms with their lamps on (only on a machine that paints light)
 *   inFront  – furniture in front of the agents (desks, rails)
 *   outFront – outdoor things in front of the agents
 * Layers use world coordinates shifted by (MARGIN, ORIGIN_Y).
 *
 * Everything is drawn flat first; how it is finished (outlines, volume, light) is up to the machine.
 */

import { c3, quantizerFor } from '../gfx/palette.ts';
import { makeCanvas, ctxOf, rect, box, blit, seededRandom } from '../gfx/pixels.ts';
import { finishSurfaces } from '../gfx/finish.ts';
import { drawText } from '../gfx/font.ts';
import { CHAIR, PLANT, TALL_PLANT, makeTree, makeBush, makeDish } from '../gfx/props.ts';
import {
  WORLD, HOME, OFFICE, FLOOR_H, SLAB, ROOM_H, WALL, LIFT, ROOMS, MAX_AGENTS, MAX_BOTS, deskX, bunkX, botX, roomBox,
} from './map.ts';
import type { Quantizer } from '../gfx/palette.ts';
import type { TextOptions } from '../gfx/font.ts';
import type { Box, Room } from './map.ts';

export const MARGIN = 160;
export const ORIGIN_Y = 204;
export const LAYER_H = ORIGIN_Y + 36;

const hx = HOME.x;
const ox = OFFICE.x;

/** Windows are holes in the back walls. They are listed because daylight falls in through them. */
const WINDOW = {
  living: { x: hx + 82, y: -41, w: 26, h: 14, frame: c3('764') },
  kitchen: { x: hx + 208, y: -41, w: 16, h: 16, frame: c3('667') },
  studio: { x: hx + 44, y: -FLOOR_H - 41, w: 18, h: 18, frame: c3('667') },
  lounge: { x: ox + 94, y: -41, w: 34, h: 15, frame: c3('667') },
  desks: Array.from({ length: MAX_AGENTS }, (_, i) => ({ x: deskX(i) + 4, y: -FLOOR_H - 41, w: 22, h: 15, frame: c3('667') })),
};

/** every window of the town, in world coordinates */
export const WINDOWS: Array<{x: number, y: number, w: number, h: number}> = [WINDOW.living, WINDOW.kitchen, WINDOW.studio, WINDOW.lounge, ...WINDOW.desks];

/**
 * Lamps by room: `x` in world coordinates, `drop` pixels below the ceiling, `reach` of the light.
 * The server room has none: it is lit by its own equipment.
 */
const LAMPS: Partial<Record<string, Array<{x: number, drop?: number, reach?: number, standing?: boolean}>>> = {
  living: [{ x: hx + 118 }, { x: hx + 69, drop: 12, reach: 30, standing: true }],
  kitchen: [{ x: hx + 216 }],
  studio: [{ x: hx + 24 }],
  bedroom: [{ x: hx + 120 }, { x: hx + 192 }],
  lounge: [{ x: ox + 62 }, { x: ox + 112 }],
  botbay: [{ x: ox + 200, drop: 3 }, { x: ox + 250, drop: 3 }, { x: ox + 300, drop: 3 }],
  dev: [{ x: ox + 83 }, { x: ox + 155 }, { x: ox + 227 }, { x: ox + 299 }],
  archive: [{ x: ox + 64 }, { x: ox + 118 }],
  board: [{ x: ox + 294 }],
};

/** A layer: its canvas, and the context it is painted through, which takes world coordinates. */
type Layer = {canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D};

function makeLayer(): Layer {
  const canvas = makeCanvas(WORLD.w + MARGIN * 2, LAYER_H);
  // the finishing passes read the pixels back, and the frame these layers are drawn onto is read back too
  const ctx = ctxOf(canvas, { willReadFrequently: true });
  ctx.translate(MARGIN, ORIGIN_Y);
  return { canvas, ctx };
}

// ---------------------------------------------------------------------------------------------
// Surface helpers
// ---------------------------------------------------------------------------------------------

/** @param base the colour of the surface @param line of the lines on it @param pitch how far apart they are */
function striped(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base: string, line: string, pitch: number) {
  rect(ctx, x, y, w, h, base);
  for (let i = pitch >> 1; i < w; i += pitch) rect(ctx, x + i, y, 1, h, line);
}

function tiled(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base: string, line: string, pitch: number) {
  rect(ctx, x, y, w, h, base);
  for (let i = pitch - 1; i < w; i += pitch) rect(ctx, x + i, y, 1, h, line);
  for (let j = pitch - 1; j < h; j += pitch) rect(ctx, x, y + j, w, 1, line);
}

/** @param seed which wall it is: the same seed leaves out the same dots */
function dotted(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base: string, dot: string, pitch: number, seed: number) {
  rect(ctx, x, y, w, h, base);
  const random = seededRandom(seed);
  for (let j = 3; j < h - 2; j += pitch) {
    for (let i = 2 + ((j / pitch) & 1) * (pitch >> 1); i < w - 1; i += pitch) {
      if (random() < 0.8) rect(ctx, x + i, y + j, 1, 1, dot);
    }
  }
}

/** A window: a hole in the wall (the sky shows through) with a frame and a sill. */
function windowHole(ctx: CanvasRenderingContext2D, { x, y, w, h, frame }: Box & {frame: string}) {
  rect(ctx, x - 1, y - 1, w + 2, h + 2, frame);
  ctx.clearRect(x, y, w, h);
  rect(ctx, x + (w >> 1), y, 1, h, frame);
  rect(ctx, x - 2, y + h + 1, w + 4, 1, c3('445'));
}

/** Ceiling lamp fittings (the standing lamp of the living room is furniture and has its own art). */
function lampFittings(ctx: CanvasRenderingContext2D, on: boolean) {
  for (const room of ROOMS) {
    const top = roomBox(room).y;
    for (const lamp of LAMPS[room.id] || []) {
      if (lamp.standing) continue;
      const y = top + (lamp.drop || 0);
      if (lamp.drop) rect(ctx, lamp.x, top, 1, lamp.drop, c3('223'));
      rect(ctx, lamp.x - 3, y, 7, 1, c3('334'));
      rect(ctx, lamp.x - 2, y + 1, 5, 1, on ? c3('775') : c3('556'));
    }
  }
}

/** Runs `paint` once per room, clipped to it, drawing only on what is already painted (windows stay holes). */
function overRooms(ctx: CanvasRenderingContext2D, paint: (room: Room, area: Box) => void) {
  ctx.globalCompositeOperation = 'source-atop';
  for (const room of ROOMS) {
    const area = roomBox(room);
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x, area.y, area.w, area.h);
    ctx.clip();
    paint(room, area);
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';
}

const SHADE = '6, 10, 44';
const LAMPLIGHT = '255, 238, 176';

/** Painted light, part one: a room is darker under its ceiling and along its side walls. */
function shadeRooms(ctx: CanvasRenderingContext2D) {
  overRooms(ctx, (room, area) => {
    const fromCeiling = ctx.createLinearGradient(0, area.y, 0, area.y + 20);
    fromCeiling.addColorStop(0, `rgba(${SHADE}, 0.42)`);
    fromCeiling.addColorStop(1, `rgba(${SHADE}, 0)`);
    ctx.fillStyle = fromCeiling;
    ctx.fillRect(area.x, area.y, area.w, 20);
    for (const [edge, towards] of [[area.x, 1], [area.x + area.w, -1]]) {
      const fromWall = ctx.createLinearGradient(edge, 0, edge + towards * 10, 0);
      fromWall.addColorStop(0, `rgba(${SHADE}, 0.28)`);
      fromWall.addColorStop(1, `rgba(${SHADE}, 0)`);
      ctx.fillStyle = fromWall;
      ctx.fillRect(Math.min(edge, edge + towards * 10), area.y, 10, area.h);
    }
  });
}

/** How much narrower than tall the light under a lamp is. */
const CONE = 0.62;

/**
 * Painted light, part two: a warm cone under every lamp that is on. The cones do not meet:
 * between them the wall keeps its plain colour, and patterns stay where the light changes.
 */
function lampPools(ctx: CanvasRenderingContext2D) {
  overRooms(ctx, (room, area) => {
    for (const lamp of LAMPS[room.id] || []) {
      const y = area.y + (lamp.drop || 0) + 2;
      const reach = lamp.reach || 42;
      ctx.save();
      ctx.translate(lamp.x, y);
      ctx.scale(CONE, 1);
      const pool = ctx.createRadialGradient(0, 0, 1, 0, 0, reach);
      pool.addColorStop(0, `rgba(${LAMPLIGHT}, 0.5)`);
      pool.addColorStop(0.45, `rgba(${LAMPLIGHT}, 0.2)`);
      pool.addColorStop(1, `rgba(${LAMPLIGHT}, 0)`);
      ctx.fillStyle = pool;
      ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
      ctx.restore();
    }
  });
}

function baseboard(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, color: string) {
  rect(ctx, x, y - 2, w, 2, color);
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, options?: TextOptions) {
  drawText(ctx, text, x, y, color, options);
}

/** Front-view sofa whose seat is 7px above the floor (so a seated agent rests on it). */
function sofa(ctx: CanvasRenderingContext2D, x: number, floorY: number, w: number, base: string, shade: string, light: string) {
  box(ctx, x, floorY - 19, w, 13, base);
  rect(ctx, x + 1, floorY - 18, w - 2, 1, light);
  for (let i = Math.round(w / 3); i < w - 4; i += Math.round(w / 3)) rect(ctx, x + i, floorY - 17, 1, 9, shade);
  box(ctx, x - 1, floorY - 13, 5, 12, base);
  box(ctx, x + w - 4, floorY - 13, 5, 12, base);
  box(ctx, x + 3, floorY - 8, w - 6, 6, light);
  rect(ctx, x + 4, floorY - 4, w - 8, 1, shade);
  rect(ctx, x + 1, floorY - 1, 2, 1, '0');
  rect(ctx, x + w - 3, floorY - 1, 2, 1, '0');
}

function stool(ctx: CanvasRenderingContext2D, x: number, floorY: number, color: string) {
  rect(ctx, x - 3, floorY - 6, 7, 2, color);
  rect(ctx, x - 3, floorY - 7, 7, 1, '0');
  rect(ctx, x - 2, floorY - 4, 1, 4, '2');
  rect(ctx, x + 2, floorY - 4, 1, 4, '2');
}

function lampPost(ctx: CanvasRenderingContext2D, x: number) {
  rect(ctx, x, -36, 2, 36, '2');
  rect(ctx, x - 1, -2, 4, 2, '1');
  rect(ctx, x - 4, -38, 10, 2, '2');
  rect(ctx, x - 5, -36, 4, 3, '1');
  rect(ctx, x + 3, -36, 4, 3, '1');
}

// ---------------------------------------------------------------------------------------------
// The house
// ---------------------------------------------------------------------------------------------

function homeShell(ctx: CanvasRenderingContext2D) {
  const w = HOME.w;
  const top = -FLOOR_H * 2;
  const brick = c3('521');
  const mortar = c3('410');

  // chimney first: the roof overlaps its foot
  box(ctx, hx + 170, top - 36, 12, 30, brick);
  for (let y = top - 33; y < top - 8; y += 4) rect(ctx, hx + 171, y, 10, 1, mortar);
  box(ctx, hx + 168, top - 39, 16, 4, c3('334'));

  for (const wx of [hx, hx + w - WALL]) {
    rect(ctx, wx, top, WALL, -top, brick);
    for (let y = top + 2; y < 0; y += 4) rect(ctx, wx, y, WALL, 1, mortar);
  }
  ctx.clearRect(hx + w - WALL, -32, WALL, 32); // the front door opening
  rect(ctx, hx + w - WALL - 1, -34, WALL + 2, 2, c3('210'));

  for (const y of [-FLOOR_H, top]) {
    rect(ctx, hx, y, w, SLAB, c3('321'));
    rect(ctx, hx, y, w, 1, c3('653'));
    rect(ctx, hx, y + SLAB - 1, w, 1, c3('210'));
  }
  rect(ctx, hx - 2, 0, w + 4, 3, c3('334'));

  // gable roof with tile courses
  const rise = 36;
  const eave = 9;
  for (let i = 0; i < rise; i++) {
    const half = Math.round((w / 2 + eave) * (1 - i / rise));
    const y = top - 1 - i;
    const course = i % 4 === 3 ? c3('300') : (i >> 2) % 2 ? c3('511') : c3('611');
    rect(ctx, hx + w / 2 - half, y, half * 2, 1, course);
    rect(ctx, hx + w / 2 - half, y, 2, 1, '0');
    rect(ctx, hx + w / 2 + half - 2, y, 2, 1, '0');
  }
  rect(ctx, hx - eave - 1, top - 1, w + eave * 2 + 2, 2, c3('210'));
  // attic window
  box(ctx, hx + w / 2 - 6, top - 22, 12, 12, c3('667'));
  rect(ctx, hx + w / 2 - 4, top - 20, 8, 8, c3('467'));
  rect(ctx, hx + w / 2 - 4, top - 20, 3, 3, c3('677'));
  rect(ctx, hx + w / 2, top - 20, 1, 8, c3('667'));
  rect(ctx, hx + w / 2 - 4, top - 16, 8, 1, c3('667'));

  // porch: lamp, mat, house number
  rect(ctx, hx + w, -38, 3, 1, '2');
  box(ctx, hx + w + 2, -38, 4, 5, c3('764'));
  rect(ctx, hx + w + 1, -1, 12, 1, c3('410'));
}

/** @param back the layer behind the agents @param front the one in front of them */
function homeInterior(back: CanvasRenderingContext2D, front: CanvasRenderingContext2D) {
  const L = hx + WALL;
  const R = hx + HOME.w - WALL;
  const up = -FLOOR_H;

  // ---- living room ------------------------------------------------------------------------
  striped(back, L, -ROOM_H, hx + 153 - L, ROOM_H, c3('653'), c3('764'), 8);
  rect(back, L, -13, hx + 153 - L, 13, c3('542'));
  rect(back, L, -14, hx + 153 - L, 1, c3('321'));
  baseboard(back, L, 0, hx + 153 - L, c3('321'));

  windowHole(back, WINDOW.living);
  rect(back, hx + 80, -42, 3, 17, c3('511'));
  rect(back, hx + 107, -42, 3, 17, c3('511'));
  rect(back, hx + 79, -43, 32, 1, c3('210'));
  box(back, hx + 64, -39, 11, 9, c3('764'));
  rect(back, hx + 66, -34, 7, 2, c3('142'));
  rect(back, hx + 66, -37, 7, 3, c3('467'));
  rect(back, hx + 70, -36, 2, 2, c3('774'));

  // staircase: solid steps climbing to the left
  for (let i = 0; i < 12; i++) {
    const sx = hx + 62 - 4 * (i + 1);
    const sy = -4 * (i + 1);
    rect(back, sx, sy, 4, -sy, c3('432'));
    rect(back, sx, sy, 4, 1, c3('764'));
    rect(back, sx, sy + 1, 1, -sy - 1, c3('321'));
  }
  box(back, hx + 22, -22, 10, 22, c3('321'));
  rect(back, hx + 29, -12, 1, 2, c3('764'));
  for (let i = 0; i < 12; i++) {
    const sx = hx + 62 - 4 * (i + 1);
    const sy = -4 * (i + 1);
    rect(front, sx, sy - 11, 4, 1, c3('210'));
    if (i % 3 === 0) rect(front, sx + 2, sy - 10, 1, 10, c3('210'));
  }

  // floor lamp, sofa, rug
  rect(back, hx + 69, -28, 1, 28, '2');
  rect(back, hx + 67, -1, 5, 1, '2');
  box(back, hx + 66, -33, 7, 6, c3('764'));
  rect(back, hx + 70, -1, 62, 1, c3('511'));
  rect(back, hx + 74, -1, 2, 1, c3('764'));
  rect(back, hx + 126, -1, 2, 1, c3('764'));
  sofa(back, hx + 75, 0, 42, c3('155'), c3('033'), c3('266'));

  // television on a cabinet with the game console inside
  box(back, hx + 123, -12, 26, 12, c3('432'));
  rect(back, hx + 124, -7, 24, 1, c3('210'));
  box(back, hx + 127, -6, 9, 4, c3('556'));
  rect(back, hx + 129, -4, 1, 1, c3('722'));
  rect(back, hx + 132, -4, 3, 1, c3('223'));
  box(back, hx + 124, -31, 24, 19, c3('223'));
  rect(back, hx + 125, -14, 22, 1, c3('112'));
  rect(back, hx + 143, -13, 2, 1, c3('722'));
  rect(back, hx + 133, -35, 1, 4, '2');
  rect(back, hx + 131, -37, 2, 2, '2');
  rect(back, hx + 137, -35, 1, 4, '2');
  rect(back, hx + 138, -37, 2, 2, '2');

  // ---- kitchen ----------------------------------------------------------------------------
  tiled(back, hx + 153, -ROOM_H, R - (hx + 153), ROOM_H, c3('667'), c3('556'), 6);
  rect(back, hx + 153, -13, R - (hx + 153), 13, c3('466'));
  rect(back, hx + 153, -14, R - (hx + 153), 1, c3('244'));
  baseboard(back, hx + 153, 0, R - (hx + 153), c3('244'));
  rect(back, hx + 152, -ROOM_H, 3, 12, c3('532'));

  box(back, hx + 158, -29, 13, 29, c3('667'));
  rect(back, hx + 159, -18, 11, 1, c3('445'));
  rect(back, hx + 168, -25, 1, 5, c3('334'));
  rect(back, hx + 168, -15, 1, 8, c3('334'));
  rect(back, hx + 161, -26, 2, 2, c3('722'));
  rect(back, hx + 164, -23, 2, 2, c3('750'));

  box(back, hx + 172, -43, 33, 11, c3('532'));
  rect(back, hx + 182, -42, 1, 9, c3('210'));
  rect(back, hx + 193, -42, 1, 9, c3('210'));
  rect(back, hx + 179, -37, 1, 2, c3('764'));
  rect(back, hx + 190, -37, 1, 2, c3('764'));
  rect(back, hx + 201, -37, 1, 2, c3('764'));
  box(back, hx + 175, -30, 14, 4, c3('445'));

  box(back, hx + 172, -12, 33, 12, c3('532'));
  rect(back, hx + 171, -13, 35, 2, c3('764'));
  box(back, hx + 174, -10, 13, 10, c3('334'));
  rect(back, hx + 176, -7, 9, 5, c3('112'));
  rect(back, hx + 175, -13, 12, 1, c3('112'));
  rect(back, hx + 195, -8, 1, 2, c3('764'));
  rect(back, hx + 200, -8, 1, 2, c3('764'));
  rect(back, hx + 190, -11, 1, 11, c3('210'));
  rect(back, hx + 197, -16, 1, 3, c3('445'));
  rect(back, hx + 195, -17, 3, 1, c3('445'));

  windowHole(back, WINDOW.kitchen);

  // dining table and stools in front of the diners' knees
  stool(back, hx + 204, 0, c3('722'));
  stool(back, hx + 226, 0, c3('722'));
  rect(front, hx + 209, -11, 13, 2, c3('764'));
  rect(front, hx + 209, -9, 13, 1, c3('321'));
  rect(front, hx + 215, -8, 2, 8, c3('432'));
  rect(front, hx + 212, -1, 8, 1, c3('321'));
  rect(front, hx + 214, -13, 3, 2, c3('722'));

  // ---- upstairs: studio corner and bedroom ---------------------------------------------------
  dotted(back, L, up - ROOM_H, hx + 80 - L, ROOM_H, c3('466'), c3('577'), 6, 11);
  baseboard(back, L, up, hx + 80 - L, c3('244'));
  windowHole(back, WINDOW.studio);
  rect(back, hx + 42, up - 42, 3, 21, c3('735'));
  rect(back, hx + 61, up - 42, 3, 21, c3('735'));

  // easel; what is on its canvas (10x11) is painted live
  rect(back, hx + 34, up - 22, 1, 22, c3('321'));
  rect(back, hx + 43, up - 22, 1, 22, c3('321'));
  rect(back, hx + 38, up - 26, 1, 26, c3('321'));
  box(back, hx + 33, up - 24, 12, 13, c3('777'));
  // plant on a stand
  box(back, hx + 65, up - 9, 9, 9, c3('432'));
  blit(back, PLANT, hx + 65, up - 9 - PLANT.h);

  dotted(back, hx + 80, up - ROOM_H, R - (hx + 80), ROOM_H, c3('235'), c3('457'), 7, 23);
  baseboard(back, hx + 80, up, R - (hx + 80), c3('113'));
  rect(back, hx + 79, up - ROOM_H, 3, 12, c3('223'));

  for (let k = 0; k < MAX_AGENTS / 2; k++) {
    const bx = bunkX(k);
    for (const tier of [8, 27]) {
      const y = up - tier;
      rect(back, bx + 1, y - 3, 28, 3, c3('667')); // mattress
      rect(back, bx + 1, y - 1, 28, 1, c3('445'));
      box(back, bx + 1, y - 6, 9, 4, c3('777')); // pillow
      rect(front, bx, y, 30, 2, c3('532')); // front rail
      rect(front, bx, y, 30, 1, c3('653'));
    }
    for (const px of [bx, bx + 28]) {
      rect(back, px, up - 35, 2, 35, c3('432'));
      rect(back, px, up - 35, 2, 1, c3('653'));
    }
    for (let y = up - 5; y > up - 27; y -= 5) rect(front, bx + 25, y, 4, 1, c3('321')); // ladder
    rect(front, bx + 25, up - 27, 1, 27, c3('321'));
  }

  // landing rail at the top of the stairs
  rect(front, hx + 6, up - 12, 16, 1, c3('210'));
  for (let i = 0; i < 4; i++) rect(front, hx + 7 + i * 4, up - 11, 1, 11, c3('321'));
  rect(front, hx + 21, up - 13, 2, 13, c3('210'));
}

// ---------------------------------------------------------------------------------------------
// The office
// ---------------------------------------------------------------------------------------------

function officeShell(ctx: CanvasRenderingContext2D) {
  const w = OFFICE.w;
  const top = -FLOOR_H * 3;

  for (const wx of [ox, ox + w - WALL]) {
    rect(ctx, wx, top, WALL, -top, c3('334'));
    rect(ctx, wx, top, 1, -top, c3('445'));
    for (let y = top + 11; y < 0; y += 12) rect(ctx, wx, y, WALL, 1, c3('223'));
  }
  ctx.clearRect(ox, -32, WALL, 32); // entrance
  rect(ctx, ox - 1, -34, WALL + 2, 2, c3('112'));

  for (let floor = 1; floor <= 3; floor++) {
    const y = -FLOOR_H * floor;
    rect(ctx, ox - (floor === 3 ? 3 : 0), y, w + (floor === 3 ? 6 : 0), SLAB, c3('223'));
    rect(ctx, ox - (floor === 3 ? 3 : 0), y, w + (floor === 3 ? 6 : 0), 1, c3('445'));
  }
  rect(ctx, ox - 2, 0, w + 4, 3, c3('223'));

  // entrance canopy and sign
  rect(ctx, ox - 16, -37, 16, 3, c3('511'));
  for (let i = 0; i < 16; i += 4) rect(ctx, ox - 16 + i, -37, 2, 3, c3('777'));
  rect(ctx, ox - 15, -34, 1, 3, '2');
  box(ctx, ox - 31, -77, 31, 12, c3('013'));
  rect(ctx, ox - 31, -79, 31, 1, '2');
  label(ctx, 'ОФИС', ox - 28, -74, c3('774'));

  // ---- roof --------------------------------------------------------------------------------
  // lift head-house
  box(ctx, ox + 5, top - 38, 30, 38, c3('445'));
  rect(ctx, ox + 3, top - 40, 34, 3, c3('223'));
  rect(ctx, ox + 6, top - 37, 28, 1, c3('556'));
  box(ctx, LIFT.x - 11, top - 33, 22, 33, c3('223'));
  rect(ctx, LIFT.x - 9, top - 31, 18, 31, c3('001'));
  // air conditioners
  for (const ax of [ox + 44, ox + 67]) {
    box(ctx, ax, top - 11, 19, 11, c3('556'));
    box(ctx, ax + 2, top - 9, 9, 7, c3('334'));
    rect(ctx, ax + 13, top - 8, 4, 1, c3('334'));
    rect(ctx, ax + 13, top - 6, 4, 1, c3('334'));
  }
  // communications console
  box(ctx, ox + 108, top - 12, 100, 12, c3('334'));
  rect(ctx, ox + 108, top - 13, 100, 2, c3('556'));
  for (let i = 0; i < 6; i++) {
    box(ctx, ox + 112 + i * 16, top - 22, 12, 9, c3('223'));
    rect(ctx, ox + 117 + i * 16, top - 13, 2, 1, c3('223'));
    rect(ctx, ox + 111 + i * 16, top - 8, 6, 1, c3('223'));
    rect(ctx, ox + 119 + i * 16, top - 8, 1, 1, c3('722'));
    rect(ctx, ox + 121 + i * 16, top - 8, 1, 1, c3('362'));
  }
  // dish
  rect(ctx, ox + 227, top - 14, 4, 14, c3('334'));
  rect(ctx, ox + 222, top - 2, 14, 2, c3('223'));
  blit(ctx, makeDish(), ox + 217, top - 33);
  // antenna mast
  rect(ctx, ox + 252, top - 46, 1, 46, c3('445'));
  rect(ctx, ox + 256, top - 46, 1, 46, c3('445'));
  for (let y = top - 44; y < top - 2; y += 6) {
    rect(ctx, ox + 253, y, 3, 1, c3('445'));
    rect(ctx, ox + 253, y + 2, 1, 1, c3('334'));
    rect(ctx, ox + 254, y + 3, 1, 1, c3('334'));
    rect(ctx, ox + 255, y + 4, 1, 1, c3('334'));
  }
  rect(ctx, ox + 250, top - 2, 9, 2, c3('223'));
  // billboard frame (the neon letters are drawn live)
  rect(ctx, ox + 270, top - 18, 2, 18, c3('223'));
  rect(ctx, ox + 328, top - 18, 2, 18, c3('223'));
  box(ctx, ox + 262, top - 37, 76, 20, c3('012'));
}

/** @param name what is written over the door: the number of the floor */
function liftBay(back: CanvasRenderingContext2D, floorY: number, name: string) {
  rect(back, ox + WALL, floorY - ROOM_H, 30, ROOM_H, c3('445'));
  rect(back, ox + WALL, floorY - ROOM_H, 30, 1, c3('334'));
  baseboard(back, ox + WALL, floorY, 30, c3('223'));
  box(back, LIFT.x - 11, floorY - 33, 22, 33, c3('223')); // door frame
  rect(back, LIFT.x - 9, floorY - 31, 18, 31, c3('001')); // the dark shaft behind the doors
  box(back, LIFT.x - 5, floorY - 41, 10, 7, c3('001'));
  label(back, name, LIFT.x, floorY - 41 + 0, c3('750'), { align: 'center' });
}

function officeInterior(back: CanvasRenderingContext2D, front: CanvasRenderingContext2D) {
  const L = ox + WALL;
  const R = ox + OFFICE.w - WALL;

  // ---- ground floor: lounge and robot bay ---------------------------------------------------
  liftBay(back, 0, '1');
  // (every back wall runs up to the next one: the only holes in the rooms' layer are the windows)
  rect(back, ox + 34, -ROOM_H, 135, ROOM_H, c3('355'));
  rect(back, ox + 34, -14, 135, 14, c3('244'));
  rect(back, ox + 34, -15, 135, 1, c3('133'));
  baseboard(back, ox + 34, 0, 135, c3('133'));
  windowHole(back, WINDOW.lounge);

  // shelf with mugs, counter with the coffee machine
  rect(back, ox + 38, -34, 36, 1, c3('321'));
  for (let i = 0; i < 6; i++) rect(back, ox + 40 + i * 6, -37, 3, 3, [c3('722'), c3('750'), c3('247'), c3('777'), c3('362'), c3('735')][i]);
  box(back, ox + 37, -12, 38, 12, c3('432'));
  rect(back, ox + 36, -13, 40, 2, c3('764'));
  rect(back, ox + 49, -10, 1, 9, c3('210'));
  rect(back, ox + 62, -10, 1, 9, c3('210'));
  box(back, ox + 40, -25, 11, 12, c3('223'));
  rect(back, ox + 42, -23, 7, 3, c3('445'));
  rect(back, ox + 43, -18, 5, 4, c3('001'));
  rect(back, ox + 48, -23, 1, 1, c3('722'));
  box(back, ox + 56, -21, 14, 8, c3('556'));
  rect(back, ox + 58, -19, 7, 4, c3('112'));
  rect(back, ox + 67, -19, 1, 1, c3('362'));
  // water cooler
  box(back, ox + 77, -14, 8, 14, c3('667'));
  rect(back, ox + 79, -10, 1, 1, c3('247'));
  rect(back, ox + 82, -10, 1, 1, c3('722'));
  box(back, ox + 78, -23, 6, 9, c3('467'));
  rect(back, ox + 79, -22, 1, 5, c3('677'));

  sofa(back, ox + 90, 0, 42, c3('730'), c3('510'), c3('751'));
  sofa(back, ox + 137, 0, 13, c3('526'), c3('304'), c3('637'));
  blit(back, TALL_PLANT, ox + 153, -TALL_PLANT.h);
  box(back, ox + 134, -40, 12, 12, c3('777')); // wall clock face (hands are drawn live)
  rect(back, ox + 166, -ROOM_H, 3, 12, c3('223'));

  // robot bay
  rect(back, ox + 169, -ROOM_H, R - (ox + 169), ROOM_H, c3('334'));
  for (let i = 0; i < R - (ox + 169); i += 8) {
    rect(back, ox + 169 + i, -ROOM_H, 4, 3, c3('750'));
    rect(back, ox + 173 + i, -ROOM_H, 4, 3, c3('112'));
  }
  rect(back, ox + 169, -16, R - (ox + 169), 16, c3('223'));
  rect(back, ox + 169, -17, R - (ox + 169), 1, c3('445'));
  label(back, 'БОТ-ЦЕХ', ox + 186, -38, c3('445'), { scale: 2 });
  for (let i = 0; i < MAX_BOTS; i++) {
    const bx = botX(i);
    rect(back, bx - 6, -1, 12, 1, c3('750')); // parking pad
    rect(back, bx - 2, -1, 4, 1, c3('112'));
    rect(back, bx + 9, -9, 2, 9, c3('445')); // terminal post
    box(back, bx + 6, -16, 8, 8, c3('112'));
  }
  // garage shutter the robots come out of
  box(back, ox + 320, -30, 19, 30, c3('445'));
  for (let y = -27; y < -1; y += 3) rect(back, ox + 321, y, 17, 1, c3('223'));
  rect(back, ox + 319, -33, 21, 3, c3('750'));
  for (let i = 0; i < 21; i += 6) rect(back, ox + 319 + i, -33, 3, 3, c3('112'));

  // ---- first floor: development ---------------------------------------------------------------
  const d = -FLOOR_H;
  liftBay(back, d, '2');
  rect(back, ox + 34, d - ROOM_H, R - (ox + 34), ROOM_H, c3('456'));
  rect(back, ox + 34, d - 15, R - (ox + 34), 15, c3('345'));
  rect(back, ox + 34, d - 16, R - (ox + 34), 1, c3('234'));
  baseboard(back, ox + 34, d, R - (ox + 34), c3('234'));
  blit(back, PLANT, ox + 35, d - PLANT.h);
  for (let i = 0; i < MAX_AGENTS; i++) {
    const cx = deskX(i);
    windowHole(back, WINDOW.desks[i]);
    blit(back, CHAIR, cx - 8, d - CHAIR.h);
    // desk in front of the sitter: top, drawer, monitor, keyboard
    rect(front, cx + 3, d - 10, 26, 2, c3('764'));
    rect(front, cx + 3, d - 8, 26, 1, c3('321'));
    rect(front, cx + 4, d - 7, 1, 7, c3('432'));
    box(front, cx + 19, d - 8, 9, 8, c3('532'));
    rect(front, cx + 22, d - 5, 3, 1, c3('764'));
    rect(front, cx + 5, d - 11, 7, 1, c3('223'));
    box(front, cx + 13, d - 22, 14, 11, c3('556'));
    rect(front, cx + 14, d - 21, 12, 1, c3('667'));
    rect(front, cx + 18, d - 11, 4, 1, c3('334'));
    // a personal touch on every desk
    const trinket = [c3('722'), c3('750'), c3('362'), c3('735'), c3('247'), c3('637'), c3('277'), c3('777')][i];
    rect(front, cx + 27, d - 13, 2, 3, trinket);
  }

  // ---- second floor: archive, server room, whiteboard ---------------------------------------
  const s = -FLOOR_H * 2;
  liftBay(back, s, '3');

  striped(back, ox + 34, s - ROOM_H, 115, ROOM_H, c3('542'), c3('431'), 10);
  baseboard(back, ox + 34, s, 115, c3('210'));
  const spines = [c3('722'), c3('247'), c3('362'), c3('750'), c3('637'), c3('155'), c3('667'), c3('511'), c3('125'), c3('735')];
  const random = seededRandom(7);
  for (let u = 0; u < 4; u++) {
    const bx = ox + 38 + u * 27;
    box(back, bx, s - 38, 26, 38, c3('321'));
    for (let shelf = 0; shelf < 4; shelf++) {
      const sy = s - 37 + shelf * 9;
      rect(back, bx + 1, sy, 24, 8, c3('210'));
      let x = bx + 1;
      while (x < bx + 24) {
        const wide = 1 + Math.floor(random() * 2);
        const tall = 5 + Math.floor(random() * 3);
        if (random() < 0.88) rect(back, x, sy + 8 - tall, Math.min(wide, bx + 25 - x), tall, spines[Math.floor(random() * spines.length)]);
        x += wide + (random() < 0.25 ? 1 : 0);
      }
      rect(back, bx + 1, sy + 8, 24, 1, c3('432'));
    }
  }
  rect(back, ox + 146, s - ROOM_H, 3, 12, c3('210'));

  rect(back, ox + 149, s - ROOM_H, 104, ROOM_H, c3('112'));
  for (let i = 0; i < 102; i += 17) rect(back, ox + 149 + i, s - ROOM_H, 1, ROOM_H, c3('123'));
  rect(back, ox + 149, s - 2, 104, 2, c3('033'));
  rect(back, ox + 149, s - 41, 104, 2, c3('223'));
  for (let i = 0; i < 6; i++) {
    const rx = ox + 153 + i * 16;
    box(back, rx, s - 37, 14, 37, c3('001'));
    rect(back, rx + 1, s - 36, 12, 1, c3('223'));
    for (let y = s - 33; y < s - 3; y += 5) rect(back, rx + 2, y, 10, 3, c3('112'));
    rect(back, rx + 3 + (i % 3) * 3, s - 39, 1, 2, [c3('722'), c3('750'), c3('247')][i % 3]); // cable up to the tray
  }
  rect(back, ox + 250, s - ROOM_H, 3, 12, c3('223'));

  rect(back, ox + 253, s - ROOM_H, R - (ox + 253), ROOM_H, c3('566'));
  rect(back, ox + 253, s - 13, R - (ox + 253), 13, c3('355'));
  rect(back, ox + 253, s - 14, R - (ox + 253), 1, c3('244'));
  baseboard(back, ox + 253, s, R - (ox + 253), c3('244'));
  box(back, ox + 261, s - 40, 66, 26, c3('445'));
  rect(back, ox + 263, s - 38, 62, 22, c3('777'));
  rect(back, ox + 262, s - 14, 64, 2, c3('334'));
  rect(back, ox + 268, s - 13, 3, 1, c3('722'));
  rect(back, ox + 273, s - 13, 3, 1, c3('247'));
  for (let i = 0; i < 4; i++) rect(back, ox + 255, s - 38 + i * 6, 4, 4, [c3('774'), c3('735'), c3('574'), c3('467')][i]);
  blit(back, TALL_PLANT, ox + 328, s - TALL_PLANT.h);
}

// ---------------------------------------------------------------------------------------------
// The street between them
// ---------------------------------------------------------------------------------------------

/** The park hedge and the flower bed by season: their greens, what blooms on them and how thickly. */
const GREENERY = {
  spring: { hedge: c3('252'), top: c3('473'), blooms: [c3('735'), c3('774'), c3('777'), c3('756')], share: 0.34, stalks: c3('252'), bed: [c3('722'), c3('774'), c3('735')] },
  summer: { hedge: c3('142'), top: c3('362'), blooms: [c3('735'), c3('774'), c3('777'), c3('722')], share: 0.22, stalks: c3('142'), bed: [c3('722'), c3('774'), c3('735')] },
  autumn: { hedge: c3('331'), top: c3('552'), blooms: [c3('740'), c3('620')], share: 0.12, stalks: c3('431'), bed: [c3('620'), c3('431'), c3('740')] },
  winter: { hedge: c3('321'), top: c3('432'), blooms: [], share: 0, stalks: null, bed: [] },
};

/** Where the trees stand, with the seed each one grows from. */
const TREES = [[-128, 2], [-70, 9], [-12, 5], [312, 3], [427, 8], [988, 4], [1046, 6], [1110, 1]];
/** The café tables: each stands under an umbrella. */
const CAFE_TABLES = [504, 528];
/** The striped awning over the counter of the café. */
const KIOSK_AWNING = { x: 456, w: 38 };
/**
 * What stands on the front layer under a roof that is on the back one: spans of world x. The snow
 * pass looks at a layer at a time, and has to be told what another layer keeps the snow off.
 */
const ROOFED_IN_FRONT: Array<[number, number]> = [...CAFE_TABLES.map((x): [number, number] => [x - 11, x + 11]), [KIOSK_AWNING.x, KIOSK_AWNING.x + KIOSK_AWNING.w - 1]];

function town(back: CanvasRenderingContext2D, front: CanvasRenderingContext2D, look: {season: 'winter'|'spring'|'summer'|'autumn'}) {
  const green = GREENERY[look.season];

  // trees beyond both ends of the street and around the park
  for (const [x, seed] of TREES) {
    const tree = makeTree(seed, look.season);
    blit(back, tree, x - (tree.w >> 1), -tree.h);
    if (look.season === 'autumn') {
      // what has fallen already lies around the trunk
      const fallen = seededRandom(seed + 40);
      for (let i = 0; i < 9; i++) rect(back, x - 17 + Math.floor(fallen() * 34), -1, 1, 1, [c3('740'), c3('620'), c3('762'), c3('511')][Math.floor(fallen() * 4)]);
    }
  }

  // picket fence and mailbox by the house
  for (let x = 284; x < 300; x += 4) {
    rect(back, x, -9, 2, 9, c3('667'));
    rect(back, x, -10, 2, 1, c3('445'));
  }
  rect(back, 283, -6, 17, 1, c3('556'));
  rect(back, 292, -13, 1, 13, '2');
  box(back, 289, -18, 8, 6, c3('511'));
  rect(back, 295, -17, 1, 2, c3('774'));

  // park hedge, with whatever blooms on it this season
  rect(back, 300, -6, 152, 6, green.hedge);
  rect(back, 300, -7, 152, 1, green.top);
  const random = seededRandom(5);
  for (let x = 301; x < 451; x += 3) {
    if (random() < 0.5) rect(back, x, -7 - (random() < 0.4 ? 1 : 0), 2, 1, green.top);
    if (random() < green.share) rect(back, x, -5 + Math.floor(random() * 3), 1, 1, green.blooms[Math.floor(random() * green.blooms.length)]);
  }

  // bench
  rect(back, 326, -16, 28, 2, c3('542'));
  rect(back, 326, -13, 28, 2, c3('542'));
  rect(back, 326, -8, 28, 2, c3('653'));
  rect(back, 326, -6, 28, 1, c3('321'));
  for (const bx of [328, 350]) {
    rect(back, bx, -17, 2, 17, '2');
  }

  lampPost(back, 360);
  lampPost(back, 446);
  lampPost(back, 611);

  // fountain basin (the water is drawn live)
  box(back, 371, -9, 38, 9, c3('445'));
  rect(back, 370, -10, 40, 2, c3('667'));
  rect(back, 372, -8, 36, 1, c3('247'));
  rect(back, 388, -20, 4, 12, c3('556'));
  rect(back, 388, -20, 1, 12, c3('667'));
  box(back, 383, -23, 14, 4, c3('556'));

  // flower bed: in winter only the earth
  box(back, 434, -5, 14, 5, c3('321'));
  for (let i = 0; i < 6 && green.stalks; i++) {
    rect(back, 435 + i * 2, -8 - (i % 2), 1, 3 + (i % 2), green.stalks);
    rect(back, 435 + i * 2, -9 - (i % 2), 1, 1, green.bed[i % green.bed.length]);
  }

  // café kiosk
  box(back, 458, -31, 34, 31, c3('764'));
  rect(back, 459, -8, 32, 7, c3('653'));
  box(back, 462, -26, 22, 12, c3('210'));
  rect(back, 464, -24, 18, 8, c3('421'));
  rect(back, 469, -21, 5, 5, c3('653')); // the barista
  rect(back, 469, -23, 5, 2, c3('210'));
  rect(back, 468, -16, 7, 2, c3('777'));
  rect(back, 460, -15, 26, 2, c3('432'));
  rect(back, 478, -18, 2, 3, c3('777'));
  box(back, 486, -24, 5, 9, c3('013'));
  rect(back, 487, -22, 3, 1, c3('667'));
  rect(back, 487, -20, 3, 1, c3('667'));
  for (let i = 0; i < KIOSK_AWNING.w; i += 4) {
    rect(back, KIOSK_AWNING.x + i, -37, 4, 6, (i >> 2) % 2 ? c3('777') : c3('611'));
    rect(back, KIOSK_AWNING.x + 1 + i, -31, 2, 1, (i >> 2) % 2 ? c3('777') : c3('611'));
  }
  rect(back, KIOSK_AWNING.x, -38, KIOSK_AWNING.w, 1, '0');
  box(back, 461, -51, 28, 12, c3('410'));
  label(back, 'КОФЕ', 464, -48, c3('774'));
  rect(back, 474, -39, 2, 1, c3('210'));

  // café tables with umbrellas; table tops go in front of the sitters' knees
  for (const tx of CAFE_TABLES) {
    rect(back, tx, -38, 1, 30, '3');
    for (let i = 0; i < 6; i++) {
      rect(back, tx - 11 + i, -39 - i, 23 - i * 2, 1, i % 2 ? c3('777') : c3('155'));
    }
    rect(back, tx - 11, -38, 23, 1, c3('033'));
    for (const cx of [tx - 7, tx + 7]) {
      rect(back, cx - 3, -6, 7, 1, '2');
      rect(back, cx - 2, -5, 1, 5, '2');
      rect(back, cx + 2, -5, 1, 5, '2');
      rect(back, cx + (cx < tx ? -3 : 3), -15, 1, 9, '2');
    }
    rect(front, tx - 4, -11, 9, 1, c3('667'));
    rect(front, tx - 4, -10, 9, 1, c3('334'));
    rect(front, tx, -9, 1, 9, c3('334'));
    rect(front, tx - 2, -1, 5, 1, c3('223'));
  }

  // arcade pavilion
  dotted(back, 540, -40, 66, 40, c3('203'), c3('415'), 6, 31);
  for (let x = 540; x < 606; x += 4) rect(back, x, -2, 4, 2, ((x - 540) >> 2) % 2 ? c3('112') : c3('445'));
  rect(back, 540, -40, 2, 40, c3('112'));
  rect(back, 604, -40, 2, 40, c3('112'));
  rect(back, 537, -44, 72, 4, c3('112'));
  rect(back, 537, -44, 72, 1, c3('415'));
  box(back, 549, -57, 48, 13, c3('001'));
  const cabinets = [c3('125'), c3('511'), c3('142')];
  for (let i = 0; i < 3; i++) {
    const cx = 550 + i * 18;
    box(back, cx, -27, 13, 27, cabinets[i]);
    rect(back, cx + 1, -26, 11, 3, c3('774'));
    box(back, cx + 1, -22, 11, 10, c3('001'));
    rect(back, cx + 1, -12, 11, 3, c3('223'));
    rect(back, cx + 3, -12, 1, 1, c3('722'));
    rect(back, cx + 7, -11, 1, 1, c3('774'));
    rect(back, cx + 9, -11, 1, 1, c3('277'));
    box(back, cx + 4, -7, 5, 6, c3('112'));
  }

  const bush = makeBush(12, look.season);
  blit(front, bush, 290, -bush.h + 1);
  const bush2 = makeBush(19, look.season);
  blit(front, bush2, 447, -bush2.h + 1);
}

const SNOW = [255, 255, 255];
const SNOW_UNDER = [219, 219, 255];

/** Snow falls past what is no thicker than this, in pixels: a bough, a rail, the arm of a lamp. */
const THIN = 2;

/**
 * Snow lies on whatever faces the sky. Going down every column of an outdoor layer, it settles on
 * the top of each thing it meets and stops at the first one that is more than THIN: so it lies
 * on the roofs and on what stands in the open, on every bough of a bare tree and on the hedge under
 * it, but not under a roof or a crown in leaf. It is two pixels deep on a broad surface, one on a
 * narrow one. (The street is not on these layers: its snow is the renderer's.)
 * @param layer flat art, not finished yet
 * @param dry spans of world x that something on another layer keeps the snow off
 */
function snowOn(layer: Layer, dry: Array<[number, number]> = []) {
  const { width } = layer.canvas;
  // (what begins at street level is the foot of a wall, not a surface)
  const bottom = ORIGIN_Y - 1;
  const image = layer.ctx.getImageData(0, 0, width, bottom);
  const { data } = image;
  const painted = (x: number, y: number) => data[(y * width + x) * 4 + 3] !== 0;

  /** for every column: the rows where snow settles, from the top down */
  const tops = Array.from({ length: width }, (_, x) => {
    const rows: number[] = [];
    if (dry.some(([from, to]) => x - MARGIN >= from && x - MARGIN <= to)) return rows;
    let y = 0;
    while (y < bottom) {
      while (y < bottom && !painted(x, y)) y++;
      if (y >= bottom) break;
      const top = y;
      while (y < bottom && painted(x, y)) y++;
      rows.push(top);
      if (y - top > THIN) break;
    }
    return rows;
  });

  /** @param color its red, green and blue: SNOW or SNOW_UNDER */
  const put = (x: number, y: number, color: number[]) => {
    // only into the air: a flake never replaces what is painted
    if (y >= 0 && !painted(x, y)) data.set([...color, 255], (y * width + x) * 4);
  };
  const levelWith = (x: number, y: number) => x >= 0 && x < width && tops[x].some(row => Math.abs(row - y) <= 1);
  // (the list is complete before the first flake is put: snow does not settle on snow)
  tops.forEach((rows, x) => {
    rows.forEach((y, under) => {
      const left = levelWith(x - 1, y);
      const right = levelWith(x + 1, y);
      // below the topmost thing, snow holds on what has some width: not on the single pixels of a
      // lattice or of a twig's tip, or a mast would be more snow than mast
      if (under > 0 && !left && !right) return;
      if (left && right) {
        put(x, y - 2, SNOW);
        put(x, y - 1, SNOW_UNDER);
      } else {
        put(x, y - 1, SNOW);
      }
    });
  });
  layer.ctx.putImageData(image, 0, 0);
}

/** Office parapet: a low wall in front of whoever stands on the roof. */
function roofEdge(front: CanvasRenderingContext2D) {
  const top = -FLOOR_H * 3;
  rect(front, ox - 3, top - 3, OFFICE.w + 6, 3, c3('334'));
  rect(front, ox - 3, top - 3, OFFICE.w + 6, 1, c3('556'));
}

function copyOf(layer: Layer): Layer {
  const copy = makeLayer();
  copy.ctx.drawImage(layer.canvas, -MARGIN, -ORIGIN_Y);
  return copy;
}

/** Puts a finished layer onto the machine's colours once, with the pattern anchored to the world. */
function settle(layer: Layer, quantize: Quantizer) {
  const { width, height } = layer.canvas;
  const image = layer.ctx.getImageData(0, 0, width, height);
  quantize(image.data, width, -MARGIN, -ORIGIN_Y);
  layer.ctx.putImageData(image, 0, 0);
}

/**
 * @param look what the year has done to the town:
 *        the season its trees and beds are in, and whether snow lies on it
 * @returns
 *          `inLit` is null on a machine without painted light: there a lamp is only its fitting
 */
export function buildScenery(machine: import('../gfx/machines.ts').Machine, look: {season: 'winter'|'spring'|'summer'|'autumn', snow: boolean}): {outBack: HTMLCanvasElement, inBack: HTMLCanvasElement, inLit: HTMLCanvasElement|null, inFront: HTMLCanvasElement, outFront: HTMLCanvasElement} {
  const outBack = makeLayer();
  const inBack = makeLayer();
  const inFront = makeLayer();
  const outFront = makeLayer();

  town(outBack.ctx, outFront.ctx, look);
  homeShell(outBack.ctx);
  officeShell(outBack.ctx);
  roofEdge(outFront.ctx);
  homeInterior(inBack.ctx, inFront.ctx);
  officeInterior(inBack.ctx, inFront.ctx);
  if (look.snow) {
    snowOn(outBack);
    snowOn(outFront, ROOFED_IN_FRONT);
  }

  const layers = [outBack, inBack, inFront, outFront];
  for (const layer of layers) finishSurfaces(layer.canvas, machine.surfaces);

  let inLit: Layer|null = null;
  if (machine.light.rooms) {
    shadeRooms(inBack.ctx);
    inLit = copyOf(inBack);
    lampPools(inLit.ctx);
    lampFittings(inLit.ctx, true);
    lampFittings(inBack.ctx, false);
    layers.push(inLit);
  } else {
    lampFittings(inBack.ctx, true);
  }

  // light is painted in smooth colours; a machine that dithers gets its patterns here, once
  if (machine.dithers) for (const layer of layers) settle(layer, quantizerFor(machine.colors));

  return {
    outBack: outBack.canvas, inBack: inBack.canvas, inLit: inLit && inLit.canvas, inFront: inFront.canvas, outFront: outFront.canvas,
  };
}
