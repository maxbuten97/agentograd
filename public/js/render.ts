/**
 * Puts a frame together:
 *   sky -> the street and building shells (darkened at night) -> rooms and their light -> agents -> bubbles -> interface,
 * then puts the whole picture onto the colours of the machine it is shown on.
 * What may be painted (light, shadows, depth) is said by the machine: see gfx/machines.ts.
 * The weather is in every step outdoors and in none indoors: the sky takes its colours, rain and snow
 * fall behind the town and in front of it, snow lies on the street and the roofs; the rooms, drawn
 * afterwards, stay dry, and show the weather through their windows.
 */

import { LAYOUT } from './config.ts';
import { c3, mix, hexToRgb, quantizerFor } from './gfx/palette.ts';
import { makeCanvas, ctxOf, rect, blit } from './gfx/pixels.ts';
import { drawText } from './gfx/font.ts';
import { skyFor, bodyAt } from './gfx/sky.ts';
import { characterFor, botFor, FRAME, BOT } from './gfx/characters.ts';
import { HELD } from './gfx/props.ts';
import { drawBubble } from './gfx/bubble.ts';
import { paintingAt } from './gfx/paintings.ts';
import { buildScenery, MARGIN, ORIGIN_Y, WINDOWS } from './world/scenery.ts';
import { liveInBack, liveInFront, liveInGlow, liveOutBack, liveGlow } from './world/liveprops.ts';
import { drawEffects } from './world/effects.ts';
import { drawFall, drawSplashes, drawMist, drawLightning, flashAt } from './world/weather.ts';
import { LEVELS, ROOMS, FLOOR_H, isIndoors, roomBox } from './world/map.ts';
import { poseOf, botFrameOf, isBlinking } from './sim/actor.ts';
import { SKINS } from './ui/skins.ts';
import type { Air } from './sim/weather.ts';
import type { Machine } from './gfx/machines.ts';
import type { Quantizer } from './gfx/palette.ts';
import type { DeepSky, FlatSky } from './gfx/sky.ts';
import type { Skin } from './ui/skins.ts';
import type { Actor } from './sim/actor.ts';
import type { EaselCanvas } from './sim/easel.ts';
import type { Box } from './world/map.ts';

const NIGHT = '#0a1238';
const SHADOW = '4, 8, 40';
/** How much of the night's darkness lies on the street at midnight, and how much a sky of full gloom takes off a day. */
const NIGHT_SHADE = 0.62;
const GLOOM_SHADE = 0.3;
/** How many painted towns (a machine at a time of the year) are kept: each is several megabytes of pixels. */
const KEPT_SCENERIES = 4;
/** The lights of a helper nobody is known to have sent: two tones, as of an agent's shirt. */
const ROBOT_ORANGE: [string, string] = [c3('750'), c3('774')];

/** Every room with its rectangle, and every window with the room it lights: daylight falls from the window to that room's floor. */
const ROOM_AREAS = ROOMS.map(room => ({ room, area: roomBox(room) }));
const BEAMS = WINDOWS.map(win => {
  const floorY = -Math.floor(-win.y / FLOOR_H) * FLOOR_H;
  const lit = ROOM_AREAS.find(({ room }) => LEVELS[room.level].y === floorY && win.x >= room.x0 && win.x < room.x1);
  if (!lit) throw new Error(`the window at ${win.x},${win.y} is in no room`);
  return { win, floorY, area: lit.area };
});

/**
 * What the street is made of, by what lies on it: the pavement and its seams, the kerb, the roadway
 * (near the kerb and far from it) and the marks along its middle.
 */
const STREETS: Record<'dry'|'wet'|'snow', {
  pavement: string, seam: string, edge: string, kerb: string, road: string[], flat: string,
} & ({
  /** the marks along the middle of the road, and their lit top */
  mark: string, markTop: string, rut?: undefined,
} | {
  /** none where they cannot be seen: there the road has the ruts of the wheels */
  mark: null, markTop: null, rut: string,
})> = {
  dry: { pavement: c3('556'), seam: c3('445'), edge: c3('667'), kerb: c3('334'), road: [c3('334'), c3('112')], flat: c3('223'), mark: c3('556'), markTop: c3('667') },
  wet: { pavement: c3('445'), seam: c3('334'), edge: c3('556'), kerb: c3('223'), road: [c3('223'), c3('001')], flat: c3('112'), mark: c3('445'), markTop: c3('556') },
  // under snow the marks cannot be seen: two ruts where the wheels go
  snow: { pavement: c3('777'), seam: c3('667'), edge: c3('777'), kerb: c3('556'), road: [c3('667'), c3('445')], flat: c3('556'), mark: null, markTop: null, rut: c3('334') },
};

