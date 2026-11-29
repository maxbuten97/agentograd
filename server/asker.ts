/**
 * The asker: the part of Агентоград that Claude Code starts when an agent asks its person a question
 * with variants to choose from (the tool AskUserQuestion), as a hook of the event PermissionRequest
 * (server/claudeHooks.ts). Claude Code shows the question in the window of the session at the same
 * moment and takes the first answer that comes: the person's choice in the window, or what this hook
 * says. So the asker holds the question up for whoever would answer it from elsewhere (in the
 * letterbox, server/letterbox.ts: the collector tells the relay of it, and brings the answer back),
 * and answers Claude Code with what they chose. In the window nothing changes: the question is there
 * as it always was, for as long as nobody has answered it.
 *
 * It leaves quietly (nothing said: the question stays in the window, and there only) when
 *   - its session is not one that a person keeps open (see HOSTS of server/waiter.ts),
 *   - letters are not taken on this computer (any more),
 *   - what is asked is not a question it can hold (see `itemsOf`),
 *   - the question was answered in the window, or the turn was stopped (see `followerOf`),
 *   - another question has come to the same session,
 *   - the process of its session is gone,
 *   - it has held the question as long as one is held.
 * Whatever goes wrong, it leaves quietly as well: a hook must never get in the way of a session.
 *
 * Checked against Claude Code 2.1.332 in the way the VS Code extension runs it (stream-json, with the
 * host answering the permission prompts), in the modes `default` and `auto`:
 *   - the host is asked to show the question while this hook runs, and is told to drop it the moment
 *     the hook answers; the agent goes on with the hook's answer;
 *   - when the host answers first, the agent goes on at once, and Claude Code neither waits for the
 *     hook nor ends it: it is left running for as long as the session is open. So the asker has to
 *     see for itself that its question is answered: it follows the transcript of the session (the
 *     event names the file), and leaves when the turn has gone on past the question (`followerOf`);
 *   - the event tells the hook the session and what is asked, and not which call of the tool it is.
 * A hook of PreToolUse can answer too, but then the window is never asked: the question would be
 * nowhere but in Telegram.
 */

import fs from 'fs';
import { letterboxAt, alive } from './letterbox.ts';
import { readInput, HOSTS } from './waiter.ts';
import { isRecord } from './record.ts';
import type { Entry } from './jsonl.ts';
import type { QuestionItem } from '../types/facts.ts';

/** How often an asker looks for its answer. */
const LOOK_MS = 400;
/** As much of the end of a transcript as is looked through for the call that asks: it is the last thing written there. */
const TAIL_BYTES = 512 * 1024;
/** The call that asks is in the transcript when the hook is started, or a moment after: one not found for this long cannot be followed. */
const FIND_CALL_MS = 15e3;
/** The longest a question is held; the hook is given the same time by Claude Code (server/claudeHooks.ts). */
const HOLD_MS = 24 * 3600e3;

/** So many things may be asked at once, and each offer so many variants: the tool's own bounds, with room to spare. */
const ITEMS_MAX = 4;
const OPTIONS_MAX = 8;
const QUESTION_MAX = 1000;
const HEADER_MAX = 80;
const LABEL_MAX = 200;
const DESCRIPTION_MAX = 600;
/** An answer of the person's own words may be this long. */
const ANSWER_MAX = 2000;

/**
 * Whether something is a text that says something, and is no longer than it may be.
 * @param max the most characters it may have
 */
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max;

/**
 * What is asked, as it is held for whoever answers from elsewhere: every question with its variants.
 * @param input what the agent called AskUserQuestion with: whatever it wrote there, every field of it
 *        looked at where it is read
 * @returns null when it is not a question of the shape this program knows: such a
 *          one is left to the window
 */
