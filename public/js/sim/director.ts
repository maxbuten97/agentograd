/**
 * The director casts fact sheets as actors and tells every actor where to be:
 * a running turn sends it to the office, a finished one to the lounge, then to town, home and to bed.
 */

import { Actor } from './actor.ts';
import { derivePresence, deriveHelperPresence, helpersBySession, workZone, limitsAt, limitKey } from './presence.ts';
import { townClock } from './weather.ts';
import { memoOf, eventsSince } from './events.ts';
import { RoofSign } from './roofsign.ts';
import { Storm } from './storm.ts';
import { Easel } from './easel.ts';
import { Effects, SPARKS } from '../world/effects.ts';
import { SETTLE_MS } from '../config.ts';
import { hashString } from '../gfx/pixels.ts';
import { NAMES, makeLook } from '../gfx/characters.ts';
import { weatherNews, weatherLine, untilText, limitSign, LIMIT_NEWS } from '../ui/text.ts';
import { BOT_GARAGE, DOORS, MAX_AGENTS, MAX_BOTS, ROOMS, ownSpot, roomAt, spotsIn, isOpenAir } from '../world/map.ts';
import type { Sheet } from '../../../types/facts.ts';
import type { Tiers } from '../config.ts';
import type { Spot } from '../world/map.ts';
import type { Intent } from './presence.ts';
import type { SheetEvent } from './events.ts';
import type { EaselCanvas } from './easel.ts';
import type { Air } from './weather.ts';

/**
 * The limit of the account that holds the town up: the one to wait for first (sim/presence.ts limitsAt),
 * with `until`, the moment it is lifted at as the town's clock will show it (ui/text.ts untilText; null
 * when that moment is not known).
 */
export type TownLimit = ReturnType<typeof limitsAt>[number] & {until: string|null};

/** What the scenery shows of what goes on in town (world/liveprops.ts); put together anew on every update. */
export interface Scene {
  /** what the monitor of every desk shows: 'off', or what `screenOf` says */
  desks: string[];
  /** what the terminal of every helper shows: 'off', 'think' or 'work' */
  terminals: string[];
  /** which of the arcade machines somebody plays */
  arcade: boolean[];
  tv: 'off'|'game'|'show';
  /** somebody cooks */
  stove: boolean;
  /** somebody works the coffee machine */
  coffee: boolean;
  /** somebody sits on the bench in the park */
  bench: boolean;
  /** somebody is up at home */
  homeAwake: boolean;
  /** how many stand at the consoles on the roof */
  comms: number;
  /** how many are in the server room */
  servers: number;
  /** how many write on the board */
  writers: number;
  /** what stands on the easel */
  easel: EaselCanvas;
  /** the news the roof sign shows before anything else, or null */
  headline: string|null;
  /** the weather as the roof sign words it; null when the real weather is not known */
  weatherSign: string|null;
  /** the limit that holds the town up, as the lines the roof sign shows in turn; null when none does */
  limitSign: string[]|null;
}

const GARAGE: Spot = { id: 'garage', zone: 'garage', level: BOT_GARAGE.level, x: BOT_GARAGE.x, pose: 'bot', face: -1 };

/** How long a helper stands at the desk handing over its report. */
const HAND_OVER_MS = 1800;
/** News of a limit of the account concerns the whole town: it stays on the roof sign longer than other news. */
const LIMIT_NEWS_SECONDS = 6;

/**
 * What the clock of this device shows at a moment: the town's clock, where nobody says how its city's clock stands.
 * @param moment epoch milliseconds
 */
const deviceClock = (moment: number) => townClock(null, moment, new Date(moment));

/** What the monitor of a desk shows for the agent sitting at it. */
function screenOf(intent: Intent) {
  if (intent.mode === 'attention') return 'alert';
  if (intent.mode === 'supervise') return 'bots';
  if (intent.mode !== 'work') return 'idle';
  if (intent.thinking) return 'think';
  if (intent.running === 'terminal') return 'term';
  if (intent.running === 'code') return 'code';
  if (intent.running === 'delegate') return 'bots';
  return 'doc';
}

