/**
 * Agent characters: a head (hair style) composed with a body pose, recoloured per agent.
 * All art faces right; the renderer mirrors it for the other direction.
 *
 * Colour roles in the art. Every material has a base tone and, for machines that have the colours,
 * a second and a third one (see `legendOf`): a machine with one tone per material paints them all alike.
 *   O outline
 *   h hair        H its shine       d its dark underside
 *   s skin        S its shade       e eye   w the white of the eye
 *   c shirt       C its shade       k its lit shoulder
 *   l trousers    L their shade     j their lit side      B belt
 *   b shoes       t their lit toe
 *   x accent (cap, robot lights)    X its light   z its dark
 */

import { c3, shade, PAL } from './palette.js';
import { art, makeCanvas, ctxOf, hashString } from './pixels.js';
import { finishSurfaces } from './finish.js';

/**
 * @import { Sprite } from './pixels.js'
 * @import { Machine } from './machines.js'
 */

// ---------------------------------------------------------------------------------------------
// Heads: 14x15, the 10x9 head box sits at (2,3) so hair can spill above, behind and below it.
// ---------------------------------------------------------------------------------------------

const BLANK14 = '..............';
const FACE = [
  '..OdhsswessO..',
  '..OdSsswessO..',
  '...OSsssSsO...',
  '....OOOOOO....',
];

const HEADS = {
  short: [
    BLANK14, BLANK14, BLANK14,
    '....OOOOOO....',
    '...OHHHhhhO...',
    '..OHHhhhhhhO..',
    '..OdhhhhhhhO..',
    '..OdhhSSSSsO..',
    ...FACE,
    BLANK14, BLANK14, BLANK14,
  ],
  long: [
    BLANK14, BLANK14, BLANK14,
    '....OOOOOO....',
    '...OHHHhhhO...',
    '..OHHhhhhhhO..',
    '..OhhhhhhhhO..',
    '..OhhhhSSSsO..',
    '..OhhhswessO..',
    '..OhdSswessO..',
    '..OhdOssSsO...',
    '..OhddOOOO....',
    '..OHhdO.......',
    '...OhdO.......',
    '....OO........',
  ],
  spiky: [
    BLANK14,
    '.....O...O....',
    '....OHO.OHO...',
    '...OHhhOHhhO..',
    '..OHhhhhhhhO..',
    '..OhhhhhhhhO..',
    '..OdhhhhhhhO..',
    '..OdhSSSSSsO..',
    ...FACE,
    BLANK14, BLANK14, BLANK14,
  ],
  bun: [
    BLANK14,
    '..OOO.........',
    '.OhHHO........',
    '.OdhhOOOOO....',
    '..OOHHHhhhO...',
    '..OHHhhhhhhO..',
    '..OdhhhhhhhO..',
    '..OdhhSSSSsO..',
    ...FACE,
    BLANK14, BLANK14, BLANK14,
  ],
  cap: [
    BLANK14, BLANK14, BLANK14,
    '....OOOOOO....',
    '...OXXxxxxO...',
    '..OXxxxxxxxOO.',
    '..OxxxxxxxzzzO',
    '..OdhSSSSsOOO.',
    ...FACE,
    BLANK14, BLANK14, BLANK14,
  ],
};

const HEAD_BOX = { x: 2, y: 3 };
/** The eye inside the head sprite, two pixels tall: its white at `x`, the pupil in front of it. */
const EYE = { x: 7, y: 8, pupilX: 8 };

// ---------------------------------------------------------------------------------------------
// Bodies: 16x24, feet on the bottom row. `head` is where the head box goes; `hand` the grip point.
// ---------------------------------------------------------------------------------------------

const BLANK16 = '................';
/** @param {number} startRow @param {string[]} rows @returns {string[]} the rows, with that many blank ones above them */
const pad = (startRow, rows) => [...Array(startRow).fill(BLANK16), ...rows];

