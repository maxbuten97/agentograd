/**
 * A thunderstorm over the town: a stroke of lightning now and then, and its thunder a moment later.
 * Pure: world/weather.js draws the stroke, sfx/ makes the thunder.
 */

import { STRIKE_SECONDS } from '../world/weather.js';
import { seededRandom } from '../gfx/pixels.js';

/** @import { Strike } from '../world/weather.js' */

/**
 * Lightning strikes this often (seconds between strokes, from..to), and is heard this much later.
 * @type {[number, number]}
 */
const STRIKE_EVERY = [5, 16];
/** @type {[number, number]} */
const THUNDER_AFTER = [0.4, 2];
/** How soon the first stroke comes once a thunderstorm has begun. */
const FIRST_STROKE_IN = 1.5;

export class Storm {
  constructor() {
    /**
     * the stroke of lightning that is in the sky now: { age, seed, at } (world/weather.js drawLightning), or null
     * @type {Strike|null}
     */
    this.strike = null;
    /** seconds until the next stroke, and until the last one is heard (null: nothing to hear) */
    this.nextIn = 0;
    /** @type {number|null} */
    this.thunderIn = null;
    this.strokes = 0;
    this.random = seededRandom(20261122);
  }

  /** A thunderstorm has begun: the first stroke is not long in coming. */
  begin() {
    this.nextIn = FIRST_STROKE_IN;
  }

  /**
   * @param {number} dt seconds since the last call
   * @param {boolean} thunder there is a thunderstorm now
   * @returns {boolean} thunder is heard at this moment
   */
  update(dt, thunder) {
    let heard = false;
    if (this.strike) {
      this.strike.age += dt;
      if (this.strike.age >= STRIKE_SECONDS) this.strike = null;
    }
    if (this.thunderIn !== null) {
      this.thunderIn -= dt;
      if (this.thunderIn <= 0) {
        this.thunderIn = null;
        heard = true;
      }
    }
    if (!thunder) return heard;
    this.nextIn -= dt;
    if (this.nextIn > 0) return heard;
    /** @param {[number, number]} span from..to */
    const between = ([from, to]) => from + this.random() * (to - from);
    this.strike = { age: 0, seed: this.strokes++, at: 0.12 + this.random() * 0.76 };
    this.thunderIn = between(THUNDER_AFTER);
    this.nextIn = between(STRIKE_EVERY);
    return heard;
  }
}
