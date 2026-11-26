/**
 * Short-lived signs of work: sparks, sheets of paper, and words that rise and fade.
 * The director adds them when something happens to an agent (sim/events.js); they live in world
 * coordinates and know nothing about agents.
 */

import { c3 } from '../gfx/palette.js';
import { rect, seededRandom } from '../gfx/pixels.js';
import { drawText, fitText, textWidth, LINE_H } from '../gfx/font.js';

/** @import { Machine } from '../gfx/machines.js' */

/** A rising word is cut to this width: file names can be long. */
const WORD_MAX_W = 110;

/**
 * A word lives this long, in seconds, and rises this far, in pixels: at a steady pace. Words that
 * all rise at one pace keep the distance they have, which is what lets several be read at once.
 */
const WORD_LIFE = 1.6;
const WORD_RISE = 20;
const RISE_SPEED = WORD_RISE / WORD_LIFE;
/**
 * The least distance between the tops of two words one above the other: a line of text with its
 * outline, and a pixel more, because each is drawn on whole pixels by itself.
 */
const WORD_GAP = LINE_H + 1;
/** A word that would have to wait longer than this for its place is not said: by then it is old news. */
const WORD_MAX_WAIT = 3.2;
/** Sums of fractions come out a hair off: what differs by less than this is the same. */
const NEARLY = 1e-6;

const MAX_SPARKS = 240;
/** No more words than this are kept, shown and waiting together: the whole town has room for fewer. */
const MAX_WORDS = 60;

/**
 * A spark, or a sheet of paper: a small rectangle that flies apart and falls. `mark` is the colour of
 * the line across a sheet (null for a spark); `age` and `life` are in seconds.
 * @typedef {{x: number, y: number, w: number, h: number, mark: string|null, vx: number, vy: number, gravity: number,
 *            age: number, life: number, color: string}} Spark
 */

/**
 * A word that rises and fades: where it starts (`x` is its middle, `half` half its width), who says it
 * (`from`), whether it is its speaker's last for now (`final`). `age` is negative while it waits to appear.
 * @typedef {{x: number, y: number, half: number, text: string, color: string, age: number, life: number,
 *            from: string|null, final: boolean}} Word
 */

/**
 * Whether two words can ever be drawn over each other: they stand over one another, and not so
 * far apart in height that one could not reach the other while it rises.
 * @param {Word} one
 * @param {Word} other
 */
const mayMeet = (one, other) => Math.abs(one.x - other.x) < one.half + other.half && Math.abs(one.y - other.y) < WORD_RISE + WORD_GAP;

/** Sets of colours for bursts of sparks. */
export const SPARKS = {
  /** keys being hit: the colours of highlighted code */
  keys: [c3('277'), c3('574'), c3('774'), c3('757')],
  fail: [c3('722'), c3('750'), c3('722'), c3('774')],
  party: [c3('774'), c3('735'), c3('277'), c3('574'), c3('722'), c3('777')],
  smoke: [c3('445'), c3('556'), c3('334')],
  signal: [c3('277'), c3('577'), c3('777')],
  report: [c3('774'), c3('777'), c3('750')],
};

/** Colours of rising words. */
const TONES = { good: c3('574'), bad: c3('733'), cheer: c3('774'), calm: c3('667') };

export class Effects {
  constructor() {
    /** @type {Spark[]} */
    this.sparks = [];
    /** @type {Word[]} */
    this.words = [];
    this.random = seededRandom(1987);
  }

  /**
   * Sparks flying apart from a point.
   * @param {number} x where, in world coordinates
   * @param {number} y
   * @param {string[]} colors one of SPARKS
   * @param {{count?: number, speed?: number, lift?: number, life?: number, gravity?: number}} [how]
   *        `lift` is the upward push every spark gets (pixels per second), `gravity` pulls them back down
   */
  burst(x, y, colors, { count = 8, speed = 26, lift = 26, life = 0.7, gravity = 90 } = {}) {
    const random = this.random;
    for (let i = 0; i < count; i++) {
      const angle = random() * Math.PI * 2;
      const pace = speed * (0.35 + random() * 0.65);
      this.sparks.push({
        x, y, w: 1, h: 1, mark: null,
        vx: Math.cos(angle) * pace, vy: Math.sin(angle) * pace - lift, gravity,
        age: 0, life: life * (0.6 + random() * 0.6), color: colors[i % colors.length],
      });
    }
    if (this.sparks.length > MAX_SPARKS) this.sparks.splice(0, this.sparks.length - MAX_SPARKS);
  }

  /**
   * A sheet of paper leaving a desk: it is tossed up and to the side, and sails down.
   * @param {number} x where, in world coordinates
   * @param {number} y
   * @param {number} towards 1 to the right, -1 to the left
   */
  sheet(x, y, towards) {
    const random = this.random;
    this.sparks.push({
      x, y, w: 3, h: 4, mark: c3('445'),
      vx: towards * (10 + random() * 14), vy: -34 - random() * 10, gravity: 55,
      age: 0, life: 1.1, color: c3('777'),
    });
  }

