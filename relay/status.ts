/**
 * What the bot answers to /status and /today: a line about an agent, and the totals of a day. The
 * reading of the facts and the wording are the town's own (relay/town.ts); here they are only put
 * the way a chat message is written.
 */

/**
 * The totals of a day in words: its date, the whole of it, how many sessions worked besides the listed
 * ones, and a row for each listed session (`id` says which, so that it is called as everywhere else).
 */
type DayLines = {date: string, total: string, unlisted: number, rows: Array<{id: string, project: string|null, running: boolean, line: string}>};

/**
 * @param town the town's reading and wording (relay/town.ts loadTown):
 *        sim/presence.ts and ui/text.ts of the page, and the timing of an agent's day (live)
 */
import type { Fact, DayReport, Work } from '../types/facts.ts';
import type { Town } from '../types/town.ts';

function createStatusLine({ presence: { derivePresence }, text: { statusLine, activityPhrase, duration }, tiers }: Pick<Town, 'presence'|'text'|'tiers'>): (fact: Fact, helpers: Fact[], now: number) => string {
  return function statusOf(fact, helpers, now) {
    const presence = derivePresence(fact, helpers, now, tiers);
    // the call that is running is the one the presence was read from: the latest without a result
    if (presence.mode === 'work' && !presence.thinking) return activityPhrase(fact.pending[fact.pending.length - 1]);
    if (presence.mode === 'attention') {
      // a question already says that it is the person who is waited for
      const waitingFor = activityPhrase(presence.waitingFor);
      return presence.reason === 'approval' ? `похоже, ждёт вашего разрешения (${waitingFor})` : waitingFor;
    }
    const line = statusLine(fact, presence).toLowerCase();
    // while a turn runs, the time since the last entry in the transcript says nothing
    const resting = presence.mode !== 'work' && presence.mode !== 'supervise';
    return resting ? `${line}, ${duration(presence.idleMs).toLowerCase()} назад` : line;
  };
}

/**
 * The totals of a day as the lines of a chat message.
 * @param town the town's reading and wording (relay/town.ts
 *        loadTown): sim/presence.ts, ui/text.ts and sim/daybook.ts of the page, and the timing of an agent's day (live)
 * @returns
 *          null when nobody has worked that day; `unlisted` is how many sessions worked besides the listed ones;
 *          a row says which session it is of (`id`), so that it can be called as that session is everywhere else
 */
function createDayLines({ presence: { sessionsAtWork }, text: { duration }, daybook: { summarizeDay, shortDate }, tiers }: Pick<Town, 'presence'|'text'|'daybook'|'tiers'>): (day: DayReport|null, agents: Fact[], now: number) => DayLines|null {
  const lineOf = (work: Work) => [
    `ходов: ${work.turns}`,
    `действий: ${work.calls}`,
    `файлов: ${work.files}`,
    ...(work.failed ? [`ошибок: ${work.failed}`] : []),
    ...(work.helperCalls ? [`действий помощников: ${work.helperCalls}`] : []),
    `в работе: ${duration(work.workMs).toLowerCase()}`,
  ].join(', ');

  return function dayLines(day, agents, now) {
    const summary = summarizeDay(day, sessionsAtWork(agents, now, tiers));
    if (!summary || !summary.rows.length) return null;
    return {
      date: shortDate(summary.date),
      total: lineOf(summary.total),
      unlisted: summary.unlisted,
      rows: summary.rows.map(row => ({ id: row.id, project: row.project, running: row.running, line: lineOf(row) })),
    };
  };
}

export { createStatusLine, createDayLines };
