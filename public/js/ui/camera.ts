/**
 * The camera of the town: whom it watches and where it stands. Left to itself it watches whoever is
 * most worth watching, taking turns among equals, and follows them. A person who picks somebody, or
 * moves the town about, takes it over until they hand it back.
 * Pure: main.ts tells it what the person does and how wide the view is.
 */

import { WORLD } from '../world/map.ts';

/** How much an agent is worth watching, by what it is doing. */
const RANK = { attention: 5, work: 4, supervise: 3, break: 2, leisure: 1.5, home: 1, sleep: 0 };
/** How long the camera stays with one of several that are equally worth watching. */
const TURN_MS = 14000;
/** How far past either end of the town the camera may look. */
const EDGE = 30;
/** How fast it catches up with whom it follows: this share of the way a second. */
const CATCH_UP = 3.5;

/**
 * Whoever the camera may watch: what it needs to know of an actor of the town (sim/actor.ts) — which
 * one it is, and what it is doing (the mode of sim/presence.ts).
 */
type Watched = {id: string, intent: {mode: keyof typeof RANK}};

export class Camera {
  declare x: number;
  declare auto: boolean;
  declare follow: boolean;
  declare selectedId: string|null;
  declare pickedAt: number;

  constructor() {
    /** where the left edge of the view stands, in world pixels */
    this.x = WORLD.w / 2;
    /** the camera picks whom to watch by itself */
    this.auto = true;
    /** it follows the selected actor */
    this.follow = true;
    /** whom it watches: the id of an agent or of a helper, or null */
    this.selectedId = null;
    /** when it began to watch them, on the clock of `pick`; -Infinity: its turn with them is over */
    this.pickedAt = -Infinity;
  }

  /** A town that is opened anew: nobody is watched yet, and the camera looks after itself. */
  reset() {
    this.selectedId = null;
    this.auto = true;
    this.follow = true;
  }

  /**
   * Chooses whom to watch, when that is left to the camera; a camera in the person's hands only lets
   * go of somebody who has left town.
   * @param cast the agents of the town, in the order of their places (`id`, `intent.mode`)
   * @param current whoever is watched now (an agent or a helper), if still in town
   * @param now ms
   */
  pick(cast: Watched[], current: {id: string}|null, now: number) {
    if (!this.auto) {
      if (!current) this.selectedId = null;
      return;
    }
    if (!cast.length) {
      this.selectedId = null;
      return;
    }
    const top = Math.max(...cast.map(actor => RANK[actor.intent.mode]));
    const best = cast.filter(actor => RANK[actor.intent.mode] === top);
    // (which of the best is watched now; none of them, when it is a helper, or nobody)
    const turn = best.findIndex(actor => actor === current);
    if (turn >= 0 && now - this.pickedAt < TURN_MS) return;
    const next = best[(turn + 1) % best.length];
    if (next !== current || !current) {
      this.selectedId = next.id;
      this.pickedAt = now;
    }
  }

  /**
   * The person picks somebody: the camera follows them, and chooses nobody else by itself.
   * @param id of an agent or of a helper
   */
  select(id: string) {
    this.selectedId = id;
    this.auto = false;
    this.follow = true;
  }

  /** The automatic camera is switched on or off; switched on, it chooses anew at once. */
  toggleAuto() {
    this.auto = !this.auto;
    this.follow = true;
    this.pickedAt = -Infinity;
  }

  /**
   * The camera is handed back: it chooses and follows by itself again.
   * @param anew it chooses anew at once, instead of staying its turn with whom it has
   */
  release(anew: boolean = false) {
    this.auto = true;
    this.follow = true;
    if (anew) this.pickedAt = -Infinity;
  }

  /** The position nearest to `x` that keeps the town in a view `viewW` wide. */
  within(x: number, viewW: number) {
    const lo = -EDGE;
    const hi = WORLD.w + EDGE - viewW;
    if (hi <= lo) return (WORLD.w - viewW) / 2; // the whole town fits: it is kept in the middle
    return Math.min(hi, Math.max(lo, x));
  }

  /**
   * Moves towards whoever it follows, a part of the way at a time.
   * @param dt seconds
   * @param actor the selected actor (`x`), if any
   * @param viewW how wide the view is
   */
  move(dt: number, actor: {x: number}|null, viewW: number) {
    if (this.follow && actor) {
      const want = this.within(actor.x - viewW / 2, viewW);
      this.x += (want - this.x) * Math.min(1, dt * CATCH_UP);
    }
    this.x = this.within(this.x, viewW);
  }

  /** The person moves the town about: the camera stays where it is put, and follows nobody. */
  panTo(x: number, viewW: number) {
    this.x = this.within(x, viewW);
    this.follow = false;
    this.auto = false;
  }
}