const TORSO = {
  mid: ['....OkkccccO....', '....OkcCCccO....', '....OccCCccO....', '....OccCCcCO....', '....OccssCCO....'],
  back: ['....OkkccccO....', '....OkCCcccO....', '....OCCccccO....', '...OCCccccCO....', '...OssOcccCO....'],
  fore: ['....OkkccccO....', '....OkccCCcO....', '....OccccCCO....', '....OcccccCCO...', '....OccccOssO...'],
  reach1: ['....OkkccccO....', '....OkcCCCCOO...', '....OcccCCCssO..', '....OccccccOO...', '....OcccccCO....'],
  reach2: ['....OkkccccO....', '....OkcCCccO....', '....OccCCCCOO...', '....OcccCCCssO..', '....OccccccOO...'],
  bare: ['....OkkcccCCO...', '....OkccccCO....', '....OccccccO....', '....OcccccCO....', '....OcccccCO....'],
  sip: ['....OkkcccCCO...', '....OkcccCCO....', '....OccccccO....', '....OcccccCO....', '....OcccccCO....'],
};

const LEGS = {
  stand: [
    '....OOBBBBOO....', '.....OjlllO.....', '.....OjlllO.....', '.....OllllO.....', '.....OlllLO.....',
    '.....OlllLO.....', '.....OlllLO.....', '.....OtbbbO.....', '.....ObbbbbO....', '.....OOOOOOO....',
  ],
  stride1: [
    '....OOBBBBOO....', '.....OjlllO.....', '....OLLllllO....', '...OLLLOOlllO...', '...OLLO..OlllO..',
    '..OLLO....OllO..', '..OLLO....OllO..', '..ObbO....OtbOO.', '..ObbbO...ObbbO.', '..OOOOO...OOOOO.',
  ],
  pass1: [
    '....OOBBBBOO....', '.....OjlllO.....', '.....OjlllO.....', '....OLLlllO.....', '...OLLOlllO.....',
    '...OLLOlllO.....', '...ObbOlllO.....', '...OOOOtbbO.....', '......ObbbbO....', '......OOOOOO....',
  ],
  stride2: [
    '....OOBBBBOO....', '.....OjlllO.....', '....OjlllLLO....', '...OjllOOLLLO...', '...OllO..OLLLO..',
    '..OllO....OLLO..', '..OllO....OLLO..', '..OtbO....ObbOO.', '..ObbbO...ObbbO.', '..OOOOO...OOOOO.',
  ],
  pass2: [
    '....OOBBBBOO....', '.....OjlllO.....', '.....OjlllO.....', '....OjlLLLO.....', '...OllOLLLO.....',
    '...OllOLLLO.....', '...OtbOLLLO.....', '...OOOObbbO.....', '......ObbbbO....', '......OOOOOO....',
  ],
};

const ARM_UP_1 = ['.............OO.', '............OssO', '............OCO.', '...........OCCO.', '...........OCO..'];
const ARM_UP_2 = [BLANK16, '.............OO.', '............OssO', '...........OCCO.', '...........OCO..'];
const ARM_SIP = [BLANK16, BLANK16, '.............OO.', '............OssO', '...........OCCO.'];

const SEATED_LEGS = [
  '...OjjjjjjlllO..', '...OllllllllLO..', '...OOOOOOOllLO..', '.........OllLO..', '.........OllLO..',
  '.........OllLO..', '.........OtbbbO.', '.........OOOOOO.',
];

/** @param {keyof typeof TORSO} torso @param {keyof typeof LEGS} legs */
const standing = (torso, legs) => pad(9, [...TORSO[torso], ...LEGS[legs]]);
/** @param {string[]} arm the rows of the arm, over the head @param {keyof typeof TORSO} torso */
const armRaised = (arm, torso) => pad(4, [...arm, ...TORSO[torso], ...LEGS.stand]);

