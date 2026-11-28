/**
 * What happened to an agent between two looks at its fact sheet: a call was issued, a call got
 * its result, the turn ended, a helper handed in its work. The town reacts to these moments
 * (see Director.react and world/effects.ts).
 *
 * Pure. A fact sheet may be one object that its source keeps changing in place, so what matters
 * of the earlier look is copied into a memo.
 */

/** What `eventsSince` needs to remember of a sheet: see memoOf. */
export interface Memo {
  phase: Phase;
  finished: boolean;
  /** the last end of a turn the sheet has named (it names none while a turn runs) */
  lastEnd: string|null;
  /** ids of the calls that had no result yet */
  pending: Set<string|null>;
  /** ids of all calls the sheet listed */
  listed: Set<string|null>;
}

/** Something that happened to an agent between two looks at its sheet: see eventsSince. */
export type SheetEvent = {type: 'started'|'finished', call: Activity} | {type: 'turnDone'|'turnStopped'|'reported'} | {type: 'turnBroken', limit: boolean};

import type { Sheet, Activity, Phase } from '../../../types/facts.ts';

const isRunning = (phase: Phase) => phase === 'thinking' || phase === 'tool';

/**
 * @param previous the memo of the look before, if there was one
 * @returns what `eventsSince` needs to remember of this sheet
 */
export function memoOf(fact: Sheet, previous: Memo|null = null): Memo {
  return {
    phase: fact.phase,
    finished: fact.finished,
    /** the last end of a turn the sheet has named (it names none while a turn runs) */
    lastEnd: fact.endId || (previous ? previous.lastEnd : null),
    /** ids of the calls that had no result yet */
    pending: new Set(fact.pending.map(call => call.id)),
    /** ids of all calls the sheet listed */
    listed: new Set(fact.recent.map(call => call.id)),
  };
}

/**
 * @param fact the same agent's sheet now
 * @returns
 *          in the order they happened as far as a sheet can tell: calls first, then the end of the turn.
 *          A broken turn says what broke it: `limit` — a limit of the account, and not a failure.
 */
export function eventsSince(before: Memo, fact: Sheet): SheetEvent[] {
  const events: SheetEvent[] = [];
  // the one entry that is not a call (a context compaction) has no id and is not an event here
  const calls = fact.recent.filter(call => call.id);
  for (const call of calls) {
    if (!before.listed.has(call.id)) events.push({ type: 'started', call });
  }

  // A call that is no longer pending has its result. A turn that was cut short (stopped by the
  // user, broken by an API error) takes its pending calls along: those never got one.
  const cutShort = fact.phase === 'done' && fact.ended !== 'completed';
  if (!cutShort) {
    const pending = new Set(fact.pending.map(call => call.id));
    for (const call of calls) {
      const wasOpen = before.pending.has(call.id) || !before.listed.has(call.id);
      if (wasOpen && !pending.has(call.id)) events.push({ type: 'finished', call });
    }
  }

  // A sheet that names the same end as before has not ended a turn: what ran in between was
  // housekeeping (an idle session compacting its context).
  const sameEnd = Boolean(fact.endId) && fact.endId === before.lastEnd;
  if (isRunning(before.phase) && fact.phase === 'done' && !sameEnd) {
    if (fact.ended === 'completed') events.push({ type: 'turnDone' });
    else if (fact.ended === 'error') events.push({ type: 'turnBroken', limit: Boolean(fact.limit) });
    else events.push({ type: 'turnStopped' });
  }
  if (!before.finished && fact.finished) events.push({ type: 'reported' });
  return events;
}