  /**
   * A word that rises from a point and fades.
   *
   * Two words are never drawn over each other. A word whose place is taken (two things done at one
   * moment by one agent say their words at one point; a neighbour says a wide one) appears when the
   * words in its way have risen a line above where it starts; as all rise at one pace, that line
   * stays between them. A word that would wait too long for its turn is not said at all.
   *
   * @param {number} x where it starts, in world coordinates: the middle of its width
   * @param {number} y
   * @param {string} text
   * @param {keyof typeof TONES} tone one of TONES
   * @param {object} [how]
   * @param {string|null} [how.from] who says it: any key that tells one speaker from another
   * @param {boolean} [how.final] the speaker's last word for now (the end of a turn). It is always
   *        said, and soon: what its speaker had not yet got to say is dropped, and the words of
   *        others still waiting in its way let it go first.
   * @returns {boolean} whether the word will be said
   */
  word(x, y, text, tone, { from = null, final = false } = {}) {
    // (a word from nowhere has no place to wait for)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const fitted = fitText(text, WORD_MAX_W);
    // half its width, with the outline, and a pixel for being drawn on whole pixels
    const half = Math.ceil(textWidth(fitted) / 2) + 2;
    /** @type {Word} */
    const word = { x, y, half, text: fitted, color: TONES[tone], age: 0, life: WORD_LIFE, from, final };
    if (!final) return this.queue(word);

    /** @param {Word} other */
    const waiting = other => other.age < 0 && !other.final;
    if (from !== null) this.words = this.words.filter(other => !(waiting(other) && other.from === from));
    const behind = this.words.filter(other => waiting(other) && mayMeet(other, word));
    this.words = this.words.filter(other => !behind.includes(other));
    this.queue(word);
    // (they take their turn again in the order they were waiting in: whoever was to appear sooner, first)
    for (const other of behind.sort((a, b) => b.age - a.age)) this.queue(other);
    return true;
  }

  /**
   * Gives a word its turn: the moment from which nothing is in its way.
   * @param {Word} word
   * @returns {boolean} false when that moment is too far off, or the town is full of words: the word
   *          is then not said (a speaker's last word always is)
   */
  queue(word) {
    // `wait`: in how many seconds the word appears. The other word began (or will begin) `-other.age`
    // seconds from now; once both are rising, the other stands `apart` pixels below this one, for good.
    let wait = 0;
    for (let settled = false; !settled;) {
      settled = true;
      for (const other of this.words) {
        if (!mayMeet(other, word)) continue;
        const begins = -other.age;
        const apart = other.y - word.y + (begins - wait) * RISE_SPEED;
        // (words that are never on the screen together cannot meet)
        if (Math.abs(apart) >= WORD_GAP - NEARLY || Math.abs(begins - wait) >= WORD_LIFE + NEARLY) continue;
        // until the other one is a line above, or a moment after it has gone: always later than `wait` was
        wait = begins + Math.min(WORD_LIFE + 2 * NEARLY, (other.y - word.y + WORD_GAP) / RISE_SPEED);
        settled = false;
      }
    }
    if (!word.final && (wait > WORD_MAX_WAIT || this.words.length >= MAX_WORDS)) return false;
    word.age = -wait;
    this.words.push(word);
    return true;
  }

  /** @param {number} dt seconds since the last call */
  update(dt) {
    for (const spark of this.sparks) {
      spark.age += dt;
      spark.vy += spark.gravity * dt;
      spark.x += spark.vx * dt;
      spark.y += spark.vy * dt;
    }
    for (const word of this.words) word.age += dt;
    this.sparks = this.sparks.filter(spark => spark.age < spark.life);
    this.words = this.words.filter(word => word.age < word.life);
  }
}

/**
 * Where a word is drawn at this moment of its life.
 * @param {Pick<Word, 'y'|'age'>} word
 * @returns {number|null} the y of its top; null while it waits to appear
 */
export function wordTop(word) {
  // (put on a whole pixel once, here: two words a line and a pixel apart stay at least a line apart)
  return word.age < 0 ? null : Math.round(word.y - word.age * RISE_SPEED);
}

/** The last part of an effect's life, when it goes out. */
const GOING_OUT = 0.35;

/**
 * How much of an effect shows as it goes out. A machine with patterns lets it fade;
 * an 8-bit one can only show a thing or not, so there it flickers.
 * @param {{age: number, life: number}} effect a spark or a word
 * @param {Machine} machine
 * @returns {number} 0..1 opacity
 */
function presence(effect, machine) {
  const left = 1 - effect.age / effect.life;
  if (left >= GOING_OUT) return 1;
  if (machine.dithers) return left / GOING_OUT;
  return Math.floor(effect.age * 24) % 2 ? 1 : 0;
}

/** @param {CanvasRenderingContext2D} ctx @param {Effects} effects @param {Machine} machine */
export function drawEffects(ctx, effects, machine) {
  for (const spark of effects.sparks) {
    const shown = presence(spark, machine);
    if (!shown) continue;
    ctx.globalAlpha = shown;
    rect(ctx, spark.x, spark.y, spark.w, spark.h, spark.color);
    if (spark.mark) rect(ctx, Math.round(spark.x) + 1, Math.round(spark.y) + 1, spark.w - 2, 1, spark.mark);
  }
  for (const word of effects.words) {
    const top = wordTop(word);
    const shown = top === null ? 0 : presence(word, machine);
    if (!shown) continue;
    ctx.globalAlpha = shown;
    drawText(ctx, word.text, word.x, top, word.color, { outline: c3('001'), align: 'center' });
  }
  ctx.globalAlpha = 1;
}
