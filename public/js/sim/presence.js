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

import { lookup } from '../lookup.js';

/** Which office station a kind of work belongs to. Kinds without one do not move the agent. */
const STATION = lookup({ code: 'desk', research: 'archive', terminal: 'server', web: 'comms', plan: 'board', delegate: 'dispatch' });

/** Tool calls of these kinds complete at once unless they are held for the user's approval. */
const INSTANT_KINDS = new Set(['code', 'research', 'plan']);

const ICON = lookup({
  code: 'code', research: 'search', terminal: 'term', web: 'web', delegate: 'bot', plan: 'plan',
  ask: 'ask', integration: 'plug', report: 'check', other: 'gear', compact: 'gear',
});

/**
 * The limit of the account a session's last turn ran into (`limit` of its fact sheet, server/limit.js),
 * as it stands at `now`. A limit holds until the moment it is lifted at; one the transcript gives no
 * such moment for holds for as long as that turn is the session's last.
 * @param {object} fact
 * @param {number} now ms epoch
 * @returns {{kind: string, model: string|null, resetsAt: number|null, leftMs: number|null, lifted: boolean}|null}
 *          null when the last turn ran into none. `model`: whose allowance it is, for a limit of one model;
 *          `leftMs`: how long until it is lifted, null when that is not known; `lifted`: that moment has
 *          passed, nothing stands in the way any more
 */
export function limitAt(fact, now) {
  const limit = fact.limit;
  if (!limit) return null;
  const leftMs = limit.resetsAt === null ? null : Math.max(0, limit.resetsAt - now);
  return { kind: limit.kind, model: limit.kind === 'model' ? fact.model || null : null, resetsAt: limit.resetsAt, leftMs, lifted: leftMs === 0 };
}

/** The current work mode of a running turn and how long it has lasted. */
function focusOf(fact, now) {
  const recent = fact.recent;
  const since = fact.turnStartedAt || 0;
  let i = recent.length - 1;
  while (i >= 0 && recent[i].at >= since && !STATION[recent[i].kind]) i--;
  if (i < 0 || recent[i].at < since) return { kind: null, station: null, streakMs: 0 };
  const station = STATION[recent[i].kind];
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
 * @param {object} fact fact sheet of a main agent
 * @param {object[]} helpers fact sheets of its subagents
 * @param {number} now ms epoch
 * @param {object} tiers timing of the day (see config.js)
 */
export function derivePresence(fact, helpers, now, tiers) {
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
    if (allInstant && now - running.at > tiers.blockedHintMs) {
      return { mode: 'attention', reason: 'approval', waitingFor: running, icon: 'ask', idleMs };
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
 * @param {object[]} facts fact sheets of sessions and of their helpers
 * @returns {Array<{kind: string, model: string|null, resetsAt: number|null, leftMs: number|null}>}
 */
export function limitsAt(facts, now) {
  const holding = new Map();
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
 * @param {{kind: string, model: string|null, resetsAt: number|null}} limit
 */
export const limitKey = limit => `${limit.kind}|${limit.model || ''}|${limit.resetsAt === null ? '' : limit.resetsAt}`;

/**
 * The main sessions that are at work now: a turn is running in them, or they wait for the person
 * or for their helpers. One answer for whoever needs to tell a busy session from an idle one.
 * @param {object[]} facts fact sheets of sessions and of their helpers
 * @returns {Set<string>} ids of those sessions
 */
export function sessionsAtWork(facts, now, tiers) {
  const helpersOf = new Map();
  for (const fact of facts) {
    if (fact.role !== 'sub') continue;
    if (!helpersOf.has(fact.parentId)) helpersOf.set(fact.parentId, []);
    helpersOf.get(fact.parentId).push(fact);
  }
  const atWork = new Set();
  for (const fact of facts) {
    if (fact.role !== 'main') continue;
    const { mode } = derivePresence(fact, helpersOf.get(fact.id) || [], now, tiers);
    if (mode === 'work' || mode === 'attention' || mode === 'supervise') atWork.add(fact.id);
  }
  return atWork;
}

/** Presence of a helper robot (subagent): it works until its meta file says it has finished. */
export function deriveHelperPresence(fact, now) {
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
 */
export function workZone(currentZone, station, streakMs, settleMs) {
  const workZones = ['desk', 'archive', 'server', 'comms', 'board', 'dispatch'];
  const atWork = workZones.includes(currentZone);
  if (!station) return atWork ? currentZone : 'desk';
  if (station === 'desk' || currentZone === station) return station;
  if (atWork && currentZone !== 'desk') return station;
  return streakMs >= settleMs[station] ? station : 'desk';
}
