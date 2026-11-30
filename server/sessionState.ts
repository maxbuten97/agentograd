/**
 * Reduces Claude Code transcript entries into "what is this agent doing right now".
 *
 * Transcript facts this relies on (verified against real transcripts, CLI 2.x / desktop / VS Code):
 *   api-request            written when a model request starts          -> the model is generating;
 *                          `params.model` names the model that is asked
 *   assistant              one line per content block; every line of a message carries the
 *                          message's final stop_reason ("tool_use" | "end_turn" | …)
 *   assistant + tool_use   a tool call was issued                        -> the tool is running
 *   user + tool_result     the tool finished
 *   user + origin.kind     a prompt (human | peer | task-notification). It marks where a turn begins,
 *                          but only the api-request that follows shows that the model took it up:
 *                          notifications are also recorded while a session stays idle
 *   user + promptSource    a prompt as well, whether or not it has an origin: one that a program gave
 *                          through the SDK, or the harness by its schedule, has none (2.1.3xx)
 *   system                 api_error (being retried), compact_boundary, …
 *   custom-title, ai-title session title
 * Everything else (attachments, queue operations, cost snapshots…) carries no activity state.
 *
 * Turns, as they are followed here (each case is met in real transcripts):
 *   - a turn begins when the model takes a prompt up, at the moment the prompt was given; a prompt
 *     nothing follows (a notification while idle, a command the harness runs itself) begins nothing;
 *   - a turn can go on after its end without a new prompt (the harness feeds something back and the
 *     model answers): that is the same turn working again, not another one;
 *   - a prompt can arrive while a turn runs: the turn it cuts short is over, and a new one begins;
 *   - a request that ends in a compaction boundary was no turn at all;
 *   - a compaction the harness makes by itself, when a prompt finds the context full, comes between
 *     that prompt and the model: the prompt still waits, and the turn it begins is its own (2.1.3xx
 *     writes the boundary at once, the summary having been made beforehand; the boundary says who
 *     asked for the compaction);
 *   - the reading can begin in the middle of a turn: then its start is not known (turnStartedAt is
 *     null) and it is counted from the first entry that shows it running.
 *
 * This module follows the turn: whether one runs, what it is busy with, how it ended. What comes of
 * following it is kept by three others, each of which says for itself what it makes of a turn:
 *   server/turnBook.ts     the counts of the turn and of the day, and the time worked
 *   server/turnReport.ts   the gist of what the agent wrote at the end of the turn
 *   server/limit.ts        the limit of the account that cut the turn short
 */

import crypto from 'crypto';
import { classifyTool, changedFile, baseName } from './toolCatalog.ts';
import { createBook, accrue, turnBegins, requestStarts, turnWorks, callIssued, resultCame, turnEnds, kept, putBack, turnOf, dayOf } from './turnBook.ts';
import { noReport, hear, conclude } from './turnReport.ts';
import { limitOf } from './limit.ts';
import { letterOf, withoutQuote } from './letterText.ts';
import { isRecord, isNumber, isOneOf } from './record.ts';
import type { Sheet, Identity, Activity, Phase, Ending, Limit, ApiRetry, Work } from '../types/facts.ts';
import type { Entry } from './jsonl.ts';
import type { Book } from './turnBook.ts';
import type { Notes } from './turnReport.ts';

/** How a turn ended: see `end` of createState. */
type End = {how: Ending, error: string|null, id: string|null, at: number, limit: Limit|null};

/** A prompt the model has not taken up yet: see `prompt` of createState. */
type Prompt = {at: number, letter: string|null};

/** What is read of a session's transcript, as far as it was read: what each thing in it is, is said at `createState`. */
export interface State {
  customTitle: string|null;
  aiTitle: string|null;
  cwd: string|null;
  branch: string|null;
  model: string|null;
  entrypoint: string|null;
  phase: Phase;
  end: End|null;
  idleBefore: {end: End|null, turnStartedAt: number|null, told: Notes, letter: string|null, book: ReturnType<typeof kept>, prompt: Prompt|null}|null;
  pending: Map<string, {activity: Activity, changes: string|null}>;
  activity: Activity|null;
  apiRetry: ApiRetry|null;
  lastEventAt: number;
  turnStartedAt: number|null;
  recent: Activity[];
  prompt: Prompt|null;
  letter: string|null;
  book: Book;
  told: Notes;
}

