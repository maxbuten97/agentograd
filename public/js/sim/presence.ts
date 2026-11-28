/**
 * From facts to presence: where an agent is in its day, given what its transcript says and what time it is.
 * Pure functions; the only place that interprets facts for the stage.
 *
 * Modes:
 *   work       a turn is running                         -> in the office, at the station of the current work
 *   attention  the turn waits for the user               -> at the desk, waving
 *   supervise  the turn is over but helpers still work   -> at the desk, watching them
 *   break      the turn ended a moment ago               -> office lounge
 *   leisure    idle for a while                          -> in town
 *   home       idle for long                             -> at home, awake
 *   sleep      idle for hours                            -> in bed
 *
 * A turn that a limit of the account broke off leaves its session idle like any other end of a turn;
 * what is read of the limit (does it still hold? for how long?) goes with the presence as `limit`.
 * Which limits hold the whole town up is read here as well (`limitsAt`).
 */

import { lookup } from '../lookup.ts';
import type { Sheet, Limit, Activity, Kind } from '../../../types/facts.ts';
import type { Tiers } from '../config.ts';

/**
 * What every reading of this module has, whatever its mode: the icon and the time without a sign of
 * activity. Which of the others are there follows from the mode: every mode has a shape of its own, below.
 */
interface Reading {
  /** the name of the icon that stands for it (gfx/bubble.ts) */
  icon: string;
  /** how long ago the sheet last showed activity */
  idleMs: number;
}

/** work: a turn is running. */
interface Working extends Reading {
  mode: 'work';
  /** no call is running, the model writes */
  thinking: boolean;
  /** the kind of the call that runs (null: none does) */
  running: Kind|null;
}

/** …and of a session, which does its work somewhere in the office: */
interface WorkingSession extends Working {
  /** the office station of what it does (null: none) */
  station: string|null;
  /** for how long its work has been of that station */
  streakMs: number;
}

/** attention: the turn waits for the person. */
interface Waiting extends Reading {
  mode: 'attention';
  /** for an answer to its question, or (so it looks) for leave to make a call */
  reason: 'question'|'approval';
  /** the call that waits */
  waitingFor: Activity;
}

/** supervise: the turn is over but helpers still work. */
interface Supervising extends Reading {
  mode: 'supervise';
  /** how many of them are still at work */
  helpers: number;
}

/** break, leisure, home, sleep: nothing runs, for longer and longer. */
interface Resting extends Reading {
  mode: 'break'|'leisure'|'home'|'sleep';
  /** the limit of the account its last turn ran into (null: none) */
  limit: ReturnType<typeof limitAt>;
}

/** What the sheet of a session comes to at a moment (`derivePresence`): one of the modes above. */
export type Presence = WorkingSession | Waiting | Supervising | Resting;

/** What the sheet of a helper comes to (`deriveHelperPresence`): it works, or its work is done. */
export type HelperPresence = Working | Reading & {mode: 'done'};

/**
 * What a sheet comes to at a moment, in the one shape that every reading of this module fits
 * (`derivePresence` of a session, `deriveHelperPresence` of a helper): the mode, the icon and the time
 * without a sign of activity are always there; which of the others are follows from the mode.
 * (To become `Presence | HelperPresence`, above, once whoever reads an intent says whose it is.)
 */
export interface Intent {
  /** one of the modes above; for a helper 'work' or 'done' */
  mode: string;
  /** the name of the icon that stands for it (gfx/bubble.ts) */
  icon: string;
  /** how long ago the sheet last showed activity */
  idleMs: number;
  /** at work: no call is running, the model writes */
  thinking?: boolean;
  /** at work: the kind of the call that runs */
  running?: Kind|null;
  /** at work, a session: the office station of what it does (null: none) */
  station?: string|null;
  /** at work, a session: for how long its work has been of that station */
  streakMs?: number;
  /** waiting for the person: 'question' or 'approval' */
  reason?: string;
  /** waiting for the person: the call that waits */
  waitingFor?: Activity;
  /** watching its helpers: how many of them are still at work */
  helpers?: number;
  /** resting: the limit of the account its last turn ran into (null: none) */
  limit?: ReturnType<typeof limitAt>;
}

/** Which office station a kind of work belongs to. Kinds without one do not move the agent. */
const STATION = lookup({ code: 'desk', research: 'archive', terminal: 'server', web: 'comms', plan: 'board', delegate: 'dispatch' });

/** Tool calls of these kinds complete at once unless they are held for the user's approval. */
const INSTANT_KINDS = new Set(['code', 'research', 'plan']);

const ICON = lookup({
  code: 'code', research: 'search', terminal: 'term', web: 'web', delegate: 'bot', plan: 'plan',
  ask: 'ask', integration: 'plug', report: 'check', other: 'gear', compact: 'gear',
});