const BODIES = {
  stand: { rows: standing('mid', 'stand'), head: [3, 0] },
  stand2: { rows: standing('mid', 'stand'), head: [3, 1] },
  walk1: { rows: standing('back', 'stride1'), head: [3, 1] },
  walk2: { rows: standing('mid', 'pass1'), head: [3, 0] },
  walk3: { rows: standing('fore', 'stride2'), head: [3, 1] },
  walk4: { rows: standing('mid', 'pass2'), head: [3, 0] },
  reach1: { rows: standing('reach1', 'stand'), head: [3, 0], hand: [12, 11] },
  reach2: { rows: standing('reach2', 'stand'), head: [3, 0], hand: [12, 12] },
  up1: { rows: armRaised(ARM_UP_1, 'bare'), head: [3, 0], hand: [14, 5] },
  up2: { rows: armRaised(ARM_UP_2, 'bare'), head: [3, 0], hand: [14, 6] },
  sip: { rows: armRaised(ARM_SIP, 'sip'), head: [3, 0], hand: [14, 7] },
  sit: {
    rows: pad(12, ['...OkkccccO.....', '...OkcCCccO.....', '...OccCCccO.....', '...OccCCccOOOO..', '...OllssjjjllO..', ...SEATED_LEGS.slice(1)]),
    head: [2, 3],
  },
  sit2: {
    rows: pad(12, ['...OkkccccO.....', '...OkcCCccO.....', '...OccCCccO.....', '...OccCCccOOOO..', '...OllssjjjllO..', ...SEATED_LEGS.slice(1)]),
    head: [2, 4],
  },
  type1: {
    rows: pad(12, ['...OkkccccOO....', '...OkcCCCCCssO..', '...OccccccOOO...', '...OccccccOOOO..', ...SEATED_LEGS]),
    head: [2, 3],
    hand: [12, 13],
  },
  type2: {
    rows: pad(12, ['...OkkccccOOOO..', '...OkcCCCCCCssO.', '...OccccccOOOO..', '...OccccccOOOO..', ...SEATED_LEGS]),
    head: [2, 3],
    hand: [13, 13],
  },
  sitsip: {
    rows: pad(9, ['............OO..', '...........OssO.', '..........OCCO..', '...OkkcccCCCO...', '...OkcccCCOO....', '...OccccccO.....', '...OccccccOOOO..', ...SEATED_LEGS]),
    head: [2, 3],
    hand: [13, 10],
  },
};

/** Frame canvas: the 16x24 body sits at (3,4), leaving room for hair and a raised arm. */
export const FRAME = { w: 22, h: 28, bodyX: 3, bodyY: 4, footX: 11 };

// ---------------------------------------------------------------------------------------------
// Looks
// ---------------------------------------------------------------------------------------------

/**
 * A material in two colours of the grid: its base and its second tone.
 * @param {string} a @param {string} b
 * @returns {[string, string]}
 */
const pair = (a, b) => [c3(a), c3(b)];
const SKINS = [pair('764', '643'), pair('653', '532'), pair('542', '421'), pair('431', '310')];
const HAIRS = [pair('112', '223'), pair('210', '321'), pair('310', '521'), pair('641', '763'), pair('520', '741'), pair('445', '667'), pair('124', '246'), pair('513', '735'), pair('032', '153')];
const SHIRTS = [pair('611', '400'), pair('730', '510'), pair('751', '530'), pair('252', '031'), pair('155', '033'), pair('247', '125'), pair('526', '304'), pair('735', '513'), pair('667', '445'), pair('223', '112')];
const TROUSERS = [pair('124', '012'), pair('334', '223'), pair('321', '210'), pair('231', '120'), pair('112', '001')];
const SHOES = [c3('112'), c3('310'), c3('511'), c3('556')];
const STYLES = ['short', 'long', 'spiky', 'bun', 'cap', 'short', 'long'];

export const NAMES = [
  'БАЙТ', 'ПИКСЕЛЬ', 'КЕША', 'ГИТА', 'НОДА', 'ПАТЧ', 'ЛИНТ', 'ДЖЕЙСОН', 'РЕГЕКС', 'ПИНГ', 'РУБИ', 'АДА',
  'ТОКЕН', 'СКРИПТ', 'МЕРЖ', 'ДЕББИ', 'КУКИ', 'СПРИНТ', 'ТИКЕТ', 'СТЕК', 'БУФЕР', 'ХЕШ', 'ЛЯМБДА', 'КЛОД',
];

/**
 * How an agent looks: the style of its hair and the colours it is made of. A material is a pair of
 * colours: its base and its shade (see `legendOf` for what a machine makes of them).
 * @typedef {object} Look
 * @property {string} name the name it would like to have
 * @property {keyof typeof HEADS} style
 * @property {[string, string]} skin
 * @property {[string, string]} hair
 * @property {[string, string]} shirt
 * @property {[string, string]} accent
 * @property {[string, string]} trousers
 * @property {string} shoes
 * @property {boolean} glasses
 */

/**
 * A stable look for an agent id: the same session always gets the same character.
 * `name` is the name it would like to have; the director gives another one if it is taken.
 * @param {string} id
 * @returns {Look}
 */