export class Director {
  declare tiers: { breakMs: number; leisureMs: number; sleepMs: number; staleTurnMs: number; blockedHintMs: number; wanderMs: number[]; doneFlashMs: number; paintMs: number; admireMs: number; };
  declare clockAt: (moment: number) => { weekday: number; hour: number; minute: number; };
  declare limits: ReturnType<typeof limitsAt>;
  declare limit: TownLimit|null;
  declare actors: Map<string, Actor<'agent'>>;
  declare bots: Map<string, Actor<'bot'>>;
  declare overflow: number;
  declare settled: boolean;
  declare doors: { home: number; office: number; lift: Record<string, number>; };
  declare light: { [k: string]: number; };
  declare boardStrokes: number;
  declare easel: Easel;
  declare sign: RoofSign;
  declare storm: Storm;
  declare scene: Scene;
  declare effects: Effects;
  declare cues: Array<{name: string, x: number|null}>;
  declare air: Air|null;
  declare windRun: number;

  /**
   * @param tiers timing of an agent's day (config.ts)
   * @param town.clockAt what the
   *        town's clock shows at a moment (sim/weather.ts townClock); the clock of this device by default
   */
  constructor(tiers: Tiers, { clockAt = deviceClock }: { clockAt?: (moment: number) => {weekday: number, hour: number, minute: number} } = {}) {
    this.tiers = tiers;
    this.clockAt = clockAt;
    /** the limits of the account that hold the town up, the one to wait for first (sim/presence.ts limitsAt) */
    this.limits = [];
    /** the first of them, with `until`: the moment it is lifted at, as the town's clock will show it (null: not known) */
    this.limit = null;
    /** fact id -> Actor, for agents */
    this.actors = new Map();
    /** fact id -> Actor, for helper robots */
    this.bots = new Map();
    /** main agents that are active but do not fit into the town */
    this.overflow = 0;
    /** false until the first cast: the opening scene is set up in place, later arrivals walk in */
    this.settled = false;
    this.doors = { home: 0, office: 0, lift: { G: 0, O1: 0, O2: 0, OR: 0 } };
    this.light = Object.fromEntries(ROOMS.map(room => [room.id, 0]));
    this.boardStrokes = 0;
    /** the easel at home, and the picture on it */
    this.easel = new Easel();
    /** the sign on the roof of the office, and the news on it */
    this.sign = new RoofSign();
    /** the thunderstorm, while there is one: its lightning and its thunder */
    this.storm = new Storm();
    this.scene = this.emptyScene();
    /** sparks and rising words: the signs of what agents have just done */
    this.effects = new Effects();
    /** what there is to hear since the last `takeCues`: { name, x } with x in world coordinates (sfx/cues.ts) */
    this.cues = [];
    /** the weather and the season (sim/weather.ts); null until the first `setAir` */
    this.air = null;
    /** how far the wind has carried what drifts in it, in seconds of the hardest wind (it grows with the wind, never jumps) */
    this.windRun = 0;
  }

  /**
   * Something that makes a sound happened at world x; null for what is heard all over the town.
   * @param name a cue of sfx/cues.ts
   */
  cue(name: string, x: number|null) {
    this.cues.push({ name, x });
  }

  /**
   * Tells the director the weather. When it turns, the roof sign says so, and whoever sits in the
   * open is sent under a roof the next time the cast is directed.
   */
  setAir(air: Air) {
    const before = this.air;
    this.air = air;
    if (!before) return; // the weather the town opens with is not news
    // neither is finding out what the weather is, or losing sight of it: a guess by the calendar is no weather
    const news = before.from === 'calendar' || air.from === 'calendar' ? null : weatherNews(before, air);
    if (news) this.sign.announce(news);
    if (air.thunder && !before.thunder) this.storm.begin();
  }

  /** @returns the sounds since the last call (`x`: null for what is heard all over the town) */
  takeCues(): Array<{name: string, x: number|null}> {
    return this.cues.splice(0);
  }

  /**
   * Takes note of the limits of the account that hold the town up. When one begins to, the roof sign
   * says so; when the time of one is up, it says that, and the town hears it. (A limit that is gone
   * before its time — its session went on working — is no news; neither is what the town opens with.)
   * @param now ms epoch
   */
  hold(limits: ReturnType<typeof limitsAt>, now: number) {
    const before = this.limits;
    const first = limits[0] || null;
    this.limits = limits;
    this.limit = first && { ...first, until: first.resetsAt === null ? null : untilText(this.clockAt(first.resetsAt), this.clockAt(now), first.leftMs) };
    if (!this.settled) return;
    const among = (list: ReturnType<typeof limitsAt>) => new Set(list.map(limitKey));
    const [held, holding] = [among(before), among(limits)];
    if (limits.some(limit => !held.has(limitKey(limit)))) {
      this.sign.announce(LIMIT_NEWS.reached, LIMIT_NEWS_SECONDS);
    } else if (before.some(limit => !holding.has(limitKey(limit)) && limit.resetsAt !== null && now >= limit.resetsAt)) {
      this.sign.announce(LIMIT_NEWS.lifted, LIMIT_NEWS_SECONDS);
      this.cue('ok', null);
    }
  }

