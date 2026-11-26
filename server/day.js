'use strict';

/** Calendar days on this computer's clock: what "today" means for the day's totals. */

/** @import { Work } from '../types/facts' */

const two = n => String(n).padStart(2, '0');

/** @param {number} ms epoch milliseconds @returns {string} the local date, "2026-11-22" */
function localDate(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** @param {number} ms epoch milliseconds @returns {number} the local midnight that day began with */
function startOfDay(ms) {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * The work of a session that did nothing. What a session did in a day is told as the day's report has
 * it (`Work` of types/facts.d.ts, the shape that travels to the relay and to the page): turns that
 * ended, time in turns, calls, calls that failed, files changed, calls by kind of work, and the calls
 * of its helpers.
 * @returns {Work} nothing done
 */
const noWork = () => ({ turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, kinds: {}, helperCalls: 0 });

/**
 * Adds the work of one to the work of several.
 * @param {Work} total changed in place
 * @param {Work} work
 * @returns {Work} `total`
 */
function addWork(total, work) {
  for (const count of ['turns', 'workMs', 'calls', 'failed', 'files', 'helperCalls']) total[count] += work[count];
  for (const [kind, calls] of Object.entries(work.kinds)) total.kinds[kind] = (total.kinds[kind] || 0) + calls;
  return total;
}

module.exports = { localDate, startOfDay, noWork, addWork };