/**
 * @param width of the view
 * @param y where the pavement begins
 * @param camX world x of the left edge
 * @param smooth the machine can show a smooth ramp: the roadway darkens away from the kerb
 */
function drawStreet(ctx: CanvasRenderingContext2D, width: number, y: number, camX: number, smooth: boolean, air: Air) {
  const street = STREETS[air.snow ? 'snow' : air.fall === 'rain' ? 'wet' : 'dry'];
  const phase = (period: number) => -(((camX % period) + period) % period);
  rect(ctx, 0, y, width, 4, street.pavement);
  for (let x = phase(12); x < width; x += 12) rect(ctx, x, y, 1, 4, street.seam);
  rect(ctx, 0, y + 4, width, 2, street.kerb);
  if (smooth) {
    rect(ctx, 0, y, width, 1, street.edge);
    const road = ctx.createLinearGradient(0, y + 6, 0, y + LAYOUT.streetH);
    road.addColorStop(0, street.road[0]);
    road.addColorStop(1, street.road[1]);
    ctx.fillStyle = road;
    ctx.fillRect(0, y + 6, width, LAYOUT.streetH - 6);
  } else {
    rect(ctx, 0, y + 6, width, LAYOUT.streetH - 6, street.flat);
  }
  if (street.mark) {
    for (let x = phase(28); x < width; x += 28) {
      rect(ctx, x, y + 16, 12, 2, street.mark);
      if (smooth) rect(ctx, x, y + 16, 12, 1, street.markTop);
    }
  } else {
    // (a street without marks is one with ruts: see STREETS; a mark, where there is one, is a colour, never '')
    for (const rut of [12, 21]) rect(ctx, 0, y + rut, width, 1, street.rut!);
  }
}

/** How much faster than the town the kerb at the very front passes by. */
const FRONT_SPEED = 1.5;
const BOLLARD_PITCH = 64;

/**
 * The plane in front of everything: bollards and a chain along the near kerb. It passes faster
 * than the town scrolls, which is what gives a street depth on a machine with several planes.
 * @param width of the view
 * @param bottom where the street ends
 * @param camX world x of the left edge
 */
function drawFrontPlane(ctx: CanvasRenderingContext2D, width: number, bottom: number, camX: number) {
  const shift = Math.round(camX * FRONT_SPEED);
  const first = -(((shift % BOLLARD_PITCH) + BOLLARD_PITCH) % BOLLARD_PITCH);
  for (let x = first; x < width + 4; x += BOLLARD_PITCH) {
    for (let i = 4; i < BOLLARD_PITCH; i += 2) {
      const sag = Math.round(Math.sin(((i - 4) / (BOLLARD_PITCH - 4)) * Math.PI) * 4);
      rect(ctx, x + i, bottom - 9 + sag, 1, 1, c3('223'));
    }
    rect(ctx, x - 1, bottom - 12, 6, 1, c3('223'));
    rect(ctx, x, bottom - 11, 4, 11, c3('112'));
    rect(ctx, x, bottom - 11, 4, 1, c3('445'));
    rect(ctx, x + 1, bottom - 9, 1, 8, c3('334'));
  }
}

/**
 * A soft shadow on the floor under somebody standing at (x, y).
 * @param half half the width of the shadow
 */
function castShadow(ctx: CanvasRenderingContext2D, x: number, y: number, half: number) {
  ctx.fillStyle = `rgba(${SHADOW}, 0.26)`;
  ctx.fillRect(x - half + 2, y - 1, half * 2 - 4, 1);
  ctx.fillRect(x - half + 2, y + 1, half * 2 - 4, 1);
  ctx.fillStyle = `rgba(${SHADOW}, 0.42)`;
  ctx.fillRect(x - half, y, half * 2, 1);
}

/** How far an open umbrella rises above the head it is held over. */
const UMBRELLA_RISE = 7;

/** Where somebody was drawn: their bounds in world coordinates, and the point their bubble hangs over. */
type Drawn = Box & {bubbleX: number, bubbleY: number};