  /** @returns the scene with nobody in it */
  emptyScene(): Scene {
    return {
      desks: Array(MAX_AGENTS).fill('off'),
      terminals: Array(MAX_BOTS).fill('off'),
      arcade: [false, false, false],
      tv: 'off',
      stove: false,
      coffee: false,
      bench: false,
      homeAwake: false,
      comms: 0,
      servers: 0,
      writers: 0,
      easel: this.easel.canvas,
      /** the news the roof sign shows before anything else, or null */
      headline: this.sign.news,
      /** the weather as the roof sign shows it between showings of the name; null when the real weather is not known */
      weatherSign: this.air && this.air.from === 'report' ? weatherLine(this.air) : null,
      /** the limit that holds the town up, as the lines the roof sign shows in turn; null when none does */
      limitSign: this.limit ? limitSign(this.limit.until) : null,
    };
  }

  /**
   * Casts the current facts: who gets a body, who leaves.
   * @param facts the sheets of the sessions and of their helpers
   * @param now ms epoch, on the clock the sheets are stamped with
   */
  cast(facts: Sheet[], now: number) {
    /** the sheets of the helpers of every session, by the id of the session */
    const helpersOf = helpersBySession(facts);
    // a session whose helpers are busy counts as active even if its own transcript is quiet
    const activeAt = (fact: Sheet) => Math.max(fact.lastEventAt, ...(helpersOf.get(fact.id) || []).map(helper => helper.lastEventAt));
    const mains = facts.filter(fact => fact.role === 'main').sort((a, b) => activeAt(b) - activeAt(a));
    const chosen = mains.slice(0, MAX_AGENTS);
    this.overflow = mains.length - chosen.length;

    const keep = new Set(chosen.map(fact => fact.id));
    for (const id of [...this.actors.keys()]) if (!keep.has(id)) this.actors.delete(id);
    for (const fact of chosen) {
      const helpers = helpersOf.get(fact.id) || [];
      let actor = this.actors.get(fact.id);
      const fresh = !actor;
      if (!actor) {
        // A session gets its body at home, in bed, with what its sheet comes to now: from there it
        // is sent where its work takes it (see `direct`).
        const slot = this.freeSlot(this.actors);
        actor = new Actor('agent', slot, fact, derivePresence(fact, helpers, now, this.tiers), ownSpot('bed', slot));
        actor.name = this.freeName(makeLook(fact.id).name);
        actor.helpers = helpers;
        this.actors.set(fact.id, actor);
      } else {
        actor.fact = fact;
        actor.helpers = helpers;
        this.attend(actor, now);
      }
      // what happened since the last look is shown before the actor is sent on: a cheer holds it in place
      if (actor.memo) this.react(actor, eventsSince(actor.memo, fact));
      actor.memo = memoOf(fact, actor.memo);
      this.direct(actor, now, fresh);
    }

    // (the helpers of the sessions that have a body, each with the agent it works for)
    const helpers = facts
      .flatMap(fact => {
        const parent = fact.role === 'sub' && fact.parentId !== null ? this.actors.get(fact.parentId) : undefined;
        return parent ? [{ fact, parent }] : [];
      })
      .sort((a, b) => b.fact.lastEventAt - a.fact.lastEventAt)
      .slice(0, MAX_BOTS);
    const keepBots = new Set(helpers.map(({ fact }) => fact.id));
    for (const id of [...this.bots.keys()]) if (!keepBots.has(id)) this.bots.delete(id);
    for (const { fact, parent } of helpers) {
      let bot = this.bots.get(fact.id);
      const fresh = !bot;
      if (!bot) {
        // (a helper rolls out of the garage)
        bot = new Actor('bot', this.freeSlot(this.bots), fact, deriveHelperPresence(fact, now), GARAGE);
        bot.name = `БОТ-${bot.slot + 1}`;
        this.bots.set(fact.id, bot);
      }
      bot.fact = fact;
      bot.parent = parent;
      if (bot.memo && eventsSince(bot.memo, fact).some(event => event.type === 'reported')) {
        this.effects.burst(bot.x, bot.y - 12, SPARKS.report, { count: 8, speed: 18, lift: 34 });
      }
      // a helper first seen with its work already done has nothing left to bring
      if (!bot.memo && fact.finished) bot.delivery = 'made';
      bot.memo = memoOf(fact, bot.memo);
      this.directBot(bot, now, fresh);
    }
    // (after everybody has had their say: the news of a limit is the town's, and stays on the sign)
    this.hold(limitsAt(facts, now), now);
    this.settled = true;
  }

