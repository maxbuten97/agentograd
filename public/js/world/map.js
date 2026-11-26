/**
 * Geometry of the town: one street seen from the side.
 *   left  – the house where agents live,
 *   middle – park, café and arcade for their own affairs,
 *   right – the office where they work.
 * World x grows to the right; y is 0 at street level and negative upwards.
 */

export const FLOOR_H = 48;
export const SLAB = 4;
export const ROOM_H = FLOOR_H - SLAB;
export const WALL = 4;

export const WORLD = { w: 1000 };
export const HOME = { x: 44, w: 236 };
export const OFFICE = { x: 620, w: 344 };

const hx = HOME.x;
const ox = OFFICE.x;

/** Walkable lines. Every level is a horizontal segment actors can walk along. */
export const LEVELS = {
  G: { id: 'G', y: 0, x0: 12, x1: WORLD.w - 12 },
  H1: { id: 'H1', y: -FLOOR_H, x0: hx + 12, x1: hx + HOME.w - 8 },
  O1: { id: 'O1', y: -FLOOR_H, x0: ox + 10, x1: ox + OFFICE.w - 8 },
  O2: { id: 'O2', y: -FLOOR_H * 2, x0: ox + 10, x1: ox + OFFICE.w - 8 },
  OR: { id: 'OR', y: -FLOOR_H * 3, x0: ox + 10, x1: ox + OFFICE.w - 8 },
};

/** The staircase of the house: a diagonal between the street level and the upper floor. */
const STAIRS = { low: { level: 'G', x: hx + 62 }, high: { level: 'H1', x: hx + 14 } };

/** The office lift stops on every office level, roof included. */
export const LIFT = { x: ox + 20, levels: ['G', 'O1', 'O2', 'OR'] };

export const DOORS = { home: hx + HOME.w - 2, office: ox + 2 };

/** Where helper robots roll out from. */
export const BOT_GARAGE = { level: 'G', x: ox + 330 };

/** Rooms: used for the lights (a room is lit while somebody awake is inside). */
export const ROOMS = [
  { id: 'living', level: 'G', x0: hx + WALL, x1: hx + 153 },
  { id: 'kitchen', level: 'G', x0: hx + 153, x1: hx + HOME.w - WALL },
  { id: 'studio', level: 'H1', x0: hx + WALL, x1: hx + 80 },
  { id: 'bedroom', level: 'H1', x0: hx + 80, x1: hx + HOME.w - WALL },
  { id: 'lounge', level: 'G', x0: ox + WALL, x1: ox + 167 },
  { id: 'botbay', level: 'G', x0: ox + 167, x1: ox + OFFICE.w - WALL },
  { id: 'dev', level: 'O1', x0: ox + WALL, x1: ox + OFFICE.w - WALL },
  { id: 'archive', level: 'O2', x0: ox + WALL, x1: ox + 147 },
  { id: 'server', level: 'O2', x0: ox + 147, x1: ox + 251 },
  { id: 'board', level: 'O2', x0: ox + 251, x1: ox + OFFICE.w - WALL },
];

/**
 * A rectangle in world coordinates: its left edge, its top, its width and its height.
 * @typedef {{x: number, y: number, w: number, h: number}} Box
 */

/**
 * The rectangle of a room in world coordinates: from its ceiling to its floor.
 * @param {typeof ROOMS[number]} room
 * @returns {Box}
 */
export const roomBox = room => ({ x: room.x0, y: LEVELS[room.level].y - ROOM_H, w: room.x1 - room.x0, h: ROOM_H });

export const MAX_AGENTS = 8;
export const MAX_BOTS = 8;

const DESK_PITCH = 36;
/** @param {number} slot */
export const deskX = slot => ox + 50 + slot * DESK_PITCH;

const BUNK_PITCH = 36;
/** @param {number} bunk */
export const bunkX = bunk => hx + 84 + bunk * BUNK_PITCH;

const BOT_PITCH = 18;
/** @param {number} index */
export const botX = index => ox + 176 + index * BOT_PITCH;

/**
 * A place where an actor can settle.
 * @typedef {object} Spot
 * @property {string} id
 * @property {string} zone which part of the town it belongs to: 'desk', 'lounge', 'town', 'home', 'bed'…
 * @property {string} level the walkable line it is on: a key of LEVELS
 * @property {number} x
 * @property {string} pose what whoever settles there does (sim/actor.js)
 * @property {number} face which way they look: 1 right, -1 left
 * @property {number} [owner] whose it is, where it is somebody's own (a desk, a bed): the slot of that agent
 * @property {number} [lift] of a bed: how high over the floor its mattress is
 * @property {string} [act] the pastime, for the status text
 * @property {boolean} [roofed] outdoors, but under something that keeps the rain off
 */

