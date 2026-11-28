/**
 * An actor is a body in the town: an agent (person) or a helper robot.
 * It knows where it is, how to get to a spot, and which pose it strikes there.
 * What it should be doing is decided by the director (sim/director.ts).
 */

import { LEVELS, LIFT, planRoute, routeLength } from '../world/map.ts';
import { SPEED } from '../config.ts';
import { hashString } from '../gfx/pixels.ts';
import type { Sheet } from '../../../types/facts.ts';
import type { Spot, Leg } from '../world/map.ts';
import type { Intent } from './presence.ts';
import type { Memo } from './events.ts';

const WALK_FRAMES = ['walk1', 'walk2', 'walk3', 'walk4'];
/** seconds an actor takes to step into or out of the lift */
const STEP_IN = 0.35;

export class Actor {
  declare id: string;
  declare kind: 'agent' | 'bot';
  declare slot: number;
  declare name: string;
  declare fact: Sheet|null;
  declare helpers: Sheet[];
  declare intent: Intent|null;
  declare level: string;
  declare x: number;
  declare y: number;
  declare facing: number;
  declare route: Leg[];
  declare spot: Spot|null;
  declare arrived: boolean;
  declare hurry: boolean;
  declare hidden: boolean;
  declare clock: number;
  declare offset: number;
  declare wanders: number;
  declare wanderAt: number;
  declare reaction: {kind: 'cheer'|'flinch', until: number}|null;
  declare memo: Memo|null;
  declare delivery: 'handing'|'made'|null;
  declare handedAt: number;

  /**
   * @param id fact id
   * @param slot personal index: desk and bed for agents, colour seed for robots
   */
  constructor(id: string, kind: 'agent'|'bot', slot: number) {
    this.id = id;
    this.kind = kind;
    this.slot = slot;
    /** shown above the head and in the panel; given by the director */
    this.name = '';
    /** the sheet it is cast of; given by the director, like the two below */
    this.fact = null;
    /** an agent's: the sheets of its helpers */
    this.helpers = [];
    /** what it is doing now, as its sheet is read (sim/presence.ts) */
    this.intent = null;

    this.level = 'G';
    this.x = 0;
    this.y = 0;
    this.facing = 1;
    /** the way to its spot that is still ahead of it */
    this.route = [];
    /** where it is, or is going */
    this.spot = null;
    this.arrived = false;
    this.hurry = false;
    /** inside the lift cabin */
    this.hidden = false;

    this.clock = 0;
    /** 0..1, de-synchronises the animation cycles of different actors */
    this.offset = (hashString(id) % 1000) / 1000;
    this.wanders = 0;
    this.wanderAt = 0;
    /** a short reaction that takes over the pose: { kind, until } on the actor's own clock */
    this.reaction = null;
    /** what the director remembers of the fact sheet it saw last (sim/events.ts) */
    this.memo = null;
    /** a helper's report of finished work: null until it stands at the desk 'handing' it over, then 'made' */
    this.delivery = null;
    this.handedAt = 0;
  }

  /** Starts a short reaction: 'cheer' (a finished turn) or 'flinch' (a call that failed). */
  reactWith(kind: 'cheer'|'flinch', seconds: number) {
    this.reaction = { kind, until: this.clock + seconds };
  }

  reacting(kind: 'cheer'|'flinch') {
    return this.reaction !== null && this.reaction.kind === kind && this.clock < this.reaction.until;
  }

  /** Puts the actor on a spot at once (used when the scene is first set up). */
  placeAt(spot: Spot) {
    this.spot = spot;
    this.level = spot.level;
    this.x = spot.x;
    this.y = LEVELS[spot.level].y;
    this.facing = spot.face;
    this.route = [];
    this.arrived = true;
    this.hidden = false;
  }

  /** Sends the actor to a spot. Work that is waiting makes it run when the way is long. */
  goTo(spot: Spot, urgent: boolean) {
    if (spot === this.spot) return;
    this.spot = spot;
    this.arrived = false;
    // a lift ride or a flight of stairs that has begun is finished before the new route starts
    const current = this.route[0];
    const committed = current && current.t !== 'walk' && current.started ? current : null;
    const from = committed ? { level: committed.to, x: committed.toX } : { level: this.level, x: this.x };
    const legs = planRoute(from.level, from.x, spot.level, spot.x);
    this.hurry = urgent && routeLength(legs, from.x) > SPEED.hurryBeyond;
    this.route = committed ? [committed, ...legs] : legs;
  }

  get moving() {
    const leg = this.route[0];
    return Boolean(leg) && (leg.t === 'walk' || leg.t === 'stairs');
  }

