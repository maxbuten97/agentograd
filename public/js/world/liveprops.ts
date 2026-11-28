/**
 * The parts of the town that move: screens, doors, lights, water, smoke, neon.
 * Each function paints one layer and is called every frame with world coordinates.
 * `scene` comes from the director and says what is in use (see Director.emptyScene).
 */

import { c3 } from '../gfx/palette.ts';
import { rect, box, blit, softLight, noise } from '../gfx/pixels.ts';
import { drawText, textWidth, fitText } from '../gfx/font.ts';
import { PIGEON } from '../gfx/props.ts';
import { paintingAt } from '../gfx/paintings.ts';
import { HOME, OFFICE, LIFT, LEVELS, FLOOR_H, MAX_AGENTS, MAX_BOTS, deskX, botX } from './map.ts';
import { signAt } from '../sim/roofsign.ts';
import type { Scene, Director } from '../sim/director.ts';
import type { Air } from '../sim/weather.ts';

const hx = HOME.x;
const ox = OFFICE.x;
const ROOF = -FLOOR_H * 3;

/** Which of `count` animation frames is showing at time `t` when they change `rate` times a second. */
const tick = (t: number, rate: number, count: number) => ((Math.floor(t * rate) % count) + count) % count;

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) rect(ctx, Math.round(x0 + ((x1 - x0) * i) / steps), Math.round(y0 + ((y1 - y0) * i) / steps), 1, 1, color);
}

function steam(ctx: CanvasRenderingContext2D, x: number, y: number, t: number, color: string) {
  for (let k = 0; k < 3; k++) {
    const age = (t * 0.9 + k / 3) % 1;
    rect(ctx, x + k * 2 + Math.round(Math.sin(age * 6 + k) * 1.2), y - Math.round(age * 8), 1, 1, color);
  }
}

/** @param level the level the door is on: a key of LEVELS @param open how far it is open, 0..1 */
function liftDoor(ctx: CanvasRenderingContext2D, level: string, open: number) {
  const floorY = LEVELS[level].y;
  const gap = Math.round(9 * Math.min(1, open));
  if (gap > 0) {
    rect(ctx, LIFT.x - gap, floorY - 31, gap * 2, 31, c3('653'));
    rect(ctx, LIFT.x - gap, floorY - 12, gap * 2, 1, c3('432'));
  }
  const leaf = 9 - gap;
  if (leaf > 0) {
    rect(ctx, LIFT.x - 9, floorY - 31, leaf, 31, c3('556'));
    rect(ctx, LIFT.x + 9 - leaf, floorY - 31, leaf, 31, c3('556'));
    rect(ctx, LIFT.x - 10 + leaf, floorY - 31, 1, 31, c3('334'));
    rect(ctx, LIFT.x + 9 - leaf, floorY - 31, 1, 31, c3('334'));
  }
}

// ---------------------------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------------------------

/**
 * A 10x7 desk monitor.
 * @param mode what it shows: see Scene.desks (sim/director.ts)
 * @param t seconds
 * @param seed which monitor it is: every one shows its own lines
 */
