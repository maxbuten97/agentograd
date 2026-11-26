'use strict';

/**
 * Domain table: what kind of work a Claude Code tool call is, and the short detail
 * (file name, command description, query…) that identifies it. Only this module knows tool names.
 *
 * Kinds:
 *   code        – editing / creating files
 *   research    – reading and searching the codebase
 *   terminal    – shell commands
 *   web         – web search, fetching pages, browser automation
 *   delegate    – starting or messaging other agents
 *   plan        – maintaining the task plan
 *   ask         – a question only the user can answer (blocks until they do)
 *   integration – any other MCP tool
 *   report      – handing results over (final recap, files, subagent handback)
 *   other       – everything else
 *
 * Every detail also says what it is, so that a collector can decide what may leave the machine:
 *   file – the name of a file or folder (no path)
 *   text – free text written by the user or the model: commands, queries, patterns, questions, addresses
 */

const { cutAt } = require('./text');

/** @import { Kind } from '../types/facts' */

/**
 * The input of a tool call as the transcript has it: what the model called the tool with. A record
 * of whatever fields: every one of them is looked at before it is used.
 * @typedef {Record<string, unknown>} Input
 */

/**
 * What a call is about, read out of its input; null when the input does not say.
 * @typedef {(input: Input) => string|null} Detail
 */

const FILE = 'file';
const TEXT = 'text';

const clip = (value, max = 80) => {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > max ? cutAt(s, max - 1) + '…' : cutAt(s, max);
};

const baseName = value => {
  if (typeof value !== 'string') return null;
  const parts = value.split(/[\\/]+/).filter(Boolean);
  return parts.length ? clip(parts[parts.length - 1], 60) : null;
};

const hostOf = value => {
  if (typeof value !== 'string' || !value) return null;
  // Not every "url" input is a full URL (search engines, relative paths): show it as typed then.
  const host = URL.canParse(value) ? new URL(value).host : '';
  return clip(host || value, 50);
};

const activeStep = list => {
  if (!Array.isArray(list)) return null;
  const current = list.find(item => item && item.status === 'in_progress');
  return current ? clip(current.activeForm || current.content, 70) : null;
};

const none = () => null;
const file = input => baseName(input.file_path);
const shell = input => clip(input.description) || clip(input.command);
const agentTask = input => clip(input.description, 60) || clip(input.subagent_type, 40);

/**
 * tool name -> [kind, detail(input), what the detail is]
 * @type {Record<string, [Kind, Detail, 'file'|'text']>}
 */
const EXACT = {
  Edit: ['code', file, FILE],
  MultiEdit: ['code', file, FILE],
  Write: ['code', file, FILE],
  NotebookEdit: ['code', input => baseName(input.notebook_path), FILE],

  Read: ['research', file, FILE],
  Grep: ['research', input => clip(input.pattern, 50), TEXT],
  Glob: ['research', input => clip(input.pattern, 50), TEXT],
  LS: ['research', input => baseName(input.path), FILE],

  Bash: ['terminal', shell, TEXT],
  PowerShell: ['terminal', shell, TEXT],
  Monitor: ['terminal', shell, TEXT],
  BashOutput: ['terminal', none, TEXT],
  TaskOutput: ['terminal', none, TEXT],
  KillShell: ['terminal', none, TEXT],
  TaskStop: ['terminal', none, TEXT],

  WebSearch: ['web', input => clip(input.query, 60), TEXT],
  WebFetch: ['web', input => hostOf(input.url), TEXT],

  Agent: ['delegate', agentTask, TEXT],
  Task: ['delegate', agentTask, TEXT],
  Workflow: ['delegate', input => clip(input.name, 60), TEXT],
  SendMessage: ['delegate', input => clip(input.summary, 60), TEXT],

  TodoWrite: ['plan', input => activeStep(input.todos), TEXT],
  EnterPlanMode: ['plan', none, TEXT],

  AskUserQuestion: ['ask', input => clip(Array.isArray(input.questions) && input.questions[0] && input.questions[0].question, 80), TEXT],
  ExitPlanMode: ['ask', none, TEXT],

  SubagentHandback: ['report', none, TEXT],
  SendUserFile: ['report', none, TEXT],
  Artifact: ['report', none, TEXT],

  Skill: ['other', input => clip(input.skill, 40), TEXT],
  ToolSearch: ['other', input => clip(input.query, 40), TEXT],
};

/**
 * What a tool is by the way its name is made, where its name is not in the table above:
 * [pattern of the name, kind, detail(input)]. The first pattern that fits is the one; such a detail is a text.
 * @type {Array<[RegExp, Kind, Detail]>}
 */
const PATTERNS = [
  [/^Task(Create|Update|List|Get)$/, 'plan', none],
  [/^mcp__ccd_turn__update_plan$/, 'plan', input => activeStep(input.items)],
  [/^mcp__ccd_turn__wrap_up$/, 'report', none],
  [/^mcp__ccd_session__/, 'delegate', input => clip(input.title, 60)],
  [/^mcp__.*(browser|playwright|chrome|puppeteer)/i, 'web', input => hostOf(input.url)],
  [/^mcp__/, 'integration', none],
];

/**
 * @param {string} name tool name as written in the transcript
 * @param {Input} input tool input (what is no record says nothing of the call)
 * @returns {{kind: Kind, detail: string|null, detailType: 'file'|'text'|null}}
 */
function classifyTool(name, input) {
  const args = input && typeof input === 'object' ? input : {};
  const exact = Object.prototype.hasOwnProperty.call(EXACT, name) ? EXACT[name] : null;
  if (exact) {
    const detail = exact[1](args);
    return { kind: exact[0], detail, detailType: detail === null ? null : exact[2] };
  }
  for (const [pattern, kind, describe] of PATTERNS) {
    if (!pattern.test(name)) continue;
    const detail = describe(args);
    return { kind, detail, detailType: detail === null ? null : TEXT };
  }
  return { kind: 'other', detail: null, detailType: null };
}

/** Tools that change a file, and the input field that says which one. */
const CHANGES = { Edit: 'file_path', MultiEdit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };

/**
 * @param {string} name tool name as written in the transcript
 * @param {Input} input tool input
 * @returns {string|null} the file a call changes, by its whole path. It is never shown or sent
 *          anywhere: it only tells one changed file from another when they are counted.
 */
function changedFile(name, input) {
  const field = Object.prototype.hasOwnProperty.call(CHANGES, name) ? CHANGES[name] : null;
  const value = field && input && typeof input === 'object' ? input[field] : null;
  return typeof value === 'string' && value ? value : null;
}

/** The tool the Claude desktop app has an agent call when its turn is done: its `recap` is the agent's own summary of the turn. */
const RECAP_TOOL = 'mcp__ccd_turn__wrap_up';

/**
 * What an agent wrote to sum its turn up, when the call is the one made for that.
 * @param {string} name tool name as written in the transcript
 * @param {Input} input tool input
 * @returns {string|null} null for any other call, and for a summing-up that says nothing
 */
function recapOf(name, input) {
  if (name !== RECAP_TOOL || !input || typeof input !== 'object') return null;
  return typeof input.recap === 'string' && input.recap.trim() ? input.recap : null;
}

module.exports = { classifyTool, changedFile, recapOf, baseName, clip };