/**
 * Spots: places where an agent can settle. `pose` says what the agent does there,
 * `face` which way it looks (1 right, -1 left), `act` names the pastime for the status text.
 * See `isOpenAir` for which of them are out in the weather.
 * @type {Spot[]}
 */
export const SPOTS = [];
/**
 * @param {string} zone
 * @param {string} level
 * @param {number} x
 * @param {string} pose
 * @param {number} [face]
 * @param {Pick<Spot, 'owner'|'lift'|'act'|'roofed'>} [extra]
 * @returns {Spot}
 */
const spot = (zone, level, x, pose, face = 1, extra = {}) => {
  const entry = { id: `${zone}${SPOTS.filter(s => s.zone === zone).length}`, zone, level, x, pose, face, ...extra };
  SPOTS.push(entry);
  return entry;
};

for (let i = 0; i < MAX_AGENTS; i++) spot('desk', 'O1', deskX(i), 'desk', 1, { owner: i });
for (let i = 0; i < MAX_AGENTS; i++) {
  // two tiers per bunk: even slots sleep below, odd slots above
  spot('bed', 'H1', bunkX(i >> 1) + 15, 'sleep', 1, { owner: i, lift: i & 1 ? 27 : 8 });
}
for (let i = 0; i < 8; i++) spot('archive', 'O2', ox + 52 + i * 11, 'read', i % 2 ? -1 : 1);
for (let i = 0; i < 8; i++) spot('server', 'O2', ox + 160 + i * 11, i % 3 === 0 ? 'tablet' : 'operate', 1);
for (let i = 0; i < 8; i++) spot('board', 'O2', ox + 262 + i * 8.5, 'write', 1);
for (let i = 0; i < 8; i++) spot('comms', 'OR', ox + 116 + i * 12, 'operate', 1);
for (let i = 0; i < MAX_BOTS; i++) spot('botbay', 'G', botX(i), 'bot', 1);
// whoever has handed work to helpers stands by them in the robot bay, tablet in hand
for (const x of [ox + 308, ox + 316]) spot('dispatch', 'G', x, 'tablet', -1);
// a helper that has finished brings its report up to the desk of the agent it works for
for (let i = 0; i < MAX_AGENTS; i++) spot('report', 'O1', deskX(i) - 15, 'bot', 1, { owner: i });

spot('lounge', 'G', ox + 46, 'operate', 1, { act: 'coffee' });
spot('lounge', 'G', ox + 57, 'drink', 1, { act: 'coffee' });
spot('lounge', 'G', ox + 68, 'drink', -1, { act: 'coffee' });
spot('lounge', 'G', ox + 80, 'drink', 1, { act: 'water' });
spot('lounge', 'G', ox + 99, 'sitdrink', 1, { act: 'sofa' });
spot('lounge', 'G', ox + 111, 'sit', 1, { act: 'sofa' });
spot('lounge', 'G', ox + 123, 'sitdrink', 1, { act: 'sofa' });
spot('lounge', 'G', ox + 143, 'sitdrink', -1, { act: 'sofa' });

spot('town', 'G', 333, 'sit', 1, { act: 'bench' });
spot('town', 'G', 345, 'sit', 1, { act: 'bench' });
spot('town', 'G', 368, 'stand', 1, { act: 'fountain' });
// (`roofed`: outdoors, but under something that keeps the rain off — the café's umbrellas, the roof of the arcade)
spot('town', 'G', 497, 'sitdrink', 1, { act: 'cafe', roofed: true });
spot('town', 'G', 511, 'sitdrink', -1, { act: 'cafe', roofed: true });
spot('town', 'G', 521, 'sitdrink', 1, { act: 'cafe', roofed: true });
spot('town', 'G', 535, 'sitdrink', -1, { act: 'cafe', roofed: true });
spot('town', 'G', 547, 'operate', 1, { act: 'arcade', roofed: true });
spot('town', 'G', 565, 'operate', 1, { act: 'arcade', roofed: true });
spot('town', 'G', 583, 'operate', 1, { act: 'arcade', roofed: true });

spot('home', 'G', hx + 84, 'game', 1, { act: 'console' });
spot('home', 'G', hx + 96, 'sit', 1, { act: 'tv' });
spot('home', 'G', hx + 108, 'game', 1, { act: 'console' });
spot('home', 'G', hx + 181, 'operate', 1, { act: 'cook' });
spot('home', 'G', hx + 206, 'sitdrink', 1, { act: 'tea' });
spot('home', 'G', hx + 224, 'sitdrink', -1, { act: 'tea' });
spot('home', 'H1', hx + 27, 'paint', 1, { act: 'paint' });
spot('home', 'H1', hx + 59, 'water', 1, { act: 'plants' });