function monitor(ctx: CanvasRenderingContext2D, x: number, y: number, mode: string, t: number, seed: number) {
  switch (mode) {
    case 'code':
    case 'term': {
      const code = mode === 'code';
      rect(ctx, x, y, 10, 7, code ? c3('013') : c3('010'));
      const first = Math.floor(t * (code ? 5 : 3)) + seed * 11;
      for (let row = 0; row < 3; row++) {
        const n = first + row;
        const indent = code ? Math.floor(noise(n, 1, seed) * 3) : 0;
        const length = 2 + Math.floor(noise(n, 2, seed) * 6);
        const ink = code ? [c3('277'), c3('574'), c3('774'), c3('757')][Math.floor(noise(n, 3, seed) * 4)] : c3('362');
        rect(ctx, x + 1 + indent, y + 1 + row * 2, Math.min(length, 8 - indent), 1, ink);
      }
      if (!code && tick(t, 2, 2)) rect(ctx, x + 8, y + 5, 1, 1, c3('574'));
      break;
    }
    case 'doc': {
      rect(ctx, x, y, 10, 7, c3('667'));
      const page = Math.floor(t * 0.6) + seed;
      for (let row = 0; row < 3; row++) rect(ctx, x + 1, y + 1 + row * 2, 4 + Math.floor(noise(page, row, seed) * 5), 1, c3('334'));
      break;
    }
    case 'think':
      rect(ctx, x, y, 10, 7, c3('013'));
      for (let k = 0; k < 3; k++) rect(ctx, x + 2 + k * 3, y + 3, 1, 1, tick(t, 3, 3) === k ? c3('777') : c3('235'));
      break;
    case 'bots':
      rect(ctx, x, y, 10, 7, c3('013'));
      for (let k = 0; k < 2; k++) {
        rect(ctx, x + 1 + k * 5, y + 2, 3, 3, c3('556'));
        rect(ctx, x + 2 + k * 5, y + 3, 1, 1, tick(t + k * 0.3, 2, 2) ? c3('277') : c3('013'));
      }
      break;
    case 'alert':
      rect(ctx, x, y, 10, 7, tick(t, 3, 2) ? c3('722') : c3('750'));
      rect(ctx, x + 4, y + 1, 2, 3, c3('777'));
      rect(ctx, x + 4, y + 5, 2, 1, c3('777'));
      break;
    case 'idle': {
      rect(ctx, x, y, 10, 7, c3('012'));
      const px = Math.abs(((t * 5 + seed * 3) % 16) - 8);
      const py = Math.abs(((t * 3 + seed) % 10) - 5);
      rect(ctx, x + 1 + Math.round(px), y + 1 + Math.round(py), 1, 1, c3('277'));
      break;
    }
    default:
      rect(ctx, x, y, 10, 7, c3('012'));
      rect(ctx, x + 1, y + 1, 2, 1, c3('123'));
  }
}

function television(ctx: CanvasRenderingContext2D, mode: Scene['tv'], t: number) {
  const x = hx + 126;
  const y = -29;
  if (mode === 'game') {
    rect(ctx, x, y, 20, 14, c3('247'));
    rect(ctx, x + 3 + tick(t, 0.7, 12), y + 2, 4, 2, c3('777'));
    rect(ctx, x, y + 10, 20, 2, c3('142'));
    rect(ctx, x, y + 12, 20, 2, c3('421'));
    rect(ctx, x + 12, y + 7, 4, 3, c3('532'));
    for (const cx of [6, 10, 17]) if (tick(t + cx, 2, 3)) rect(ctx, x + cx, y + 5, 1, 2, c3('774'));
    const heroX = x + 1 + Math.floor((t * 5) % 17);
    const jump = Math.round(Math.abs(Math.sin(t * 5)) * 4);
    rect(ctx, heroX, y + 7 - jump, 2, 3, c3('722'));
    rect(ctx, heroX, y + 7 - jump, 2, 1, c3('764'));
  } else if (mode === 'show') {
    rect(ctx, x, y, 20, 14, c3('125'));
    rect(ctx, x + 12, y + 2, 6, 4, c3('247'));
    rect(ctx, x + 3, y + 3, 6, 6, c3('764'));
    rect(ctx, x + 3, y + 2, 6, 2, c3('210'));
    rect(ctx, x + 2, y + 9, 8, 3, c3('511'));
    rect(ctx, x + 5, y + 7, 2, 1, tick(t, 5, 2) ? c3('300') : c3('764'));
    rect(ctx, x, y + 12, 20, 2, c3('777'));
    for (let k = 0; k < 4; k++) rect(ctx, x + ((k * 6 + 20 - tick(t, 6, 24)) % 20), y + 12, 3, 1, c3('223'));
  } else {
    rect(ctx, x, y, 20, 14, c3('012'));
    rect(ctx, x + 2, y + 2, 4, 1, c3('123'));
    rect(ctx, x + 2, y + 3, 1, 3, c3('123'));
  }
}

/**
 * What gets written on the board, a stroke at a time: where on the board a stroke is, its size, and its
 * colour on the grid (gfx/palette.ts c3).
 */