function itemsOf(input: unknown): QuestionItem[]|null {
  if (!isRecord(input) || !Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > ITEMS_MAX) return null;
  const items: QuestionItem[] = [];
  for (const asked of input.questions) {
    if (!isRecord(asked) || !isText(asked.question, QUESTION_MAX) || !Array.isArray(asked.options) || asked.options.length < 1 || asked.options.length > OPTIONS_MAX) return null;
    const options: QuestionItem['options'] = [];
    for (const option of asked.options) {
      if (!isRecord(option) || !isText(option.label, LABEL_MAX)) return null;
      options.push({ label: option.label, description: isText(option.description, DESCRIPTION_MAX) ? option.description : null });
    }
    // (variants of one name could not be told apart by whoever chooses, nor by the agent that reads the choice)
    if (new Set(options.map(option => option.label)).size !== options.length) return null;
    items.push({ question: asked.question, header: isText(asked.header, HEADER_MAX) ? asked.header : null, multiSelect: asked.multiSelect === true, options });
  }
  // (the answers are told to the agent by the words of the questions: two questions of the same words would have one answer)
  if (new Set(items.map(item => item.question)).size !== items.length) return null;
  return items;
}

/**
 * The answers as they came from elsewhere, when they are answers to what was asked: one to each
 * question, a text of the person's choice (the name of a variant, several names, or words of their own).
 * @param items what was asked
 * @param given what came as the answers to it
 */
function answersTo(items: Array<{question: string}>, given: unknown): string[]|null {
  if (!Array.isArray(given) || given.length !== items.length) return null;
  return given.every(answer => isText(answer, ANSWER_MAX)) ? given.map(answer => answer.trim()) : null;
}

/**
 * What Claude Code is told when the question has its answer: the tool goes on with what was asked
 * and the answers to it, as it would with what the person chose in the window. Written in ASCII
 * alone: a shell that stands between this program and Claude Code (PowerShell) would otherwise read
 * the letters of the question in a code page of its own.
 * @param input what the agent called the tool with
 */