/**
 * The limit of the account a session's last turn ran into (`limit` of its fact sheet, server/limit.ts),
 * as it stands at `now`. A limit holds until the moment it is lifted at; one the transcript gives no
 * such moment for holds for as long as that turn is the session's last.
 * @param now ms epoch
 * @returns
 *          null when the last turn ran into none. `model`: whose allowance it is, for a limit of one model;
 *          `leftMs`: how long until it is lifted, null when that is not known; `lifted`: that moment has
 *          passed, nothing stands in the way any more
 */
export function limitAt(fact: Sheet, now: number): {kind: Limit['kind'], model: string|null, resetsAt: number|null, leftMs: number|null, lifted: boolean}|null {
  const limit = fact.limit;
  if (!limit) return null;
  const leftMs = limit.resetsAt === null ? null : Math.max(0, limit.resetsAt - now);
  return { kind: limit.kind, model: limit.kind === 'model' ? fact.model || null : null, resetsAt: limit.resetsAt, leftMs, lifted: leftMs === 0 };
}

/**
 * The current work mode of a running turn and how long it has lasted.
 * @param now ms epoch
 */
function focusOf(fact: Sheet, now: number): {kind: Kind|null, station: string|null, streakMs: number} {
  const recent = fact.recent;
  const since = fact.turnStartedAt || 0;
  let i = recent.length - 1;
  while (i >= 0 && recent[i].at >= since && !STATION[recent[i].kind]) i--;
  if (i < 0 || recent[i].at < since) return { kind: null, station: null, streakMs: 0 };
  // (the search above stopped at a call of this turn whose kind has a station)
  const station = STATION[recent[i].kind]!;
  let start = recent[i].at;
  for (let j = i - 1; j >= 0 && recent[j].at >= since; j--) {
    const other = STATION[recent[j].kind];
    if (!other) continue;
    if (other !== station) break;
    start = recent[j].at;
  }
  return { kind: recent[i].kind, station, streakMs: now - start };
}

/**
 * @param fact fact sheet of a main agent
 * @param helpers fact sheets of its subagents
 * @param now ms epoch
 * @param tiers timing of the day (see config.ts)
 */
export function derivePresence(fact: Sheet, helpers: Sheet[], now: number, tiers: Tiers): Presence {
  const idleMs = Math.max(0, now - fact.lastEventAt);
  const turnRunning = (fact.phase === 'thinking' || fact.phase === 'tool') && idleMs < tiers.staleTurnMs;

  if (turnRunning) {
    const pending = fact.phase === 'tool' ? fact.pending : [];
    const running = pending.length ? pending[pending.length - 1] : null;
    const question = pending.find(call => call.kind === 'ask');
    if (question) {
      return { mode: 'attention', reason: 'question', waitingFor: question, icon: 'ask', idleMs };
    }
    // Nothing but instant calls is pending, and for a long time: they are most likely held for approval.
    // (A slow command running beside them would explain the wait, so then nothing is inferred.)
    const allInstant = pending.length > 0 && pending.every(call => INSTANT_KINDS.has(call.kind));
    // (`allInstant`: something is pending, so there is a latest of it, `running`)
    if (allInstant && now - running!.at > tiers.blockedHintMs) {
      return { mode: 'attention', reason: 'approval', waitingFor: running!, icon: 'ask', idleMs };
    }
    const focus = focusOf(fact, now);
    return {
      mode: 'work',
      thinking: !running,
      running: running ? running.kind : null,
      station: focus.station,
      streakMs: focus.streakMs,
      icon: fact.apiRetry ? 'warn' : running ? ICON[running.kind] || 'gear' : 'think',
      idleMs,
    };
  }

  const busyHelpers = helpers.filter(helper => !helper.finished).length;
  if (busyHelpers) return { mode: 'supervise', icon: 'bot', helpers: busyHelpers, idleMs };

  // A session a limit holds up lives its day like any other that has nothing to do; what it shows,
  // while it is awake, is that it waits for the limit and not for the person.
  const limit = limitAt(fact, now);
  const held = Boolean(limit && !limit.lifted);
  if (idleMs < tiers.breakMs) {
    const icon = held ? 'wait' : fact.ended === 'error' ? 'warn' : fact.ended === 'interrupted' ? 'stop' : idleMs < tiers.doneFlashMs ? 'check' : 'cup';
    return { mode: 'break', icon, idleMs, limit };
  }
  if (idleMs < tiers.leisureMs) return { mode: 'leisure', icon: held ? 'wait' : 'note', idleMs, limit };
  if (idleMs < tiers.sleepMs) return { mode: 'home', icon: held ? 'wait' : 'home', idleMs, limit };
  return { mode: 'sleep', icon: 'zzz', idleMs, limit };
}