const BOARD_STROKES: Array<[x: number, y: number, w: number, h: number, color: string]> = [
  [3, 3, 14, 1, '125'], [3, 5, 9, 1, '334'],
  [4, 9, 12, 1, '125'], [4, 15, 12, 1, '125'], [4, 9, 1, 7, '125'], [15, 9, 1, 7, '125'],
  [17, 12, 7, 1, '722'], [22, 11, 1, 3, '722'],
  [25, 9, 12, 1, '125'], [25, 15, 12, 1, '125'], [25, 9, 1, 7, '125'], [36, 9, 1, 7, '125'],
  [38, 12, 7, 1, '722'], [43, 11, 1, 3, '722'],
  [46, 9, 12, 1, '142'], [46, 15, 12, 1, '142'], [46, 9, 1, 7, '142'], [57, 9, 1, 7, '142'],
  [6, 11, 7, 1, '334'], [6, 13, 5, 1, '334'], [27, 11, 6, 1, '334'], [27, 13, 8, 1, '334'], [48, 11, 7, 1, '334'], [48, 13, 4, 1, '334'],
  [40, 3, 2, 4, '142'], [43, 2, 2, 5, '142'], [46, 4, 2, 3, '142'], [49, 1, 2, 6, '722'], [39, 7, 13, 1, '334'],
  [4, 18, 20, 1, '334'], [4, 20, 14, 1, '334'], [30, 18, 4, 3, '750'], [36, 18, 16, 1, '334'], [36, 20, 9, 1, '334'],
];

function whiteboard(ctx: CanvasRenderingContext2D, strokes: number) {
  const x = ox + 263;
  const y = -FLOOR_H * 2 - 38;
  // the board fills up while somebody writes, stays full for a moment, then is wiped
  const cycle = Math.floor(strokes) % (BOARD_STROKES.length + 8);
  const shown = strokes === 0 ? 6 : Math.min(BOARD_STROKES.length, cycle);
  for (let i = 0; i < shown; i++) {
    const [sx, sy, w, h, color] = BOARD_STROKES[i];
    rect(ctx, x + sx, y + sy, w, h, c3(color));
  }
}

// ---------------------------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------------------------

/**
 * Indoors, behind the agents.
 * @param doors how far every door is open, 0..1
 * @param strokes how much has been written on the board (Director.boardStrokes)
 * @param t seconds
 * @param clock what the clock on the wall shows: the time of the town's city
 */
export function liveInBack(ctx: CanvasRenderingContext2D, scene: Scene, doors: Director['doors'], strokes: number, t: number, clock: {hour: number, minute: number}) {
  for (const level of ['G', 'O1', 'O2'] as const) liftDoor(ctx, level, doors.lift[level]);

  television(ctx, scene.tv, t);
  blit(ctx, paintingAt(scene.easel.seed, scene.easel.progress).easel, hx + 34, -FLOOR_H - 23);
  if (scene.stove) {
    box(ctx, hx + 176, -19, 9, 6, c3('445'));
    rect(ctx, hx + 177, -18, 7, 1, c3('667'));
    rect(ctx, hx + 185, -17, 2, 1, c3('223'));
    rect(ctx, hx + 177, -13, 3, 1, c3('722'));
    rect(ctx, hx + 182, -13, 3, 1, c3('722'));
    steam(ctx, hx + 178, -21, t, c3('667'));
  }

  // lounge: coffee machine and the wall clock
  rect(ctx, ox + 48, -23, 1, 1, scene.coffee && tick(t, 4, 2) ? c3('362') : c3('722'));
  if (scene.coffee) {
    rect(ctx, ox + 44, -16, 3, 2, c3('777'));
    steam(ctx, ox + 43, -27, t, c3('667'));
  }
  const cx = ox + 139.5;
  const cy = -34.5;
  const minutes = clock.minute / 60;
  const hours = ((clock.hour % 12) + minutes) / 12;
  line(ctx, cx, cy, cx + Math.sin(minutes * 6.283) * 4, cy - Math.cos(minutes * 6.283) * 4, c3('223'));
  line(ctx, cx, cy, cx + Math.sin(hours * 6.283) * 2.5, cy - Math.cos(hours * 6.283) * 2.5, c3('722'));

  for (let i = 0; i < MAX_BOTS; i++) {
    const x = botX(i) + 7;
    const mode = scene.terminals[i];
    rect(ctx, x, -15, 6, 6, mode === 'off' ? c3('012') : c3('010'));
    if (mode === 'work') {
      for (let row = 0; row < 3; row++) rect(ctx, x + 1, -14 + row * 2, 1 + Math.floor(noise(Math.floor(t * 6) + row, i, 4) * 4), 1, c3('362'));
    } else if (mode === 'think') {
      rect(ctx, x + 1 + tick(t, 3, 3) * 2, -12, 1, 1, c3('750'));
    }
  }

  serverLights(ctx, scene.servers, t);
  whiteboard(ctx, strokes);
}