export function makeLook(id) {
  const h = hashString(id);
  const pick = (list, shift) => list[(h >>> shift) % list.length];
  const shirtIndex = (h >>> 12) % SHIRTS.length;
  return {
    name: NAMES[h % NAMES.length],
    style: pick(STYLES, 5),
    skin: pick(SKINS, 8),
    hair: pick(HAIRS, 16),
    shirt: SHIRTS[shirtIndex],
    accent: SHIRTS[(shirtIndex + 4) % SHIRTS.length],
    trousers: pick(TROUSERS, 20),
    shoes: pick(SHOES, 24),
    glasses: ((h >>> 27) & 3) === 0,
  };
}

/** Eyes and glasses: as dark as an outline without being one, so that no machine softens them away. */
const EYE_INK = c3('001');
const EYE_WHITE = c3('677');

/**
 * Colour of every role in the art, for a machine with `tones` tones per material.
 * A look names two colours per material; the third tone is one step lighter (or darker) on the
 * colour grid. With fewer tones the extra roles fall back on the base, and details that are only
 * a change of tone (the white of the eye, the belt) are not there at all.
 * @param {Look} look
 * @param {number} tones
 */
function legendOf(look, tones) {
  const two = tones >= 2;
  const three = tones >= 3;
  const { hair, skin, shirt, trousers, shoes, accent } = look;
  return {
    O: PAL['0'],
    h: hair[0], H: two ? hair[1] : hair[0], d: three ? shade(hair[0], -1) : hair[0],
    s: skin[0], S: two ? skin[1] : skin[0],
    e: EYE_INK, w: three ? EYE_WHITE : skin[0],
    c: shirt[0], C: two ? shirt[1] : shirt[0], k: three ? shade(shirt[0], 1) : shirt[0],
    l: trousers[0], L: two ? trousers[1] : trousers[0], j: three ? shade(trousers[0], 1) : trousers[0],
    B: three ? shoes : trousers[0],
    b: shoes, t: three ? shade(shoes, 1) : shoes,
    x: accent[0], X: three ? shade(accent[0], 1) : two ? accent[1] : accent[0], z: two ? accent[1] : accent[0],
  };
}

/**
 * An open umbrella, held over the head: the canopy in the character's accent colour, the shaft
 * going down behind the head (the renderer draws the umbrella first, the character over it).
 */
const UMBRELLA = [
  '......OOOOO......',
  '....OOXXxxxOO....',
  '..OOXXxxxxxxxOO..',
  '.OXXxxxxxxxxxxzO.',
  'OXxxxxxxxxxxxxxzO',
  'OOOOOOOO3OOOOOOOO',
  '........3........',
  '........3........',
  '........3........',
];

/**
 * A frame of a character: the sprite of a pose, where its eye is (a blink closes `w` pixels of it, on
 * two rows) and where its hand is (null in a pose that holds nothing out).
 * @typedef {Sprite & {eye: {x: number, y: number, w: number}, hand: {x: number, y: number}|null}} Frame
 */

/**
 * An agent as a machine draws it.
 * @typedef {object} Character
 * @property {Look} look
 * @property {[string, string]} lids the two rows of a closed eye, in this machine's tones of the skin
 * @property {Record<string, Frame>} frames by the name of the pose: the names of BODIES
 * @property {Sprite} sleeping its head lying on its back
 * @property {Sprite} portrait head and shoulders
 * @property {Sprite} umbrella what it holds over its head in the rain
 */

/**
 * machine id -> (agent id -> character): every machine draws its own cast
 * @type {Map<string, {characters: Map<string, Character>, bots: Map<string, Record<string, Sprite>>}>}
 */
const casts = new Map();

/** @param {Machine} machine */
function castOf(machine) {
  if (!casts.has(machine.id)) casts.set(machine.id, { characters: new Map(), bots: new Map() });
  return casts.get(machine.id);
}

/**
 * @param {string} id agent id
 * @param {Machine} machine
 * @returns {Character}
 */