const RECENT_MAX = 14;

/**
 * A short name for a tool call, derived from its id in the transcript. The same call keeps it from
 * report to report, so "is this still the question I was told about?" has an exact answer;
 * timestamps cannot give one, because a relay moves them onto its own clock on every report.
 */
const callId = (toolUseId: string) => crypto.createHash('sha256').update(toolUseId).digest('base64url').slice(0, 12);

/** stop_reason values after which the harness runs no further request for this turn. */
const TURN_ENDING_STOPS = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal']);

/** The harness writes this fixed text as a user entry when the user interrupts a turn. */
const INTERRUPT_MARKER = /^\[Request interrupted by user/;

/** A call of a tool in a message of the agent: a block that says it is one and has an id. What it calls, and with what, is whatever stands there. */
type ToolUse = Record<string, unknown> & {id: string, name?: unknown, input?: unknown};
const isToolUse = (block: unknown): block is ToolUse => isRecord(block) && block.type === 'tool_use' && typeof block.id === 'string';

const STATE_BEARING_TYPES = new Set(['api-request', 'assistant', 'user', 'system']);
const isStateBearing = (entry: Entry) => isOneOf(STATE_BEARING_TYPES, entry.type);

function createState(): State {
  return {
    customTitle: null,
    aiTitle: null,
    cwd: null,
    branch: null,
    model: null,
    entrypoint: null,
    /** 'unknown' | 'thinking' (model generating) | 'tool' (tool calls running) | 'done' (turn over) */
    phase: 'unknown',
    /**
     * How the last turn ended, while the phase is 'done' (null while a turn runs, and before any was read):
     *   how    'completed' | 'interrupted' | 'error'
     *   error  what the harness calls the error that broke the turn off
     *   id     a short name of the entry that ended the turn: tells one end of a turn from another
     *   at     the time of that entry: when the turn was over
     *   limit  the limit of the account the turn ran into (server/limit.ts), when that is what broke it off
     */
    end: null,
    /**
     * What an idle session looked like when a model request started in it: restored if the request
     * turns out to be a compaction (see compact_boundary), dropped as soon as the model says anything.
     */
    idleBefore: null,
    /**
     * tool_use id -> the call that has no result yet: its activity, and beside it the file it changes
     * (the whole path; null when it changes none: see changedFile of server/toolCatalog.ts)
     */
    pending: new Map(),
    /** the latest tool activity, running or finished */
    activity: null,
    apiRetry: null,
    lastEventAt: 0,
    /** when the prompt of the turn was given; null when the reading began inside the turn */
    turnStartedAt: null,
    recent: [],
    /**
     * a prompt the model has not taken up yet: { at, letter }. `letter`: the name of the letter the
     * prompt is, when it is what a person wrote from Telegram (server/letterText.ts); null otherwise
     */
    prompt: null,
    /** the letter the turn began with (the last turn, when none runs); null for a turn that began otherwise */
    letter: null,
    /** what the turn and the day have done (server/turnBook.ts) */
    book: createBook(),
    /** what the agent wrote of the turn to say what came of it (server/turnReport.ts) */
    told: noReport(),
  };
}

/** A turn runs, or runs again: whatever end the session had is behind it. */
function runs(state: State, phase: Phase) {
  state.phase = phase;
  state.end = null;
}

/** The model takes up the prompt that was waiting: a new turn begins where the prompt was given. */
function takeUp(state: State) {
  if (!state.prompt) return;
  const { at, letter } = state.prompt;
  state.prompt = null;
  turnBegins(state.book, at);
  state.turnStartedAt = at;
  state.told = noReport();
  state.letter = letter;
}

/**
 * The model said something, or a tool finished: the request that was open, if any, belongs to a
 * turn and not to a compaction.
 * @param at the time of the entry that shows it
 * @param goesOn a tool call, a result or a part of a longer answer: more than the last words of a turn
 */
function atWork(state: State, at: number, goesOn: boolean) {
  turnWorks(state.book, at, goesOn);
  state.idleBefore = null;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/** @returns the time of the entry; of the latest entry that had one, when it has none itself */
function stamp(state: State, entry: Entry): number {
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  if (Number.isFinite(at) && at > state.lastEventAt) state.lastEventAt = at;
  return Number.isFinite(at) ? at : state.lastEventAt;
}

/** @param state @param entry */
function noteContext(state: State, entry: Entry) {
  const cwd = text(entry.cwd);
  if (cwd) state.cwd = cwd;
  if (typeof entry.gitBranch === 'string') state.branch = entry.gitBranch || null;
  const entrypoint = text(entry.entrypoint);
  if (entrypoint) state.entrypoint = entrypoint;
}

/** @param state @param activity */
function remember(state: State, activity: Activity) {
  state.recent.push(activity);
  if (state.recent.length > RECENT_MAX) state.recent.shift();
}

/**
 * @param entry the transcript entry that ends the turn
 * @param at its time
 * @param error what the harness calls the error that broke the turn off, when one did
 */
function finishTurn(state: State, entry: Entry, at: number, how: Ending, error: string|null = null) {
  // (a message is written as several lines, each saying that the turn is over, and a turn can go on
  // after its end: whichever way it ends again, it is one turn — see turnBook.ts)
  turnEnds(state.book, at);
  state.idleBefore = null;
  const mark = text(entry.uuid) || text(entry.timestamp);
  state.phase = 'done';
  state.end = { how, error, id: mark ? callId(mark) : null, at, limit: how === 'error' ? limitOf(entry) : null };
  state.pending.clear();
  state.apiRetry = null;
  state.told = conclude(state.told, how === 'completed');
}

/** @param state @param entry */
function applyAssistant(state: State, entry: Entry) {
  const at = stamp(state, entry);
  noteContext(state, entry);
  // (a message that is no record has nothing to be asked for: no model, no content, no reason to stop)
  const message: Record<string, unknown> = isRecord(entry.message) ? entry.message : {};
  const model = text(message.model);
  if (model && model !== '<synthetic>') state.model = model;
  state.apiRetry = null;

  // (a block of the message is as little vouched for as the entry it is in: of no known type until it is looked at)
  const calls = (Array.isArray(message.content) ? message.content : []).filter(isToolUse);
  const issuedTool = calls.length > 0;
  const endsTurn = isOneOf(TURN_ENDING_STOPS, message.stop_reason);
  const lastWords = !issuedTool && (entry.isApiErrorMessage === true || endsTurn);
  // whose work this is must be settled before it is counted
  takeUp(state);
  atWork(state, at, !lastWords);
  accrue(state.book, at);
  // (what the harness writes in the agent's name — about a failed request, or instead of an answer
  // nobody asked for — is no word of the agent's)
  const ownWords = entry.isApiErrorMessage !== true && message.model !== '<synthetic>';
  // (an agent that answers a letter begins with a quote of it, for the window of its session: the
  // quote is the person's word, and no part of the answer)
  if (ownWords) state.told = hear(state.told, message, calls, lastWords, state.letter ? withoutQuote : undefined);

  for (const block of calls) {
    const activity = { id: callId(block.id), ...classifyTool(String(block.name), block.input), tool: String(block.name), at, failed: false };
    // (kept beside the activity, not in it: which file a call changes is known once the call went through)
    state.pending.set(block.id, { activity, changes: changedFile(String(block.name), block.input) });
    state.activity = activity;
    remember(state, activity);
    callIssued(state.book, at, activity.kind);
  }

  if (issuedTool) runs(state, 'tool');
  else if (entry.isApiErrorMessage === true) finishTurn(state, entry, at, 'error', text(entry.error) || 'api_error');
  else if (endsTurn) finishTurn(state, entry, at, 'completed');
  // a text/thinking block of a response that will go on to call tools
  else if (state.phase !== 'tool') runs(state, 'thinking');
}

/** @param state @param entry */
function applyUser(state: State, entry: Entry) {
  const at = stamp(state, entry);
  noteContext(state, entry);
  const content = isRecord(entry.message) ? entry.message.content : null;
  const blocks = Array.isArray(content) ? content : [];

  const results = blocks.filter(block => block && block.type === 'tool_result');
  if (results.length) {
    // (results that trail in after a turn was stopped do not start it again)
    if (state.phase !== 'done') atWork(state, at, true);
    accrue(state.book, at);
    for (const result of results) {
      const failed = result.is_error === true;
      // (a call issued before the part of the transcript that was read: that it failed is counted,
      // what it changed is not known)
      const call = state.pending.get(result.tool_use_id);
      resultCame(state.book, at, failed, call ? call.changes : null);
      if (!call) continue;
      if (failed) call.activity.failed = true;
      state.pending.delete(result.tool_use_id);
    }
    if (state.phase === 'tool' && state.pending.size === 0) state.phase = 'thinking';
    return;
  }

  const firstText = blocks.find(block => block && block.type === 'text');
  const body = typeof content === 'string' ? content : firstText ? String(firstText.text) : '';
  if (INTERRUPT_MARKER.test(body)) {
    // whatever was about to be taken up is stopped with the rest
    state.prompt = null;
    finishTurn(state, entry, at, 'interrupted');
    return;
  }
  // a prompt begins a turn only when the model takes it up (see takeUp): until then it waits
  const origin = isRecord(entry.origin) && typeof entry.origin.kind === 'string' ? entry.origin.kind : null;
  if (origin !== null || typeof entry.promptSource === 'string') {
    // (a letter is handed to the session by a hook, and what a hook hands over the harness writes
    // down as a notification: a person who types the mark of a letter has written no letter)
    state.prompt = { at, letter: origin === 'task-notification' ? letterOf(content) : null };
  }
}

/** @param state @param entry */
function applyRequest(state: State, entry: Entry) {
  const at = stamp(state, entry);
  // The model the session works on is the one it asks. (A request that is refused has no answer to
  // name a model: whose limit it ran into is known from here. Transcripts of harnesses that wrote
  // no requests name the model in the answers only.)
  const asked = isRecord(entry.params) ? text(entry.params.model) : null;
  if (asked) state.model = asked;
  // In an idle session this may be a compaction and no turn at all: what the session looked like is
  // kept until that is known. (Kept from the first request: one that is retried is the same doubt.)
  if (state.phase === 'done' && !state.idleBefore) {
    // (with the prompt this request takes up: if the request is a compaction the harness made by
    // itself, that prompt has not been answered, and waits again — see compact_boundary)
    state.idleBefore = { end: state.end, turnStartedAt: state.turnStartedAt, told: state.told, letter: state.letter, book: kept(state.book), prompt: state.prompt };
  }
  takeUp(state);
  requestStarts(state.book, at);
  if (state.phase !== 'tool') runs(state, 'thinking');
}

/** @param state @param entry */
function applySystem(state: State, entry: Entry) {
  const at = stamp(state, entry);
  if (entry.subtype === 'compact_boundary') {
    remember(state, { id: null, kind: 'compact', detail: null, detailType: null, tool: null, at, failed: false });
    // Whose compaction this is, the boundary says itself. One the person asked for is the prompt that
    // waits: a command to compact is a prompt that no turn takes up. One the harness made by itself —
    // it does when a prompt finds the context full, before the model sees that prompt — is nobody's
    // prompt: what the person asked (or wrote in a letter) still waits for the model, and the turn it
    // begins is its own, not more of the turn before. (A boundary that does not say is taken for a
    // command: so harnesses wrote it that named no trigger.)
    const byItself = isRecord(entry.compactMetadata) && entry.compactMetadata.trigger === 'auto';
    if (!byItself) state.prompt = null;
    const idle = state.idleBefore;
    if (state.pending.size === 0 && idle) {
      // The request that produced this boundary was a compaction, not a turn: an idle session stays
      // idle, with the same end as before (whoever follows the sheet can tell that no turn ran in
      // between) and the same last turn; the time of the compaction is nobody's work.
      state.phase = 'done';
      state.end = idle.end;
      state.turnStartedAt = idle.turnStartedAt;
      state.told = idle.told;
      state.letter = idle.letter;
      putBack(state.book, idle.book);
      // (the prompt that request took up was not answered by a compaction: it waits again)
      if (byItself && !state.prompt) state.prompt = idle.prompt;
      state.idleBefore = null;
      return;
    }
  }
  accrue(state.book, at);
  if (entry.subtype === 'api_error') {
    state.apiRetry = {
      attempt: isNumber(entry.retryAttempt) ? entry.retryAttempt : null,
      max: isNumber(entry.maxRetries) ? entry.maxRetries : null,
      at,
    };
  }
}

/**
 * Takes an entry of the transcript into what is known of the session.
 * @param state changed in place
 */
function applyEntry(state: State, entry: Entry) {
  switch (entry.type) {
    case 'api-request':
      applyRequest(state, entry);
      break;
    case 'assistant':
      applyAssistant(state, entry);
      break;
    case 'user':
      applyUser(state, entry);
      break;
    case 'system':
      applySystem(state, entry);
      break;
    case 'custom-title':
      state.customTitle = text(entry.customTitle);
      break;
    case 'ai-title':
      state.aiTitle = text(entry.aiTitle);
      break;
    default:
      break;
  }
}

/** `id` is null for the one activity that is not a tool call (a context compaction). */
const publicActivity = (a: Activity): Activity => ({ id: a.id, kind: a.kind, tool: a.tool, detail: a.detail, detailType: a.detailType, at: a.at, failed: a.failed });

/**
 * The fact sheet sent to clients. Contains only what the transcript states; anything that depends
 * on the current time (idle tiers, "probably blocked", whether a limit still holds) is derived by the client.
 * @param state what was read of the session's transcript
 * @param identity whose sheet it is: an agent, or a helper an agent started
 */
function toFact(state: State, identity: Identity): Sheet {
  const pending = [...state.pending.values()].map(call => call.activity);
  const current = state.phase === 'tool' && pending.length ? pending[pending.length - 1] : state.activity;
  const end = state.end;
  return {
    ...identity,
    project: state.cwd ? baseName(state.cwd) : null,
    branch: state.branch,
    model: state.model,
    entrypoint: state.entrypoint,
    phase: state.phase,
    /** how the last turn ended, while it is over: 'completed' | 'interrupted' | 'error' */
    ended: end ? end.how : null,
    error: end ? end.error : null,
    /** which end of a turn this is, while the turn is over: the same value means the same end */
    endId: end ? end.id : null,
    /** when the turn came to that end (the last entry of the transcript may be later: an idle session is written to as well) */
    endedAt: end ? end.at : null,
    /**
     * The limit of the account that broke the turn off, while that turn is the last one:
     * { kind, resetsAt } of server/limit.ts. Whether it still holds is a question of what time it is.
     */
    limit: end ? end.limit : null,
    activity: current ? publicActivity(current) : null,
    /** every tool call that has no result yet, oldest first (parallel calls run together) */
    pending: pending.map(publicActivity),
    apiRetry: state.apiRetry,
    lastEventAt: state.lastEventAt,
    turnStartedAt: state.turnStartedAt,
    recent: state.recent.map(publicActivity),
    /**
     * What the turn has done so far (the last turn, when none runs). When `turnStartedAt` is null
     * the turn began before the part that was read, and these are the counts of that part only.
     */
    turn: turnOf(state.book),
    /**
     * The gist of what the agent wrote at the end of its turn, while that turn is over (a turn that
     * did not run to its end has none: see turnReport.ts); null otherwise. (A helper's last words are
     * its hand-over to its agent, not a report to the person: it has none.)
     */
    report: identity.role === 'main' && end ? state.told.report : null,
    /**
     * The letter this turn began with (the last turn, when none runs): what the person wrote to the
     * agent from Telegram, by its name; null for a turn that began otherwise, and for a turn whose
     * beginning is before the part that was read.
     */
    letter: identity.role === 'main' ? state.letter : null,
    /**
     * What the agent answered to that letter: the last words of the turn, whole (without the quote of
     * the letter the agent is asked to begin with), while that turn is over and ran to its end; null
     * otherwise. (A turn nobody wrote a letter for has no answer to send.)
     */
    answer: identity.role === 'main' && end && state.letter ? state.told.answer : null,
  };
}

/**
 * @returns the work of the session's latest day,
 *          null when nothing was counted
 */
function toDayFact(state: State): {date: string, project: string|null, turns: number, workMs: number, calls: number, failed: number, files: number, kinds: Work['kinds']}|null {
  const day = dayOf(state.book);
  return day && { ...day, project: state.cwd ? baseName(state.cwd) : null };
}

export { createState, applyEntry, toFact, toDayFact, isStateBearing };