/** Server racks: a quiet twinkle, busy when somebody is in the room. */
function serverLights(ctx: CanvasRenderingContext2D, visitors: number, t: number) {
  const s = -FLOOR_H * 2;
  const beat = Math.floor(t * (2 + visitors * 4));
  for (let rack = 0; rack < 6; rack++) {
    const rx = ox + 153 + rack * 16;
    for (let row = 0; row < 6; row++) {
      const y = s - 32 + row * 5;
      for (let led = 0; led < 3; led++) {
        const roll = noise(beat + led * 31, rack * 7 + row, led);
        const color = roll < 0.55 ? c3('362') : roll < 0.65 ? c3('750') : roll < 0.68 ? c3('722') : c3('021');
        rect(ctx, rx + 3 + led * 3, y, 1, 1, color);
      }
    }
  }
}

/**
 * Lights that stay visible in a dark room. The `light` argument is the brightness of every room (0..1).
 * @param light by the id of the room (Director.light)
 * @param t seconds
 */
export function liveInGlow(ctx: CanvasRenderingContext2D, scene: Scene, light: Record<string, number>, t: number) {
  if (light.server < 0.5) serverLights(ctx, scene.servers, t);
}

/**
 * Indoors, in front of the agents: the monitors on the desks.
 * @param t seconds
 */
export function liveInFront(ctx: CanvasRenderingContext2D, scene: Scene, t: number) {
  for (let i = 0; i < MAX_AGENTS; i++) monitor(ctx, deskX(i) + 15, -FLOOR_H - 20, scene.desks[i], t, i);
}

/**
 * Outdoors, behind the agents.
 * @param doors how far every door is open, 0..1
 * @param t seconds
 * @param air the weather: it stops the fountain and sends the pigeons away
 */
