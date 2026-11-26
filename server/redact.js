'use strict';

/**
 * What may leave the computer when fact sheets are sent to a relay.
 * The level is chosen by the person who runs the collector, and applied before anything is sent.
 *
 *   none   kind of work only ("writes code", "runs a command"): no names at all
 *   names  + names of projects, branches, files and tools; and the title of a session where it is
 *            needed as a name: where several sessions are open in projects of one name, the title
 *            (what the tab of each says) is all there is to tell them apart by
 *   full   + free text: commands, search queries, questions, the titles of all sessions
 *
 * One thing is sent at no level by itself: the gist of what an agent wrote at the end of its turn
 * (`report`, see server/digest.js). It is the agent's own account of the work, in its own words, and
 * leaves the computer only when the person asks for exactly that (the collector's `--digest`),
 * whatever the level is.
 *
 * Likewise the answer of an agent to a letter the person wrote to it from Telegram (`answer`, and
 * `letter`, which names that letter): they are sent only where the person turned letters on (the
 * collector's `--letters`), and then at any level: an answer is of no use anywhere but where it was asked for.
 */

/** @import { Sheet, Activity, DayReport } from '../types/facts' */

const LEVELS = ['none', 'names', 'full'];

/**
 * @param {Activity|null} activity a call of a tool, as a sheet has it; or none
 * @param {string} level one of LEVELS
 * @returns {Activity|null} the same with everything above the level removed
 */
function redactActivity(activity, level) {
  if (!activity || level === 'full') return activity;
  const names = level === 'names';
  const keepDetail = names && activity.detailType === 'file';
  // names of built-in tools say nothing; an MCP tool name is the name of somebody's own system
  const ownTool = typeof activity.tool === 'string' && activity.tool.startsWith('mcp__');
  return {
    ...activity,
    detail: keepDetail ? activity.detail : null,
    detailType: keepDetail ? activity.detailType : null,
    tool: names || !ownTool ? activity.tool : null,
  };
}

/**
 * The sessions that have a namesake: those in projects of one name, when there are several of them.
 * (Sessions, not their helpers: a helper is called by the work it was given, which is a text.)
 * @param {Sheet[]} facts
 * @returns {Set<string>} their ids
 */
function namesakes(facts) {
  const byProject = new Map();
  for (const fact of facts) {
    if (fact.role !== 'main' || !fact.project) continue;
    byProject.set(fact.project, [...(byProject.get(fact.project) || []), fact.id]);
  }
  return new Set([...byProject.values()].filter(ids => ids.length > 1).flat());
}

/**
 * @param {Sheet} fact
 * @param {string} level one of LEVELS
 * @param {boolean} digest the gist of the agent's report may be sent
 * @param {boolean} letters the agent's answers to letters may be sent
 * @param {boolean} twin the session has a namesake: its title is its name
 * @returns {Sheet} the fact sheet with everything above the level removed
 */
function redactFact(fact, level, digest, letters, twin) {
  const asked = { report: digest ? fact.report : null, letter: letters ? fact.letter : null, answer: letters ? fact.answer : null };
  if (level === 'full') return { ...fact, ...asked };
  const names = level === 'names';
  return {
    ...fact,
    ...asked,
    title: names && twin ? fact.title : null,
    project: names ? fact.project : null,
    branch: names ? fact.branch : null,
    agentType: names ? fact.agentType : null,
    activity: redactActivity(fact.activity, level),
    pending: fact.pending.map(call => redactActivity(call, level)),
    recent: fact.recent.map(call => redactActivity(call, level)),
  };
}

/**
 * @param {Sheet[]} facts
 * @param {string} level one of LEVELS
 * @param {{digest?: boolean, letters?: boolean}} [also] `digest`: the person asked for the gist of the reports
 *        to be sent too; `letters`: they write letters to their agents, and the answers are sent
 * @returns {Sheet[]} the sheets with everything above the level removed
 */
function redactFacts(facts, level, { digest = false, letters = false } = {}) {
  if (!LEVELS.includes(level)) throw new Error(`unknown detail level "${level}"`);
  const twins = namesakes(facts);
  return facts.map(fact => redactFact(fact, level, digest === true, letters === true, twins.has(fact.id)));
}

/**
 * The day's report (SessionWatcher.dayReport) at the level: it is numbers and project names,
 * and the names are what "none" keeps back.
 * @param {DayReport} day
 * @param {string} level one of LEVELS
 * @returns {DayReport}
 */
function redactDay(day, level) {
  if (!LEVELS.includes(level)) throw new Error(`unknown detail level "${level}"`);
  if (level !== 'none') return day;
  return { ...day, sessions: day.sessions.map(row => ({ ...row, project: null })) };
}

module.exports = { LEVELS, redactFacts, redactDay };