/** @param {string} zone */
export const spotsIn = zone => SPOTS.filter(s => s.zone === zone);
/** @param {string} zone @param {number} slot */
export const ownSpot = (zone, slot) => SPOTS.find(s => s.zone === zone && s.owner === slot);

/**
 * Is this point inside a building (lit, not affected by the night outside)?
 * @param {string} level
 * @param {number} x
 */
export function isIndoors(level, x) {
  if (level === 'OR') return false;
  if (level !== 'G') return true;
  return (x > hx && x < hx + HOME.w) || (x > ox && x < ox + OFFICE.w);
}

/**
 * Is whoever settles on this spot out in the weather: outdoors, with no roof overhead?
 * @param {Spot} spot
 */
export const isOpenAir = spot => !spot.roofed && !isIndoors(spot.level, spot.x);

/**
 * The room a point is in; null when it is in none.
 * @param {string} level
 * @param {number} x
 */
export function roomAt(level, x) {
  return ROOMS.find(room => room.level === level && x >= room.x0 && x < room.x1) || null;
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

/**
 * Connections between levels: [levelA, xA, levelB, xB, kind].
 * @type {Array<[string, number, string, number, 'stairs'|'lift']>}
 */
const LINKS = [['G', STAIRS.low.x, 'H1', STAIRS.high.x, 'stairs']];
for (let i = 0; i < LIFT.levels.length; i++) {
  for (let j = i + 1; j < LIFT.levels.length; j++) LINKS.push([LIFT.levels[i], LIFT.x, LIFT.levels[j], LIFT.x, 'lift']);
}

/** @param {string} level */
function hopsFrom(level) {
  const hops = [];
  for (const [a, xa, b, xb, kind] of LINKS) {
    if (a === level) hops.push({ to: b, fromX: xa, toX: xb, kind });
    else if (b === level) hops.push({ to: a, fromX: xb, toX: xa, kind });
  }
  return hops;
}

/**
 * A leg of a route: a walk along a level to `x`, or the stairs or the lift from one level to another.
 * Whoever goes by a leg keeps on it how far they have got (sim/actor.js): that it has begun
 * (`started`), the share of the stairs climbed (`progress`), the seconds spent at the lift (`time`).
 * @typedef {{t: 'walk', x: number}
 *   | {t: 'stairs'|'lift', from: string, to: string, fromX: number, toX: number, started?: boolean, progress?: number, time?: number}} Leg
 */

/**
 * Plans how to get from one point to another.
 * @param {string} fromLevel
 * @param {number} fromX
 * @param {string} toLevel
 * @param {number} toX
 * @returns {Leg[]}
 */
export function planRoute(fromLevel, fromX, toLevel, toX) {
  // breadth-first search over levels (there are five of them)
  const cameBy = new Map([[fromLevel, null]]);
  const queue = [fromLevel];
  while (queue.length && !cameBy.has(toLevel)) {
    const level = queue.shift();
    for (const hop of hopsFrom(level)) {
      if (cameBy.has(hop.to)) continue;
      cameBy.set(hop.to, { ...hop, from: level });
      queue.push(hop.to);
    }
  }
  if (!cameBy.has(toLevel)) throw new Error(`no route from ${fromLevel} to ${toLevel}`);

  const hops = [];
  for (let level = toLevel; cameBy.get(level); level = cameBy.get(level).from) hops.unshift(cameBy.get(level));

  /** @type {Leg[]} */
  const legs = [];
  let x = fromX;
  for (const hop of hops) {
    if (x !== hop.fromX) legs.push({ t: 'walk', x: hop.fromX });
    legs.push({ t: hop.kind, from: hop.from, to: hop.to, fromX: hop.fromX, toX: hop.toX });
    x = hop.toX;
  }
  if (x !== toX) legs.push({ t: 'walk', x: toX });
  return legs;
}

/**
 * Total walking distance of a route, used to decide whether to hurry.
 * @param {Leg[]} legs
 * @param {number} fromX
 */
export function routeLength(legs, fromX) {
  let x = fromX;
  let total = 0;
  for (const leg of legs) {
    if (leg.t === 'walk') {
      total += Math.abs(leg.x - x);
      x = leg.x;
    } else {
      total += leg.t === 'stairs' ? 70 : 40;
      x = leg.toX;
    }
  }
  return total;
}