  /**
   * @param dt seconds
   * @param doors door "heat": an actor using a door sets it to 1
   */
  update(dt: number, doors: {lift: Record<string, number>}) {
    this.clock += dt;
    const leg = this.route[0];
    if (!leg) {
      if (this.spot && !this.arrived) {
        this.arrived = true;
        this.facing = this.spot.face;
      }
      return;
    }
    const speed = this.kind === 'bot' ? SPEED.bot : this.hurry ? SPEED.run : SPEED.walk;

    if (leg.t === 'walk') {
      const dx = leg.x - this.x;
      const step = speed * dt;
      if (Math.abs(dx) <= step) {
        this.x = leg.x;
        this.route.shift();
      } else {
        this.facing = dx > 0 ? 1 : -1;
        this.x += this.facing * step;
      }
      this.y = LEVELS[this.level].y;
      return;
    }

    if (leg.t === 'stairs') {
      leg.started = true;
      const y0 = LEVELS[leg.from].y;
      const y1 = LEVELS[leg.to].y;
      leg.progress = (leg.progress || 0) + (speed * 0.85 * dt) / Math.hypot(leg.toX - leg.fromX, y1 - y0);
      const p = Math.min(1, leg.progress);
      this.x = leg.fromX + (leg.toX - leg.fromX) * p;
      this.y = y0 + (y1 - y0) * p;
      this.facing = leg.toX > leg.fromX ? 1 : -1;
      if (p >= 1) {
        this.level = leg.to;
        this.route.shift();
      }
      return;
    }

    // lift: doors open and the actor steps in, the cabin travels, doors open on the other floor
    leg.started = true;
    leg.time = (leg.time || 0) + dt;
    const floors = Math.abs(LIFT.levels.indexOf(leg.to) - LIFT.levels.indexOf(leg.from));
    const ride = 0.3 + floors * 0.3;
    if (leg.time < STEP_IN) {
      doors.lift[leg.from] = 1;
      this.hidden = leg.time > STEP_IN * 0.7;
    } else if (leg.time < STEP_IN + ride) {
      this.hidden = true;
    } else if (leg.time < STEP_IN * 2 + ride) {
      this.level = leg.to;
      this.x = leg.toX;
      this.y = LEVELS[leg.to].y;
      doors.lift[leg.to] = 1;
      this.hidden = leg.time < STEP_IN * 1.3 + ride;
    } else {
      this.hidden = false;
      this.route.shift();
    }
  }
}

/** Alternates between frames: `rate` changes per second. */
const flip = <T>(actor: Actor, rate: number, a: T, b: T): T => (Math.floor((actor.clock + actor.offset * 7) * rate) % 2 ? b : a);

/** Every `period` seconds, for `length` seconds. */
const nowAndThen = (actor: Actor, period: number, length: number) => (actor.clock + actor.offset * period) % period < length;

/**
 * What an agent strikes: the frame of its character (gfx/characters.ts), what it holds (gfx/props.ts
 * HELD), or that it lies asleep. `dx, dy` shift the body by a pixel or two: a hop of joy, a start at a failure.
 */
type Pose = {frame?: string, held?: string, asleep?: boolean, dx?: number, dy?: number};

/** @param actor @returns */
function deskPose(actor: Actor): Pose {
  const intent = actor.intent;
  if (intent.mode === 'attention') return { frame: flip(actor, 4, 'up1', 'up2') };
  if (intent.mode === 'work' && !intent.thinking) {
    const rate = intent.running === 'code' ? 8 : intent.running === 'terminal' ? 5 : 2.5;
    return { frame: flip(actor, rate, 'type1', 'type2') };
  }
  return { frame: flip(actor, 0.6, 'sit', 'sit2') };
}

/** The pose that belongs to the spot the agent has settled on. */
function spotPose(actor: Actor): Pose {
  switch (actor.spot.pose) {
    case 'desk': return deskPose(actor);
    case 'sleep': return { asleep: true };
    case 'read': return { frame: nowAndThen(actor, 4.2, 0.35) ? 'reach2' : 'reach1', held: 'book' };
    case 'operate': return { frame: flip(actor, 3, 'reach1', 'reach2') };
    case 'tablet': return { frame: nowAndThen(actor, 2.6, 0.4) ? 'reach2' : 'reach1', held: 'tablet' };
    case 'write': return { frame: flip(actor, 2.5, 'up1', 'up2'), held: 'marker' };
    case 'paint': return { frame: flip(actor, 1.4, 'up2', 'up1'), held: 'brush' };
    case 'water': return { frame: flip(actor, 0.8, 'reach2', 'reach1'), held: 'can' };
    case 'drink': return { frame: nowAndThen(actor, 5, 0.9) ? 'sip' : 'reach1', held: 'cup' };
    case 'sitdrink': return { frame: nowAndThen(actor, 6, 1) ? 'sitsip' : 'type1', held: 'cup' };
    case 'game': return { frame: flip(actor, 5, 'type1', 'type2'), held: 'gamepad' };
    case 'sit': return { frame: flip(actor, 0.5, 'sit', 'sit2') };
    default: return { frame: flip(actor, 0.5, 'stand', 'stand2') };
  }
}

/**
 * The pose an agent strikes right now.
 * @returns
 *          `dx, dy` shift the body by a pixel or two: a hop of joy, a start at a failure
 */
export function poseOf(actor: Actor): Pose {
  if (!actor.arrived) {
    if (!actor.moving) return { frame: 'stand' }; // waiting for the lift
    const rate = actor.hurry ? 13 : 8;
    return { frame: WALK_FRAMES[Math.floor(actor.clock * rate) % 4] };
  }
  // a finished turn: up from the chair, arms in the air
  if (actor.reacting('cheer')) return { frame: flip(actor, 7, 'up1', 'up2'), dy: flip(actor, 7, 0, -2) };
  const pose = spotPose(actor);
  if (actor.reacting('flinch') && !pose.asleep) return { ...pose, dx: flip(actor, 18, -1, 1) };
  return pose;
}

/**
 * Frame name of a helper robot.
 * @returns one of the frames of gfx/characters.ts botFor
 */
export function botFrameOf(actor: Actor): string {
  if (!actor.arrived) return flip(actor, 8, 'roll1', 'roll2');
  // its work done, a robot switches off in the garage; at a desk it is still handing over its report
  if (actor.intent.mode === 'done') return actor.spot.zone === 'report' ? flip(actor, 3, 'idle1', 'idle2') : 'off';
  if (actor.intent.thinking) return nowAndThen(actor, 2.4, 0.15) ? 'blink' : flip(actor, 1.5, 'idle1', 'idle2');
  return flip(actor, 6, 'work1', 'work2');
}

export const isBlinking = (actor: Actor) => nowAndThen(actor, 3.7, 0.13);