/** @returns bounds in world coordinates */
function drawAgent(ctx: CanvasRenderingContext2D, actor: Actor<'agent'>, machine: Machine, air: Air): Drawn {
  const character = characterFor(actor.id, machine);
  const pose = poseOf(actor);
  const x = Math.round(actor.x);
  const y = Math.round(actor.y);

  if (pose.asleep) {
    const left = x - 15;
    // (`!`: whoever sleeps is in a bed, and every bed says how high its mattress is: world/map.ts)
    const mattress = y - actor.spot.lift! - 3;
    blit(ctx, character.sleeping, left - 2, mattress - 12);
    const breath = Math.sin(actor.clock * 1.6 + actor.offset * 6) > 0.2 ? 1 : 0;
    rect(ctx, left + 10, mattress - 4 - breath, 18, 4 + breath, character.look.shirt[0]);
    rect(ctx, left + 10, mattress - 1, 18, 1, character.look.shirt[1]);
    rect(ctx, left + 10, mattress - 4 - breath, 1, 4 + breath, character.look.shirt[1]);
    return { x: left, y: mattress - 12, w: 30, h: 13, bubbleX: left + 9, bubbleY: mattress - 12 };
  }

  if (machine.light.shadows) castShadow(ctx, x, y, 6);
  // (a pose that is not asleep names its frame: sim/actor.ts poseOf)
  const frame = character.frames[pose.frame!];
  const left = x - FRAME.footX + (pose.dx || 0);
  const top = y - FRAME.h + (pose.dy || 0);
  const mirror = actor.facing < 0;
  const height = /^(sit|type)/.test(pose.frame!) ? 22 : 26;
  // out in the rain with no roof overhead: an umbrella, its shaft behind the head
  const umbrella = air.fall === 'rain' && !isIndoors(actor.level, actor.x) && !(actor.arrived && actor.spot.roofed);
  if (umbrella) blit(ctx, character.umbrella, x - (character.umbrella.w >> 1), y - height - UMBRELLA_RISE);
  blit(ctx, frame, left, top, mirror);
  if (isBlinking(actor)) {
    const eyeX = mirror ? FRAME.w - frame.eye.x - frame.eye.w : frame.eye.x;
    rect(ctx, left + eyeX, top + frame.eye.y, frame.eye.w, 1, character.lids[0]);
    rect(ctx, left + eyeX, top + frame.eye.y + 1, frame.eye.w, 1, character.lids[1]);
  }
  if (pose.held && frame.hand) {
    const item = HELD[pose.held];
    const itemX = frame.hand.x + item.dx;
    blit(ctx, item.sprite, left + (mirror ? FRAME.w - itemX - item.sprite.w : itemX), top + frame.hand.y + item.dy, mirror);
  }
  return { x: x - 7, y: y - height, w: 14, h: height, bubbleX: x, bubbleY: y - height - 1 - (umbrella ? UMBRELLA_RISE : 0) };
}

/** @param actor a helper robot */
function drawBot(ctx: CanvasRenderingContext2D, actor: Actor<'bot'>, machine: Machine): Drawn {
  const accent = actor.parent ? characterFor(actor.parent.id, machine).look.shirt : ROBOT_ORANGE;
  const x = Math.round(actor.x);
  const y = Math.round(actor.y);
  if (machine.light.shadows) castShadow(ctx, x, y, 5);
  blit(ctx, botFor(accent, machine)[botFrameOf(actor)], x - BOT.footX, y - BOT.h, actor.facing < 0);
  return { x: x - 6, y: y - BOT.h, w: 12, h: BOT.h, bubbleX: x, bubbleY: y - BOT.h - 1 };
}

/** The picture on the easel at full size, in a frame, hung above whoever is painting it. */
function drawPicture(ctx: CanvasRenderingContext2D, easel: EaselCanvas, centerX: number, bottom: number) {
  const picture = paintingAt(easel.seed, easel.progress).large;
  const x = Math.round(centerX - picture.w / 2) - 3;
  const y = bottom - picture.h - 6;
  rect(ctx, x, y, picture.w + 6, picture.h + 6, c3('001'));
  rect(ctx, x + 1, y + 1, picture.w + 4, picture.h + 4, c3('532'));
  rect(ctx, x + 1, y + 1, picture.w + 4, 1, c3('764'));
  rect(ctx, x + 1, y + 1, 1, picture.h + 4, c3('764'));
  rect(ctx, x + 2, y + 2, picture.w + 2, picture.h + 2, c3('210'));
  blit(ctx, picture, x + 3, y + 3);
  rect(ctx, centerX - 1, bottom, 3, 1, c3('001'));
  rect(ctx, centerX, bottom + 1, 1, 1, c3('001'));
}

