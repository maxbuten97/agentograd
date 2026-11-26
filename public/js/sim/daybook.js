/**
 * The totals of a day, ready to be shown: the report of the server (SessionWatcher.dayReport: what
 * the busiest sessions did today row by row, and the rest of them summed up) put in order and added up.
 * Pure; used by the town's window of totals and by the Telegram bot.
 *
 * The time worked is the server's: a turn that is running has been counted up to its latest entry
 * in the transcript, so nothing is added here.
 */

const COUNTS = ['turns', 'workMs', 'calls', 'failed', 'files', 'helperCalls'];

/**
 * @param {{date: string, sessions: object[], rest: object}|null} day the server's report
 * @param {Set<string>} atWork the sessions whose turn runs now (sim/presence.js sessionsAtWork)
 * @returns {{date: string, rows: object[], unlisted: number, total: object}|null} `rows` are the listed
 *          sessions, the busiest first, each with `running`; `unlisted` is how many more sessions worked;
 *          `total` is the work of all of them. null when there is no report.
 */
export function summarizeDay(day, atWork) {
  if (!day) return null;
  const rows = day.sessions.map(row => ({ ...row, running: atWork.has(row.id) })).sort((a, b) => b.calls - a.calls);
  const total = { turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, helperCalls: 0, kinds: {} };
  for (const work of [...rows, day.rest]) {
    for (const count of COUNTS) total[count] += work[count];
    for (const [kind, calls] of Object.entries(work.kinds)) total.kinds[kind] = (total.kinds[kind] || 0) + calls;
  }
  return { date: day.date, rows, unlisted: day.rest.sessions, total };
}

/** "2026-11-22" -> "22.11" */
export const shortDate = date => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