export function characterFor(id, machine) {
  const { characters } = castOf(machine);
  let character = characters.get(id);
  if (character) return character;

  const look = makeLook(id);
  const { tones } = machine.surfaces;
  const legend = legendOf(look, tones);
  const head = art(`head:${look.style}`, HEADS[look.style], legend);
  if (look.glasses) {
    const ctx = ctxOf(head.canvas);
    ctx.fillStyle = EYE_INK;
    ctx.fillRect(5, EYE.y, 3, 1);
    ctx.fillRect(EYE.pupilX + 1, EYE.y, 1, 1);
  }
  // what a blink closes: the pupil, and the white of the eye where the machine shows one
  const eyeBox = legend.w === legend.s ? { x: EYE.pupilX, w: 1 } : { x: EYE.x, w: 2 };

  /** @type {Record<string, Frame>} */
  const frames = {};
  for (const [name, def] of Object.entries(BODIES)) {
    const body = art(`body:${name}`, def.rows, legend);
    const canvas = makeCanvas(FRAME.w, FRAME.h);
    const ctx = ctxOf(canvas);
    ctx.drawImage(body.canvas, FRAME.bodyX, FRAME.bodyY);
    const headX = FRAME.bodyX + def.head[0] - HEAD_BOX.x;
    const headY = FRAME.bodyY + def.head[1] - HEAD_BOX.y;
    ctx.drawImage(head.canvas, headX, headY);
    finishSurfaces(canvas, machine.surfaces);
    frames[name] = {
      canvas,
      w: FRAME.w,
      h: FRAME.h,
      eye: { x: headX + eyeBox.x, y: headY + EYE.y, w: eyeBox.w },
      hand: def.hand ? { x: FRAME.bodyX + def.hand[0], y: FRAME.bodyY + def.hand[1] } : null,
    };
  }

  // asleep: the head lies on its back (rotated a quarter turn, face up)
  const sleeping = makeCanvas(head.h, head.w);
  const sleepCtx = ctxOf(sleeping);
  sleepCtx.translate(0, head.w);
  sleepCtx.rotate(-Math.PI / 2);
  sleepCtx.drawImage(head.canvas, 0, 0);
  finishSurfaces(sleeping, machine.surfaces);

  // portrait: head and shoulders of the standing frame
  const portrait = makeCanvas(16, 17);
  ctxOf(portrait).drawImage(frames.stand.canvas, -3, -1);

  const umbrella = art('umbrella', UMBRELLA, legend);
  finishSurfaces(umbrella.canvas, machine.surfaces);

  character = {
    look,
    /** the two rows of a closed eye, in this machine's tones of the skin */
    lids: [legend.s, legend.S],
    frames,
    sleeping: { canvas: sleeping, w: head.h, h: head.w },
    portrait: { canvas: portrait, w: 16, h: 17 },
    /** what it holds over its head in the rain */
    umbrella,
  };
  characters.set(id, character);
  return character;
}

// ---------------------------------------------------------------------------------------------
// Helper robots (subagents): 12x14
// ---------------------------------------------------------------------------------------------

const BOT_BASE = [
  '......x.....',
  '......0.....',
  '..00000000..',
  '.0666666650.',
  '.0600000050.',
  '.0600k00k50.',
  '.0600000050.',
  '.0666666550.',
  '..00000000..',
  '..04x44x40..',
  '.0044444400.',
  '..04444440..',
  '..00000000..',
  '..020..020..',
];

/** @param {Record<number, string>} changes the rows of the robot that differ, by their number */
const withRows = (changes) => BOT_BASE.map((row, y) => changes[y] || row);

const BOT_FRAMES = {
  idle1: BOT_BASE,
  idle2: withRows({ 0: '......X.....' }),
  blink: withRows({ 5: '.0600000050.' }),
  roll1: withRows({ 13: '..002..002..' }),
  roll2: withRows({ 13: '..200..200..' }),
  work1: withRows({ 0: '......X.....', 10: '.00444444003' }),
  work2: withRows({ 5: '.06000k0k50.', 9: '..04x44x403.' }),
  off: withRows({ 0: '......3.....', 5: '.0600200250.', 9: '..04344340..' }),
};

/**
 * @param {[string, string]} accent base and light accent colours (the parent agent's shirt)
 * @param {Machine} machine
 * @returns {Record<string, Sprite>} the frames of the robot, by their names: the names of BOT_FRAMES
 */
export function botFor(accent, machine) {
  const { bots } = castOf(machine);
  const key = accent.join();
  let bot = bots.get(key);
  if (!bot) {
    bot = {};
    for (const [name, rows] of Object.entries(BOT_FRAMES)) {
      bot[name] = art(`bot:${name}`, rows, { x: accent[0], X: c3('777') });
      finishSurfaces(bot[name].canvas, machine.surfaces);
    }
    bots.set(key, bot);
  }
  return bot;
}
export const BOT = { w: 12, h: 14, footX: 6 };