function decisionOf(input: Record<string, unknown>, items: Array<{question: string}>, answers: string[]) {
  const decision = {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(items.map((item, index) => [item.question, answers[index]])) } },
    },
  };
  return JSON.stringify(decision).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Follows the transcript of a session to tell when the turn has gone on past a question: it was
 * answered in the window (the tool's result is written), the person stopped the turn, or wrote
 * something else. Nothing but that tells an asker that its question waits for nobody any more.
 *
 * The call that asks is found by the words of its questions, among the last things written; what is
 * written after it by the agent or by the person means the turn has gone on. (While a question
 * waits, Claude Code writes nothing of either.) What is in the transcript when the asker is started
 * is the past of the session: the question it is started for cannot have been answered yet, so a
 * call of these words that the turn has gone past already is an earlier one (the agent asks the same
 * again), and the one to follow is still to be written.
 * @param transcript the transcript, as the event names it. (Another program names it: whether it is
 *        a name at all is looked at here, and what is none is followed nowhere.)
 * @param items what is asked
 * @returns `movedOn`: whether the question waits no more — or cannot be
 *          followed (its call has not shown in the transcript in time); null when there is no such file to follow
 */
function followerOf(transcript: unknown, items: Array<{question: string}>, { clock = Date.now, tailBytes = TAIL_BYTES, findMs = FIND_CALL_MS }: {clock?: () => number, tailBytes?: number, findMs?: number} = {}): {movedOn: () => boolean}|null {
  if (typeof transcript !== 'string' || !transcript) return null;
  const file = transcript;
  let offset: number;
  try {
    // (begun a byte early: where the end that is looked through begins with a line, the byte before it
    // is the end of another, and that line is read whole)
    offset = Math.max(0, fs.statSync(file).size - tailBytes - 1);
  } catch (err) {
    return null;
  }
  const asked = JSON.stringify(items.map(item => item.question));
  const since = clock();
  /** the bytes that were read and are no whole line yet (lines are cut where they end, never inside a letter) */
  let rest = Buffer.alloc(0);
  /** the first thing read may begin in the middle of a line: that line is not one to read */
  let midLine = offset > 0;
  /**
   * the call that asks, once it is found: its own name, and the name of the answer of the model it is
   * a part of (as Claude Code wrote them: they are only ever compared with what it wrote elsewhere)
   */
  let called: {id: unknown, message: unknown}|null = null;
  /** the turn has gone on past the call */
  let past = false;
  /** the transcript is not there any more: neither is its session */
  let lost = false;

  /** Whether a block of a message is a call that asks these very questions. */
  const asksThese = (block: unknown) => isRecord(block) && block.type === 'tool_use' && block.name === 'AskUserQuestion' && isRecord(block.input) && Array.isArray(block.input.questions)
    && JSON.stringify(block.input.questions.map((item: unknown) => (isRecord(item) ? item.question : undefined))) === asked;
  /**
   * The call that asks these very questions, if an entry of the transcript holds it. (The parts of an
   * entry are, like the entry, whatever Claude Code wrote: of no known type, and looked at as they are read.)
   */
  const callIn = (entry: Entry) => (entry.type === 'assistant' && isRecord(entry.message) && Array.isArray(entry.message.content)
    ? entry.message.content.find(asksThese)
    : undefined);
  /**
   * Whether an entry written after the call means that the turn has gone on past the question. The
   * model's own answer goes on being written after the call (other calls it made with it), and the
   * results of those other calls come while the question waits: neither is that.
   * @param call the call that asks
   */
  function isPast(entry: Entry, call: {id: unknown, message: unknown}): boolean {
    if (entry.isMeta === true || entry.isSidechain === true || !entry.message) return false;
    // (a message that is no record has nothing to be asked for: no id, no content)
    const message: Record<string, unknown> = isRecord(entry.message) ? entry.message : {};
    if (entry.type === 'assistant') return message.id !== call.message;
    if (entry.type !== 'user') return false;
    const results = Array.isArray(message.content) ? message.content.filter(block => isRecord(block) && block.type === 'tool_result') : [];
    // (the result of this very call, or no result at all: the person wrote something, or stopped the turn)
    return results.length === 0 || results.some(result => result.tool_use_id === call.id);
  }

  /** Reads what was written since the last look, as far as the last whole line. */
  function read() {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch (err) {
      lost = true;
      return;
    }
    if (size < offset) {
      // (written anew: what was there is not looked for any more)
      offset = size;
      rest = Buffer.alloc(0);
      midLine = false;
    }
    if (size === offset) return;
    const buffer = Buffer.alloc(size - offset);
    let got = 0;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        got = fs.readSync(fd, buffer, 0, buffer.length, offset);
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      return; // (busy for a moment: read at the next look)
    }
    offset += got;
    const bytes = Buffer.concat([rest, buffer.subarray(0, got)]);
    const end = bytes.lastIndexOf(0x0a);
    if (end < 0) {
      rest = bytes;
      return;
    }
    rest = Buffer.from(bytes.subarray(end + 1));
    let whole = bytes.subarray(0, end);
    if (midLine) {
      const first = whole.indexOf(0x0a);
      whole = first < 0 ? Buffer.alloc(0) : whole.subarray(first + 1);
      midLine = false;
    }
    for (const line of whole.toString('utf8').split('\n')) {
      if (!line.includes('"assistant"') && !line.includes('"user"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (err) {
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      // (the same questions asked again later in the session: it is the last such call that is followed)
      const call = callIn(entry);
      if (call) {
        called = { id: call.id, message: entry.message.id };
        past = false;
      } else if (called && isPast(entry, called)) {
        past = true;
      }
    }
  }

  read();
  // (the past of the session: see above)
  if (past) {
    called = null;
    past = false;
  }

  return {
    movedOn() {
      if (!past && !lost) read();
      return past || lost || (!called && clock() - since >= findMs);
    },
  };
}

/**
 * Holds a question until it is answered from elsewhere, or there is nobody to hold it for.
 * @param options.session the session Claude Code started this asker in
 * @param options.claude the process of that session, where Claude Code names it
 * @param options.items what is asked (`itemsOf`)
 * @param options.pid this asker's own process
 * @param options.movedOn whether the question waits for nobody any more: it was answered in the
 *        window, or the turn was stopped (`followerOf`)
 * @returns the answers; null when it leaves without any
 */
async function hold({ box, session, claude, items, pid = process.pid, clock = Date.now, isAlive = alive, lookMs = LOOK_MS, holdMs = HOLD_MS, movedOn = () => false }: {
  box: ReturnType<typeof letterboxAt>;
  session: string;
  claude: number|null;
  items: QuestionItem[];
  pid?: number;
  clock?: () => number;
  isAlive?: (pid: number) => boolean;
  lookMs?: number;
  holdMs?: number;
  movedOn?: () => boolean;
}): Promise<string[]|null> {
  if (!box.names(session) || !box.isOpen()) return null;
  const key = box.ask(session, { pid, claude, items });
  const since = clock();
  for (;;) {
    // another question has come to this session: it is the one that is held there now
    if (!box.asking(session, key)) return null;
    // (looked at before an answer is taken: one that came after the window had answered is no answer to anything)
    if (movedOn()) {
      box.unask(session, key);
      return null;
    }
    const given = box.answered(session, key);
    const answers = given ? answersTo(items, given.answers) : null;
    // (taken as a letter is: of this asker and the collector that withdraws an answer nobody took, one gets it)
    if (given && answers && box.takeAnswer(session, given.id)) {
      box.unask(session, key);
      return answers;
    }
    if (!box.isOpen() || (claude !== null && !isAlive(claude)) || clock() - since >= holdMs) {
      box.unask(session, key);
      return null;
    }
    await new Promise(resolve => setTimeout(resolve, lookMs));
  }
}

/**
 * Holds the question a hook was told of, when it is one to hold.
 * @param told what Claude Code told the hook (server/waiter.ts `readInput`): the session, its
 *        transcript, the tool and what it was called with — each looked at before it is used
 * @param where where the box is, and what Claude Code says of the session in the environment
 * @returns what Claude Code is told when the question has its answer (`decisionOf`); null when there
 *          is nothing to tell it
 */
async function answerFor(told: Record<string, unknown>|null, { lettersDir, env }: {lettersDir: string, env: Record<string, string|undefined>}): Promise<string|null> {
  if (!told || told.tool_name !== 'AskUserQuestion' || !isRecord(told.tool_input) || typeof told.session_id !== 'string') return null;
  const items = itemsOf(told.tool_input);
  if (!items || !HOSTS.has(env.CLAUDE_CODE_ENTRYPOINT)) return null;
  // (a question whose session cannot be followed is not held: nothing would tell when it is answered in the window)
  const follower = followerOf(told.transcript_path, items);
  if (!follower) return null;
  const claude = Number(env.CLAUDE_PID);
  const answers = await hold({ box: letterboxAt(lettersDir), session: told.session_id, claude: Number.isSafeInteger(claude) && claude > 0 ? claude : null, items, movedOn: follower.movedOn });
  return answers ? decisionOf(told.tool_input, items, answers) : null;
}

/**
 * The asker as a program: started by Claude Code with what it tells hooks on stdin.
 * @param options where the box is
 */
async function main({ lettersDir, env = process.env }: {lettersDir: string, env?: Record<string, string|undefined>}) {
  let said: string|null = null;
  try {
    said = await answerFor(await readInput(process.stdin), { lettersDir, env });
  } catch (err) {
    said = null;
  }
  if (said === null) process.exit(0);
  // (the answer must be out before the process is)
  process.stdout.write(said, () => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
}

export { main, hold, followerOf, itemsOf, answersTo, decisionOf, HOLD_MS };