  /** What the town shows for the things an agent has just done. */
  react(actor: Actor<'agent'>, events: SheetEvent[]) {
    if (!events.length || actor.hidden) return;
    const { x } = actor;
    const head = actor.y - 30;
    // where the work comes out: the monitor of the desk, or the hands
    const atDesk = actor.arrived && actor.spot.zone === 'desk';
    const out = atDesk ? { x: x + 20, y: actor.y - 17 } : { x: x + 6 * actor.facing, y: actor.y - 14 };

    // Whatever the agent says, it says as itself; the word that ends its turn is its last for now
    // (world/effects.ts): what it had not got to say before is dropped.
    /** @param text @param tone */
    const say = (text: string, tone: 'good'|'bad'|'cheer'|'calm') => this.effects.word(x, head, text, tone, { from: actor.id });
    /** @param text @param tone */
    const conclude = (text: string, tone: 'good'|'bad'|'cheer'|'calm') => this.effects.word(x, head, text, tone, { from: actor.id, final: true });

    for (const event of events) {
      if (event.type === 'started') {
        const { kind } = event.call;
        if (kind === 'code') {
          this.effects.burst(out.x, out.y, SPARKS.keys, { count: 5, speed: 14, lift: 30, life: 0.6, gravity: 40 });
          this.cue('keys', x);
        } else if (kind === 'web') {
          this.effects.burst(x, head, SPARKS.signal, { count: 6, speed: 20, lift: 36, life: 0.8, gravity: 0 });
        }
      } else if (event.type === 'finished') {
        const { call } = event;
        const name = call.detailType === 'file' ? ` ${call.detail}` : '';
        if (call.failed) {
          this.effects.burst(x, head + 8, SPARKS.fail, { count: 10 });
          say(`ОЙ!${name}`, 'bad');
          actor.reactWith('flinch', 0.6);
          this.sign.announce(`${actor.name}: ОЙ!`);
          this.cue('error', x);
        } else if (call.kind === 'code') {
          this.effects.sheet(out.x, out.y, actor.facing);
          say(`✓${name}`, 'good');
          this.sign.announce(`${actor.name} ✓${name}`);
          this.cue('save', x);
        } else if (call.kind === 'terminal') {
          say('✓', 'good');
          this.cue('ok', x);
        }
      } else if (event.type === 'turnDone') {
        // with helpers still at work the job is not finished yet
        if (actor.intent.mode !== 'break') continue;
        this.effects.burst(x, head, SPARKS.party, { count: 18, speed: 40, lift: 50, life: 1.1, gravity: 110 });
        conclude('ГОТОВО!', 'cheer');
        actor.reactWith('cheer', 1.6);
        this.sign.announce(`${actor.name}: ГОТОВО!`);
        this.cue('fanfare', x);
      } else if (event.type === 'turnBroken') {
        this.effects.burst(x, head + 4, SPARKS.smoke, { count: 10, speed: 10, lift: 24, life: 1.2, gravity: -10 });
        conclude(event.limit ? 'ЛИМИТ' : 'СБОЙ', 'bad');
        this.cue('crash', x);
      } else if (event.type === 'turnStopped') {
        conclude('СТОП', 'calm');
      }
    }
  }