/**
 * The limits of the account that hold the town up at `now`: every one that a session's last turn
 * ran into and that is not lifted yet, each once, the one to wait for first. Limits of the whole
 * account go before those of one model (while the account is held up, no model answers); among
 * equals, the one that is lifted last, and one whose moment is known before one whose is not.
 * @param facts fact sheets of sessions and of their helpers
 * @param now ms epoch
 */
export function limitsAt(facts: Sheet[], now: number): Array<{kind: Limit['kind'], model: string|null, resetsAt: number|null, leftMs: number|null}> {
  /** the limits that hold, each once: by `limitKey` */
  const holding: Map<string, ReturnType<typeof limitsAt>[number]> = new Map();
  for (const fact of facts) {
    const limit = limitAt(fact, now);
    if (!limit || limit.lifted) continue;
    const { kind, model, resetsAt, leftMs } = limit;
    holding.set(limitKey(limit), { kind, model, resetsAt, leftMs });
  }
  return [...holding.values()].sort((a, b) => Number(a.kind === 'model') - Number(b.kind === 'model')
    || Number(a.resetsAt === null) - Number(b.resetsAt === null)
    || (b.resetsAt || 0) - (a.resetsAt || 0)
    // (two models whose limits are lifted at one moment: always in the same order, whoever reports first)
    || (limitKey(a) < limitKey(b) ? -1 : 1));
}

/**
 * Which limit this is: the same allowance, lifted at the same moment, is the same limit, whichever
 * session ran into it and however many times.
 */
export const limitKey = (limit: {kind: string, model: string|null, resetsAt: number|null}) => `${limit.kind}|${limit.model || ''}|${limit.resetsAt === null ? '' : limit.resetsAt}`;

/**
 * The main sessions that are at work now: a turn is running in them, or they wait for the person
 * or for their helpers. One answer for whoever needs to tell a busy session from an idle one.
 * @param facts fact sheets of sessions and of their helpers
 * @param now ms epoch
 * @param tiers timing of the day (see config.ts)
 * @returns ids of those sessions
 */
export function sessionsAtWork(facts: Sheet[], now: number, tiers: Tiers): Set<string> {
  /** the sheets of the helpers of every session, by the id of the session (null: of those whose sheet names none) */
  const helpersOf: Map<string|null, Sheet[]> = new Map();
  for (const fact of facts) {
    if (fact.role !== 'sub') continue;
    if (!helpersOf.has(fact.parentId)) helpersOf.set(fact.parentId, []);
    // (there by now: put on the line above where it was not)
    helpersOf.get(fact.parentId)!.push(fact);
  }
  const atWork: Set<string> = new Set();
  for (const fact of facts) {
    if (fact.role !== 'main') continue;
    const { mode } = derivePresence(fact, helpersOf.get(fact.id) || [], now, tiers);
    if (mode === 'work' || mode === 'attention' || mode === 'supervise') atWork.add(fact.id);
  }
  return atWork;
}

/**
 * Presence of a helper robot (subagent): it works until its meta file says it has finished.
 * @param fact fact sheet of a subagent
 * @param now ms epoch
 */
export function deriveHelperPresence(fact: Sheet, now: number): HelperPresence {
  if (fact.finished) return { mode: 'done', icon: 'check', idleMs: Math.max(0, now - fact.lastEventAt) };
  const running = fact.phase === 'tool' && fact.pending.length ? fact.pending[fact.pending.length - 1] : null;
  return {
    mode: 'work',
    thinking: !running,
    running: running ? running.kind : null,
    icon: running ? ICON[running.kind] || 'gear' : 'think',
    idleMs: Math.max(0, now - fact.lastEventAt),
  };
}

/**
 * Where a working agent should be, given where it is now.
 * Any work can be done at the desk, so an agent leaves it only when a mode has lasted;
 * one that is already out in a special room goes straight to the room of the new mode.
 * @param currentZone the zone of the spot it is on (world/map.ts), if it is on one
 * @param station the station of its work now (`station` of derivePresence); null when the work has none
 * @param streakMs for how long the work has been of that station
 * @param settleMs how long the work of a station must last before the agent goes there (config.ts SETTLE_MS)
 * @returns the zone to be in
 */
export function workZone(currentZone: string|null, station: string|null, streakMs: number, settleMs: Record<string, number>): string {
  /** (it is asked about `currentZone`, which may be none: so its list is said to be of what may be asked) */
  const workZones: Array<string|null> = ['desk', 'archive', 'server', 'comms', 'board', 'dispatch'];
  const atWork = workZones.includes(currentZone);
  // (`atWork`: it is on a spot, and that of one of the zones above)
  if (!station) return atWork ? currentZone! : 'desk';
  if (station === 'desk' || currentZone === station) return station;
  if (atWork && currentZone !== 'desk') return station;
  return streakMs >= settleMs[station] ? station : 'desk';
}
