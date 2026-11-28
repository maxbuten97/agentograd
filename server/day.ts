/** Calendar days on this computer's clock: what "today" means for the day's totals. */

import type { Work, Kind } from '../types/facts.ts';

const two = (n: number) => String(n).padStart(2, '0');

/** @param ms epoch milliseconds @returns the local date, "2026-11-22" */
function localDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** @param ms epoch milliseconds @returns the local midnight that day began with */
function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * The work of a session that did nothing. What a session did in a day is told as the day's report has
 * it (`Work` of types/facts.d.ts, the shape that travels to the relay and to the page): turns that
 * ended, time in turns, calls, calls that failed, files changed, calls by kind of work, and the calls
 * of its helpers.
 * @returns nothing done
 */
const noWork = (): Work => ({ turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, kinds: {}, helperCalls: 0 });

/**
 * Adds the work of one to the work of several.
 * @param total changed in place
 * @returns `total`
 */
function addWork(total: Work, work: Work): Work {
  for (const count of ['turns', 'workMs', 'calls', 'failed', 'files', 'helperCalls'] as const) total[count] += work[count];
  // (the names of `kinds` are kinds of work: Object.entries gives them back as plain texts)
  for (const [kind, calls] of Object.entries(work.kinds) as Array<[Kind, number]>) total.kinds[kind] = (total.kinds[kind] || 0) + calls;
  return total;
}

export { localDate, startOfDay, noWork, addWork };