  /** @param cast the agents, or the helpers @returns the first slot none of them has */
  freeSlot(cast: Map<string, Actor>): number {
    const used = new Set([...cast.values()].map(actor => actor.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }

  /** The preferred name, or the first one nobody in town has yet. @param preferred */
  freeName(preferred: string) {
    const used = new Set([...this.actors.values()].map(actor => actor.name));
    if (!used.has(preferred)) return preferred;
    return NAMES.find(name => !used.has(name)) || preferred;
  }

  /**
   * Reads the sheet of an agent that is in town already for the present moment: what it is doing now.
   * (One that has only now got its body was given its first reading with it: `cast`.)
   */
  attend(actor: Actor<'agent'>, now: number) {
    const intent = derivePresence(actor.fact, actor.helpers, now, this.tiers);
    // the moment an agent starts waiting for the person is worth a call (not at first sight: it may have waited for hours)
    if (actor.intent.mode !== 'attention' && intent.mode === 'attention') this.cue('ask', actor.x);
    actor.intent = intent;
  }

  /**
   * Sends the agent where what it is doing now (see `attend`) takes it.
   * @param fresh it has only now got its body
   */
  direct(actor: Actor<'agent'>, now: number, fresh: boolean) {
    const spot = this.spotFor(actor, now);
    const urgent = actor.intent.mode === 'work' || actor.intent.mode === 'attention';
    if (fresh && !this.settled) {
      actor.placeAt(spot);
    } else if (!(actor.reacting('cheer') && actor.intent.mode === 'break')) {
      // (A session that appears while we watch got its body at home, in bed: it gets up and comes over.
      // And whoever is cheering a finished turn stays where it is until the cheer is over.)
      actor.goTo(spot, urgent);
    }
  }

  /** @param actor @param now @returns where what the agent is doing now takes it */
  spotFor(actor: Actor<'agent'>, now: number): Spot {
    const intent = actor.intent;
    switch (intent.mode) {
      case 'work': {
        const zone = workZone(actor.spot.zone, intent.station, intent.streakMs, SETTLE_MS);
        const desk = ownSpot('desk', actor.slot);
        // (a room with no place left is not gone into: the work is done from the desk)
        return zone === 'desk' ? desk : this.spotIn(zone, actor, now, false) || desk;
      }
      case 'attention':
      case 'supervise':
        return ownSpot('desk', actor.slot);
      // (the places below are as many as the town has agents: there is always one)
      case 'break':
        return this.spotIn('lounge', actor, now, true) || ownSpot('desk', actor.slot);
      case 'leisure':
        return this.spotIn('town', actor, now, true) || ownSpot('bed', actor.slot);
      case 'home':
        return this.spotIn('home', actor, now, true) || ownSpot('bed', actor.slot);
      default:
        return ownSpot('bed', actor.slot);
    }
  }

  /**
   * A spot for the actor in a shared zone. It keeps the one it has; idle actors (`wander`) move
   * to another one from time to time, and at once when rain or snow catches them in the open:
   * whoever is free to choose sits under a roof while something falls from the sky.
   * Nobody is ever sent to a place somebody has: whoever finds nothing better stays where it is.
   * @returns null when the actor has no place in the zone and none is free
   */
  spotIn(zone: string, actor: Actor<'agent'>, now: number, wander: boolean): Spot|null {
    const held = actor.spot.zone === zone ? actor.spot : null;
    const wet = Boolean(this.air && this.air.fall);
    const dry = (spot: Spot) => !(wet && isOpenAir(spot));
    const driven = wander && held !== null && !dry(held);
    if (held && !driven && !(wander && now >= actor.wanderAt)) return held;

    const taken = new Set();
    for (const other of this.actors.values()) if (other !== actor) taken.add(other.spot.id);
    const free = spotsIn(zone).filter(spot => !taken.has(spot.id) && spot !== held);
    const sheltered = wander ? free.filter(dry) : free;
    // nobody leaves a place for a wetter one, or for none: with nothing better free, they stay where they are
    if (held && !sheltered.length) return held;
    // (whoever has just come takes a free place in the open rather than none)
    const options = sheltered.length ? sheltered : free;
    if (!options.length) return null;
    const seed = hashString(`${actor.id}:${zone}:${actor.wanders}`);
    const [shortest, longest] = this.tiers.wanderMs;
    actor.wanders++;
    actor.wanderAt = now + shortest + ((seed >>> 8) % 1000) / 1000 * (longest - shortest);
    return options[seed % options.length];
  }

  /**
   * Sends a helper where its work takes it: to a terminal, to the desk of its agent with its report, to the garage.
   * @param fresh it has only now got its body
   */
  directBot(bot: Actor<'bot'>, now: number, fresh: boolean) {
    bot.intent = deriveHelperPresence(bot.fact, now);
    let spot = GARAGE;
    if (bot.intent.mode !== 'done') {
      spot = bot.spot.zone === 'botbay' ? bot.spot : this.botSpot(bot);
    } else if (bot.parent && bot.delivery !== 'made') {
      // its work done, the helper brings the report to the desk of its agent, waits a moment and leaves
      spot = ownSpot('report', bot.parent.slot);
      if (bot.arrived && bot.spot === spot) {
        if (bot.delivery !== 'handing') {
          bot.delivery = 'handing';
          bot.handedAt = now;
          this.effects.burst(bot.x + 6, bot.y - 12, SPARKS.report, { count: 8, speed: 18, lift: 34 });
          this.effects.word(bot.x + 6, bot.y - 20, 'ОТЧЁТ', 'cheer', { from: bot.id });
          this.sign.announce(`${bot.parent.name}: ОТЧЁТ БОТА`);
          this.cue('report', bot.x);
        } else if (now - bot.handedAt > HAND_OVER_MS) {
          bot.delivery = 'made';
          spot = GARAGE;
        }
      }
    }
    // (a helper that appears while we watch got its body in the garage: it rolls out from there)
    if (fresh && !this.settled) bot.placeAt(spot);
    else bot.goTo(spot, false);
  }

  /** @param bot @returns a terminal of the robot bay nobody else is at, if there is one */
  botSpot(bot: Actor<'bot'>): Spot {
    const taken = new Set([...this.bots.values()].filter(other => other !== bot).map(other => other.spot.id));
    const all = spotsIn('botbay');
    return all.find(spot => !taken.has(spot.id)) || all[bot.slot % all.length];
  }

  /**
   * Moves everybody and refreshes what the scenery shows (screens, lights, doors).
   * @param dt seconds since the last call
   */
  update(dt: number) {
    this.sign.update(dt);
    if (this.air) this.windRun += this.air.wind * dt;
    if (this.storm.update(dt, Boolean(this.air && this.air.thunder))) this.cue('thunder', null);
    /** @param value @param rate */
    const cool = (value: number, rate: number) => Math.max(0, value - dt * rate);
    this.doors.home = cool(this.doors.home, 2.5);
    this.doors.office = cool(this.doors.office, 2.5);
    for (const level of Object.keys(this.doors.lift)) this.doors.lift[level] = cool(this.doors.lift[level], 2.2);

    const scene = this.emptyScene();
    const occupied = new Set();
    /** whoever stands at the easel, if somebody does */
    let painter: Actor<'agent'>|null = null;

    for (const actor of this.actors.values()) {
      actor.update(dt, this.doors);
      if (actor.level === 'G' && !actor.hidden) {
        if (Math.abs(actor.x - DOORS.home) < 10) this.doors.home = 1;
        if (Math.abs(actor.x - DOORS.office) < 10) this.doors.office = 1;
      }
      const asleep = actor.arrived && actor.spot.pose === 'sleep';
      const room = actor.hidden ? null : roomAt(actor.level, actor.x);
      if (room && !asleep) occupied.add(room.id);
      if (!actor.arrived) continue;

      const spot = actor.spot;
      // (a desk is somebody's own: the monitor that is lit is that of its owner)
      if (spot.zone === 'desk' && spot.owner !== undefined) scene.desks[spot.owner] = screenOf(actor.intent);
      else if (spot.zone === 'comms') scene.comms++;
      else if (spot.zone === 'server') scene.servers++;
      else if (spot.zone === 'board') scene.writers++;
      else if (spot.act === 'console') scene.tv = 'game';
      else if (spot.act === 'tv' && scene.tv === 'off') scene.tv = 'show';
      else if (spot.act === 'cook') scene.stove = true;
      else if (spot.act === 'coffee' && spot.pose === 'operate') scene.coffee = true;
      else if (spot.act === 'bench') scene.bench = true;
      else if (spot.act === 'arcade') scene.arcade[spotsIn('town').filter(s => s.act === 'arcade').indexOf(spot)] = true;
      if (spot.zone === 'home') scene.homeAwake = true;
      if (spot.act === 'paint') painter = actor;
    }

    for (const bot of this.bots.values()) {
      bot.update(dt, this.doors);
      const room = roomAt(bot.level, bot.x);
      if (room && bot.intent.mode !== 'done') occupied.add(room.id);
      if (bot.arrived && bot.spot.zone === 'botbay') {
        scene.terminals[spotsIn('botbay').indexOf(bot.spot)] = bot.intent.mode === 'work' && bot.intent.thinking ? 'think' : 'work';
      }
    }

    for (const room of ROOMS) {
      const target = occupied.has(room.id) ? 1 : 0;
      this.light[room.id] += (target - this.light[room.id]) * Math.min(1, dt * 5);
    }
    if (scene.writers) this.boardStrokes += dt * 1.6;
    if (painter) this.easel.paint(painter.id, dt, this.tiers);
    for (const actor of this.actors.values()) actor.easelTitle = actor === painter ? this.easel.canvas.title : null;
    scene.easel = this.easel.canvas;
    this.scene = scene;
    this.effects.update(dt);
  }
}
