/**
 * The totals of a day, ready to be shown: the report of the server (SessionWatcher.dayReport: what
 * the busiest sessions did today row by row, and the rest of them summed up) put in order and added up.
 * Pure; used by the town's window of totals and by the Telegram bot.
 *
 * The time worked is the server's: a turn that is running has been counted up to its latest entry
 * in the transcript, so nothing is added here.
 */

import type { DayReport, Work } from '../../../types/facts.ts';

const COUNTS = ['turns', 'workMs', 'calls', 'failed', 'files', 'helperCalls'] as const;

/** The totals of a day, put in order: see summarizeDay. */
export interface DaySummary {
  date: string;
  /**
   * the listed sessions, the busiest
   * first, each with `running`: its turn runs now
   */
  rows: Array<DayReport['sessions'][number] & {running: boolean}>;
  /** how many more sessions worked */
  unlisted: number;
  /** the work of all of them */
  total: Work;
}

/**
 * @param day the server's report
 * @param atWork the sessions whose turn runs now (sim/presence.ts sessionsAtWork)
 * @returns null when there is no report
 */
export function summarizeDay(day: DayReport|null, atWork: Set<string>): DaySummary|null {
  if (!day) return null;
  const rows = day.sessions.map(row => ({ ...row, running: atWork.has(row.id) })).sort((a, b) => b.calls - a.calls);
  /** the calls of the day by the kind of work (by the names the report has for the kinds) */
  const kinds: Record<string, number> = {};
  const total = { turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, helperCalls: 0, kinds };
  for (const work of [...rows, day.rest]) {
    for (const count of COUNTS) total[count] += work[count];
    for (const [kind, calls] of Object.entries(work.kinds)) kinds[kind] = (kinds[kind] || 0) + calls;
  }
  return { date: day.date, rows, unlisted: day.rest.sessions, total };
}

/** "2026-11-22" -> "22.11" @param date */
export const shortDate = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