export function liveOutBack(ctx: CanvasRenderingContext2D, scene: Scene, doors: Director['doors'], t: number, air: Air) {
  // front doors: closed in the wall, or swung open onto the street
  if (doors.home > 0.3) {
    box(ctx, hx + HOME.w, -32, 9, 32, c3('432'));
    rect(ctx, hx + HOME.w + 2, -29, 5, 11, c3('321'));
    rect(ctx, hx + HOME.w + 2, -15, 5, 11, c3('321'));
  } else {
    rect(ctx, hx + HOME.w - 3, -32, 2, 32, c3('432'));
    rect(ctx, hx + HOME.w - 3, -17, 1, 2, c3('774'));
  }
  if (doors.office > 0.3) {
    box(ctx, ox - 9, -32, 9, 32, c3('467'));
    rect(ctx, ox - 7, -30, 1, 28, c3('677'));
  } else {
    rect(ctx, ox + 1, -32, 2, 32, c3('467'));
    rect(ctx, ox + 1, -32, 1, 32, c3('677'));
  }
  liftDoor(ctx, 'OR', doors.lift.OR);

  // roof: console screens, dish signal, antenna light, fans
  for (let i = 0; i < 6; i++) {
    const x = ox + 113 + i * 16;
    const y = ROOF - 21;
    if (!scene.comms) {
      rect(ctx, x, y, 10, 7, c3('012'));
      rect(ctx, x + 1, y + 3, 8, 1, c3('123'));
    } else if (i % 3 === 0) {
      rect(ctx, x, y, 10, 7, c3('013'));
      rect(ctx, x + 3, y + 1, 4, 5, c3('247'));
      rect(ctx, x + 2, y + 2, 6, 3, c3('247'));
      rect(ctx, x + 3 + tick(t, 2, 3), y + 2, 2, 2, c3('362'));
    } else if (i % 3 === 1) {
      rect(ctx, x, y, 10, 7, c3('010'));
      for (let k = 0; k < 10; k++) rect(ctx, x + k, y + 3 + Math.round(Math.sin(t * 6 + k * 0.9 + i) * 2), 1, 1, c3('277'));
    } else {
      rect(ctx, x, y, 10, 7, c3('667'));
      for (let row = 0; row < 3; row++) rect(ctx, x + 1, y + 1 + row * 2, 3 + Math.floor(noise(Math.floor(t * 2) + row, i, 9) * 6), 1, c3('334'));
    }
  }
  if (scene.comms) {
    const r = 3 + ((t * 9) % 10);
    for (const angle of [-2.3, -1.9, -1.57, -1.25, -0.85]) {
      rect(ctx, Math.round(ox + 229 + Math.cos(angle) * r), Math.round(ROOF - 26 + Math.sin(angle) * r), 1, 1, c3('774'));
    }
  }
  rect(ctx, ox + 253, ROOF - 49, 3, 3, tick(t, 1.2, 2) ? c3('722') : c3('300'));
  for (const ax of [ox + 44, ox + 67]) {
    const cx = ax + 6;
    const cy = ROOF - 6;
    if (tick(t, 7, 2)) {
      rect(ctx, cx - 2, cy, 5, 1, c3('556'));
      rect(ctx, cx, cy - 2, 1, 5, c3('556'));
    } else {
      line(ctx, cx - 2, cy - 2, cx + 2, cy + 2, c3('556'));
      line(ctx, cx - 2, cy + 2, cx + 2, cy - 2, c3('556'));
    }
  }

  // fountain: playing, or, while snow lies, shut off with ice in its basin
  if (air.snow) {
    rect(ctx, 372, -8, 36, 1, c3('677'));
    for (let x = 375; x < 406; x += 7) rect(ctx, x, -8, 3, 1, c3('777'));
  } else {
    const flow = tick(t, 8, 2);
    rect(ctx, 389, -26 - tick(t, 5, 2), 2, 3 + tick(t, 5, 2), c3('677'));
    for (const fx of [384, 395]) {
      for (let y = -22; y < -9; y++) rect(ctx, fx, y, 1, 1, (y + flow) & 1 ? c3('677') : c3('467'));
    }
    for (let x = 373; x < 407; x += 5) rect(ctx, x + tick(t, 4, 5), -8, 2, 1, c3('677'));
  }

  // arcade screens
  for (let i = 0; i < 3; i++) {
    const x = 552 + i * 18;
    const y = -21;
    if (scene.arcade[i]) {
      rect(ctx, x, y, 9, 8, c3('001'));
      rect(ctx, x + 1 + Math.round(Math.abs(((t * 6 + i) % 12) - 6)), y + 6, 2, 1, c3('277'));
      for (let k = 0; k < 3; k++) {
        const fall = (t * 4 + k * 2.7 + i) % 6;
        rect(ctx, x + 1 + k * 3, y + Math.floor(fall), 1, 1, [c3('722'), c3('774'), c3('735')][k]);
      }
    } else {
      for (let row = 0; row < 4; row++) {
        rect(ctx, x, y + row * 2, 9, 2, [c3('722'), c3('750'), c3('277'), c3('637')][(row + tick(t, 2, 4) + i) % 4]);
      }
    }
  }

  // somebody is up at home: smoke from the chimney, leaning with the wind
  if (scene.homeAwake) {
    for (let k = 0; k < 4; k++) {
      const age = (t * 0.35 + k / 4) % 1;
      const size = age < 0.5 ? 3 : 2;
      rect(ctx, hx + 174 + Math.round(Math.sin(age * 5 + k) * 3 + age * (7 + air.wind * 16)), -FLOOR_H * 2 - 41 - Math.round(age * 20), size, size, c3('556'));
    }
  }

  // pigeons potter about the park and gather by whoever sits on the bench; rain and snow send them under a roof
  for (let k = 0; k < 3 && !air.fall; k++) {
    const home = scene.bench ? 352 + k * 5 : 358 + k * 16;
    const sway = Math.sin(t * 0.5 + k * 2.1);
    const moving = Math.abs(Math.cos(t * 0.5 + k * 2.1)) > 0.35;
    blit(ctx, PIGEON[moving ? tick(t + k, 6, 2) : 0], home + Math.round(sway * 5), -4, Math.cos(t * 0.5 + k * 2.1) < 0);
  }
}

