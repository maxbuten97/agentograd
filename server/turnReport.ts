/**
 * What a turn has to tell of itself when it is done: the gist of what the agent wrote at its end.
 *
 * Of its own recap of the turn, where it made one and did no more work after it (the Claude desktop
 * app has an agent sum every turn up in two or three sentences); otherwise of its last words. A
 * turn that was stopped or broke off reports nothing. What the gist of a text is, is said in
 * server/digest.ts; which text of a turn it is the gist of, here.
 *
 * The notes of a turn are never changed in place: every function gives new ones, so whoever keeps
 * the notes of an earlier moment (server/sessionState.ts does, over a compaction) keeps them as they were.
 */

import { recapOf } from './toolCatalog.ts';
import { digestOf } from './digest.ts';
import { cutAt } from './text.ts';
import type { Input } from './toolCatalog.ts';

/** As much of an agent's last words as is kept to give the gist of: the gist is in their beginning. */
const WORDS_MAX = 6000;

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

/**
 * Something the agent wrote, and the message of the transcript it is from (the id of that message;
 * null where the transcript names none).
 */
type Said = {text: string, message: string|null};

/** The notes of a turn: what each of them is, is said at `noReport`. */
export interface Notes {
  recap: Said|null;
  words: Said|null;
  report: string|null;
  answer: string|null;
}

/**
 * The notes of a turn that has said nothing yet.
 *   `recap`   the agent's own summary of the turn, dropped when it goes on to do more work;
 *   `words`   the text of the message that ended the turn last; each with the message it is from;
 *   `report`  the gist of the turn that is over; null while one runs, and when it left no text;
 *   `answer`  the last words of the turn that is over, whole (as far as they are kept): what the agent
 *             answered whoever began the turn; null while one runs, and when it ended without words.
 */
const noReport = (): Notes => ({ recap: null, words: null, report: null, answer: null });

/**
 * What a message of the agent says of the turn as a whole.
 * @param told the notes of the turn so far (see noReport)
 * @param message the message of the entry, as the transcript has it
 * @param calls its tool calls: the blocks of it that call a tool
 * @param lastWords the message ends the turn
 * @param own what of the last words is the agent's own word: an agent
 *        that answers a letter may begin them with a quote of the letter (server/letterText.ts),
 *        which is the person's word. Taken off before the words are measured: what is kept of them
 *        is kept of the agent's own.
 * @returns the notes with this message heard
 */
function hear(told: Notes, message: Record<string, unknown>, calls: Array<{name?: unknown, input?: Input}>, lastWords: boolean, own: (words: string) => string = words => words): Notes {
  // (a message is written as several lines, one to a block: they are told to be of one message by its id)
  const from = text(message.id);
  const sameMessage = (part: Said|null) => part !== null && from !== null && part.message === from;
  const summedUp = calls.map(block => recapOf(String(block.name), block.input)).filter(Boolean).at(-1);
  let { recap, words } = told;
  if (summedUp) recap = { text: summedUp, message: from };
  // Work that goes on after the summing-up is not in the summing-up. (Calls made along with it,
  // in the same message, are: the agent ticks off its plan as it sums up.)
  else if (calls.length && !sameMessage(recap)) recap = null;
  if (lastWords) {
    const said = (Array.isArray(message.content) ? message.content : [])
      .filter(block => block && block.type === 'text' && typeof block.text === 'string' && block.text.trim())
      .map(block => block.text)
      .join('\n\n');
    if (said) {
      // (words of the same message: there are words)
      const heard = own(sameMessage(words) ? `${words!.text}\n\n${said}` : said);
      // (a message that is the quote and nothing more has said nothing: the turn ended without words)
      words = heard.trim() ? { text: cutAt(heard, WORDS_MAX), message: from } : null;
    }
  }
  return { ...told, recap, words };
}

/**
 * The turn is over.
 * @param told the notes of the turn
 * @param completed it ran to its end (it was not stopped, and did not break off)
 * @returns the notes with the gist of the turn (of its recap, or else of its last words),
 *          and with its last words as its answer
 */
function conclude(told: Notes, completed: boolean): Notes {
  const said = told.recap || told.words;
  return { ...told, report: completed && said ? digestOf(said.text) : null, answer: completed && told.words ? told.words.text : null };
}

export { noReport, hear, conclude };