/**
 * Daylight through the windows: a beam from every window to the floor of its room,
 * slanting away from where the sun stands.
 * @param sky the sky of the machine, prepared for this frame
 */
function sunbeams(ctx: CanvasRenderingContext2D, sky: ReturnType<typeof skyFor>) {
  const sun = bodyAt(sky.hour);
  const strength = sun.day ? 0.26 * (1 - sky.colors.night) * sky.sunlight : 0;
  if (strength < 0.02) return;
  const slant = (0.5 - sun.progress) * 1.5;
  const [r, g, b] = hexToRgb(mix('#fff6d0', sky.colors.bottom, 0.3));
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${strength})`;
  for (const { win, floorY, area } of BEAMS) {
    const from = win.y + win.h + 2;
    const reach = (floorY - from) * slant;
    ctx.save();
    ctx.beginPath();
    ctx.rect(area.x, area.y, area.w, area.h);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(win.x, from);
    ctx.lineTo(win.x + win.w, from);
    ctx.lineTo(win.x + win.w + reach, floorY);
    ctx.lineTo(win.x + reach, floorY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

export class Renderer {
  declare canvas: HTMLCanvasElement;
  declare ctx: CanvasRenderingContext2D;
  declare outdoor: HTMLCanvasElement;
  declare outdoorCtx: CanvasRenderingContext2D;
  declare sceneries: Map<string, ReturnType<typeof buildScenery>>;
  // (the machine and what goes with it are set by `setMachine`: the constructor calls it)
  declare machine: Machine;
  declare quantize: Quantizer;
  declare sky: DeepSky | FlatSky;
  declare skin: Skin;

  /** @param canvas the screen */
  constructor(canvas: HTMLCanvasElement, machine: Machine) {
    this.canvas = canvas;
    this.ctx = ctxOf(canvas, { willReadFrequently: true });
    this.outdoor = makeCanvas(1, 1);
    this.outdoorCtx = ctxOf(this.outdoor);
    /** "machine|season|snow" -> the town as that machine paints it at that time of the year; the latest few are kept */
    this.sceneries = new Map();
    this.setMachine(machine);
  }

  /** @param machine the machine the town is shown on from now on */
  setMachine(machine: Machine) {
    this.machine = machine;
    this.quantize = quantizerFor(machine.colors);
    this.sky = skyFor(machine);
    this.skin = SKINS[machine.skin];
  }

  /**
   * The painted town for the machine in use and for what the year has done to it.
   * @param air its season and whether snow lies
   */
  sceneryFor(air: Air) {
    const key = `${this.machine.id}|${air.season}|${air.snow}`;
    let scenery = this.sceneries.get(key);
    if (!scenery) scenery = buildScenery(this.machine, { season: air.season, snow: air.snow });
    // (taken out and put back, so the map runs from the look used longest ago to the one in use)
    this.sceneries.delete(key);
    this.sceneries.set(key, scenery);
    // (a map that holds more than it may keep has a first key)
    if (this.sceneries.size > KEPT_SCENERIES) this.sceneries.delete(this.sceneries.keys().next().value!);
    return scenery;
  }

  /** @param width of the view, in game pixels @param height */
  resize(width: number, height: number) {
    for (const canvas of [this.canvas, this.outdoor]) {
      canvas.width = width;
      canvas.height = height;
    }
    this.ctx.imageSmoothingEnabled = false;
    this.outdoorCtx.imageSmoothingEnabled = false;
  }

  /**
   * A picture that is not the town (the machine being switched on: ui/boot.ts). It is painted by
   * `paint` over the whole screen, and goes onto the machine's colours like every other picture.
   */
  show(paint: (ctx: CanvasRenderingContext2D, width: number, height: number) => void) {
    const { ctx } = this;
    const width = this.canvas.width;
    const height = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paint(ctx, width, height);
    const image = ctx.getImageData(0, 0, width, height);
    this.quantize(image.data, width);
    ctx.putImageData(image, 0, 0);
  }

  /**
   * @param view.camX world x of the left edge
   * @param view.time seconds since start (animation clock)
   * @param view.clock what the clocks of the town show (sim/weather.ts townClock)
   * @param view.hour hour of day shown in the sky
   * @param view.air the weather and the season
   * @param view.highlight the place of the town under the pointer, when it is one that
   *        answers to a click (main.ts PLACES): its rectangle in world coordinates, and what a click on it opens
   * @param view.nameOf what an actor is called
   * @returns clickable bounds of the actors, in screen pixels
   */
  draw(view: {
    camX: number;
    time: number;
    clock: {hour: number, minute: number};
    hour: number;
    director: import('./sim/director.ts').Director;
    air: Air;
    selectedId: string|null;
    hoverId: string|null;
    highlight: {area: Box, label: string}|null;
    nameOf: (actor: Actor) => string;
    drawHud: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
  }): Array<{id:string,x:number,y:number,w:number,h:number}> {
    const { ctx, outdoorCtx: out, machine } = this;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const camX = Math.round(view.camX);
    const groundY = height - LAYOUT.panelH - LAYOUT.streetH;
    const streetEnd = groundY + LAYOUT.streetH;
    const { director, time, air } = view;
    const { scene, doors } = director;
    const { strike } = director.storm;
    const scenery = this.sceneryFor(air);
    /** how bright the lightning makes this frame, 0..1 */
    const flash = strike ? flashAt(strike.age).level : 0;

    this.sky.prepare(view.hour, groundY, air);
    const night = this.sky.colors.night;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.sky.draw(ctx, width, groundY, camX, time);
    if (machine.dithers && groundY > 0) {
      // the planes of the sky move at their own speeds, so its patterns are anchored to the screen
      const sky = ctx.getImageData(0, 0, width, groundY);
      this.quantize(sky.data, width);
      ctx.putImageData(sky, 0, 0);
    }
    // the weather of the far sky: behind the town, and seen through its windows
    if (strike && groundY > 0) drawLightning(ctx, strike, machine, { width, horizon: groundY });
    if (air.fall && machine.weather.planes > 1) drawFall(ctx, air, machine, 'far', { width, height: groundY, camX, time, drift: director.windRun });

    /** everybody there is to see, each with how it is painted: an agent as an agent, a helper as a robot */
    const everyone: Array<{actor: Actor, paint: (target: CanvasRenderingContext2D) => Drawn}> = [
      ...[...director.actors.values()].sort((a, b) => a.slot - b.slot).map(actor => ({ actor, paint: (target: CanvasRenderingContext2D) => drawAgent(target, actor, machine, air) })),
      ...[...director.bots.values()].map(actor => ({ actor, paint: (target: CanvasRenderingContext2D) => drawBot(target, actor, machine) })),
    ].filter(entry => !entry.actor.hidden);
    const bounds: Map<Actor, Drawn> = new Map();
    /** @param target @param indoors */
    const paintWhere = (target: CanvasRenderingContext2D, indoors: boolean) => {
      for (const { actor, paint } of everyone) {
        if (isIndoors(actor.level, actor.x) === indoors) bounds.set(actor, paint(target));
      }
    };

    // ---- outdoors, on its own buffer so that the night can darken exactly what was drawn -----------
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.clearRect(0, 0, width, height);
    drawStreet(out, width, groundY, camX, machine.dithers, air);
    out.setTransform(1, 0, 0, 1, -camX, groundY);
    out.drawImage(scenery.outBack, -MARGIN, -ORIGIN_Y);
    liveOutBack(out, scene, doors, time, air);
    paintWhere(out, false);
    out.drawImage(scenery.outFront, -MARGIN, -ORIGIN_Y);
    out.setTransform(1, 0, 0, 1, 0, 0);
    if (machine.frontPlane) drawFrontPlane(out, width, streetEnd, camX);
    // the weather of the near air, over everything outdoors: the rooms are drawn over it afterwards
    if (air.sky === 'fog') drawMist(out, machine, { width, height: streetEnd, camX, time });
    if (air.fall) {
      drawFall(out, air, machine, 'near', { width, height: streetEnd, camX, time, drift: director.windRun });
      if (air.fall === 'rain' && machine.weather.splashes) drawSplashes(out, air, { width, groundY, streetH: LAYOUT.streetH, camX, time });
    }
    // night and bad weather darken what stands outdoors; a stroke of lightning lights it up for an instant
    const gloom = machine.weather.dims ? air.gloom * GLOOM_SHADE : 0;
    const shade = (night * NIGHT_SHADE + (1 - night) * gloom) * (1 - flash * 0.8);
    if (shade > 0.01) {
      out.globalCompositeOperation = 'source-atop';
      out.globalAlpha = shade;
      out.fillStyle = NIGHT;
      out.fillRect(0, 0, width, height);
      out.globalAlpha = 1;
      out.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(this.outdoor, 0, 0);

    // ---- lights of the street, then the rooms ----------------------------------------------------
    ctx.setTransform(1, 0, 0, 1, -camX, groundY);
    liveGlow(ctx, night, time, machine.light.halos, scene);
    ctx.drawImage(scenery.inBack, -MARGIN, -ORIGIN_Y);
    if (scenery.inLit) {
      // a room somebody is in has its lamps on: the lit picture of that room fades in over the unlit one
      for (const { room, area } of ROOM_AREAS) {
        const lit = director.light[room.id];
        if (lit < 0.02) continue;
        ctx.globalAlpha = lit;
        ctx.drawImage(scenery.inLit, area.x + MARGIN, area.y + ORIGIN_Y, area.w, area.h, area.x, area.y, area.w, area.h);
      }
      ctx.globalAlpha = 1;
    }
    liveInBack(ctx, scene, doors, director.boardStrokes, time, view.clock);
    paintWhere(ctx, true);
    if (machine.light.sunbeams) sunbeams(ctx, this.sky);
    ctx.drawImage(scenery.inFront, -MARGIN, -ORIGIN_Y);
    liveInFront(ctx, scene, time);

    // an empty room has its lights off: at night it is dark, by day as much darker as the machine shows it
    ctx.fillStyle = NIGHT;
    for (const { room, area } of ROOM_AREAS) {
      const dark = (1 - director.light[room.id]) * (machine.light.emptyRoomShade + 0.5 * night);
      if (dark < 0.02) continue;
      ctx.globalAlpha = dark;
      ctx.fillRect(area.x, area.y, area.w, area.h);
    }
    ctx.globalAlpha = 1;
    liveInGlow(ctx, scene, director.light, time);
    drawEffects(ctx, director.effects, machine);
    if (view.highlight) {
      // a place that answers to a click says so while the pointer is over it
      const { area, label } = view.highlight;
      const edge = Math.floor(time * 3) % 2 ? c3('774') : c3('777');
      rect(ctx, area.x, area.y, area.w, 1, edge);
      rect(ctx, area.x, area.y + area.h - 1, area.w, 1, edge);
      rect(ctx, area.x, area.y, 1, area.h, edge);
      rect(ctx, area.x + area.w - 1, area.y, 1, area.h, edge);
      drawText(ctx, label, area.x + area.w / 2, area.y + 4, c3('774'), { outline: c3('001'), align: 'center' });
    }

    // ---- bubbles and name tags, never dimmed -----------------------------------------------------
    const hits: Array<Box & {id: string}> = [];
    for (const { actor } of everyone) {
      // (`!`: everyone was painted above, outdoors or indoors, and their bounds were kept)
      const box = bounds.get(actor)!;
      const urgent = actor.intent.mode === 'attention';
      drawBubble(ctx, this.skin, box.bubbleX, box.bubbleY, actor.intent.icon, time + actor.offset, urgent);
      const selected = actor.id === view.selectedId;
      if (selected || actor.id === view.hoverId) {
        const bob = selected ? Math.floor(time * 2.5) % 2 : 0;
        const tagY = box.bubbleY - (actor.intent.icon === 'zzz' ? 22 : 24);
        drawText(ctx, view.nameOf(actor), box.bubbleX, tagY - bob, selected ? c3('774') : c3('777'), { outline: c3('001'), align: 'center' });
        // whoever is looked at while painting shows the picture: the easel itself is only ten pixels wide
        if (actor.arrived && actor.spot.act === 'paint') drawPicture(ctx, scene.easel, box.bubbleX, tagY - 5);
      }
      hits.push({ id: actor.id, x: box.x - camX, y: box.y + groundY, w: box.w, h: box.h });
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    view.drawHud(ctx, width, height);

    // The picture goes onto the machine's colours. Patterns stand still on what they shade:
    // on the world above the panel (which scrolls), on the screen inside the panel (which does not).
    const image = ctx.getImageData(0, 0, width, height);
    const panelFrom = Math.max(0, height - LAYOUT.panelH) * width * 4;
    this.quantize(image.data.subarray(0, panelFrom), width, camX, -groundY);
    this.quantize(image.data.subarray(panelFrom), width);
    ctx.putImageData(image, 0, 0);
    return hits;
  }
}