const WARM = '255, 226, 150';

/** The text of the roof sign is this wide at most. */
const SIGN_W = 74;

/**
 * Things that shine: drawn after the night tint so they stay bright.
 * @param night how much night there is, 0..1
 * @param t seconds
 * @param halos the machine can show soft light: lamps and signs get a halo at night
 * @param scene what the roof
 *        sign has to say: a piece of news, which goes before everything; the weather and the limit that
 *        holds the town up, which take turns with the name of the town
 */
export function liveGlow(ctx: CanvasRenderingContext2D, night: number, t: number, halos: boolean, { headline, weatherSign, limitSign }: {headline: string|null, weatherSign: string|null, limitSign: string[]|null}) {
  if (halos && night > 0.3) {
    for (const x of [360, 446, 611]) softLight(ctx, x + 1, -35, 26, WARM, 0.5 * night);
    softLight(ctx, hx + HOME.w + 4, -36, 16, WARM, 0.45 * night);
    softLight(ctx, ox + 300, ROOF - 28, 50, WARM, 0.3 * night);
    softLight(ctx, 573, -50, 34, '255, 150, 220', 0.3 * night);
  }

  // roof billboard: the latest news; or the weather, like a street thermometer; or the limit that
  // holds the town up; or the name of the town with a running highlight
  const sign = signAt(t, { weatherSign, limitSign });
  if (headline) {
    drawText(ctx, fitText(headline, SIGN_W - 2), ox + 300, ROOF - 33, tick(t, 6, 2) ? c3('577') : c3('777'), { align: 'center' });
  } else if (sign.kind !== 'name') {
    // (only the name of the town comes without a text: sim/roofsign.ts signAt)
    drawText(ctx, fitText(sign.text!, SIGN_W), ox + 300, ROOF - 33, sign.kind === 'limit' ? c3('752') : c3('577'), { align: 'center' });
  } else {
    const title = 'АГЕНТОГРАД';
    const left = ox + 300 - Math.round(textWidth(title) / 2);
    drawText(ctx, title, left, ROOF - 33, c3('774'));
    const sweep = tick(t, 7, title.length + 8);
    if (sweep < title.length) {
      drawText(ctx, title[sweep], left + textWidth(title.slice(0, sweep)) + (sweep ? 1 : 0), ROOF - 33, c3('777'));
    }
  }
  for (let k = 0; k < 18; k++) rect(ctx, ox + 265 + k * 4, ROOF - 22, 2, 1, (k + tick(t, 5, 3)) % 3 === 0 ? c3('722') : c3('300'));

  // arcade sign
  const hue = [c3('735'), c3('277'), c3('774')][tick(t, 1.3, 3)];
  drawText(ctx, 'ИГРЫ', 573, -54, hue, { align: 'center' });
  for (const sx of [553, 592]) if (tick(t + sx, 3, 2)) rect(ctx, sx, -51, 2, 2, c3('774'));

  if (night > 0.3) {
    for (const x of [360, 446, 611]) {
      ctx.globalAlpha = 0.13 * night;
      for (let dy = 0; dy < 33; dy++) {
        const half = Math.round(7 + dy * 0.45);
        rect(ctx, x + 1 - half, -33 + dy, half * 2, 1, c3('774'));
      }
      ctx.globalAlpha = 1;
      rect(ctx, x - 4, -35, 2, 2, c3('774'));
      rect(ctx, x + 4, -35, 2, 2, c3('774'));
    }
    rect(ctx, hx + HOME.w + 3, -37, 2, 3, c3('774'));
  }
}
