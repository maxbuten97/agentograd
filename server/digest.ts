/**
 * The gist of what an agent wrote at the end of its turn: a few sentences of plain text, for a
 * notification.
 *
 * No model is asked to sum anything up, and nothing is sent anywhere to make it. An agent's report
 * opens with what was done, and details follow; so the gist is the opening of the report, taken
 * whole sentence by whole sentence and freed of its markup. (Where the agent itself wrote a recap of
 * two or three sentences — the Claude desktop app has it do so at the end of every turn — the recap
 * is what is given here instead of the report: see server/sessionState.ts.)
 */

import { cutAt } from './text.ts';

/** As much as is read at a glance. */
const DIGEST_MAX = 400;
/** An opening shorter than this ("Готово.") says too little by itself: what follows it is added. */
const SAYS_ENOUGH = 80;
/** A gist is a few lines, however short they are. */
const MAX_LINES = 6;
/** More of a report than this is not looked at: the gist is in its beginning. */
const READ_MAX = 6000;

const FENCE = /^(?:```|~~~)/;
/** A line that is markup and no text: a rule, a row of a table. */
const NO_TEXT = /^(?:[-*_=]{3,}|\|.*|:?-{3,}:?(?:\s*\|.*)?)$/;
/**
 * A heading: "## What was done", or a line that is nothing but bold and no sentence
 * ("**What was done**", "**Tests:**"). It names what follows, and is not part of the gist.
 */
const HEADING = /^(?:#{1,6}\s.*|\*\*[^*]*[^*.!?…]\*\*:?|__[^_]*[^_.!?…]__:?)$/;
const LIST_ITEM = /^(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/;
/** Where one sentence ends and the next begins: after its full stop, before a capital, a figure or an opening mark. */
const BETWEEN_SENTENCES = /(?<=[.!?…])\s+(?=[A-ZА-ЯЁ0-9«"'([•✓✅⚠❗])/;

/** The text of one line of markdown without its marks: what would be read, not what was typed. */
function unmarked(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // an image: its caption
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // a link: its words
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '') // a tag
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    // (single marks only around words: a_b_c and 2 * 3 * 4 are left as they are)
    .replace(/(^|[\s(«"])\*([^\s*][^*]*?)\*(?=$|[\s.,;:!?)»"])/g, '$1$2')
    .replace(/(^|[\s(«"])_([^\s_][^_]*?)_(?=$|[\s.,;:!?)»"])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A piece of a report that can be taken or left whole: a sentence of running text, or an item of a list. */
type Piece = {text: string, item: boolean};

/**
 * A report as the paragraphs it is made of, each a list of the pieces that can be taken or left
 * whole: the sentences of running text, the items of a list. Code, tables and headings are left out.
 */
function paragraphsOf(report: string): Piece[][] {
  const paragraphs: Piece[][] = [];
  /** the pieces of the paragraph that is open, and its running text that is not cut into sentences yet */
  let pieces: Piece[] = [];
  let running = '';
  let fenced = false;
  const cut = () => {
    for (const sentence of running.split(BETWEEN_SENTENCES)) if (sentence) pieces.push({ text: sentence, item: false });
    running = '';
  };
  const close = () => {
    cut();
    if (pieces.length) paragraphs.push(pieces);
    pieces = [];
  };
  for (const raw of report.replace(/\r\n?/g, '\n').split('\n')) {
    // (a quotation is read as what it quotes)
    const line = raw.trim().replace(/^(?:>\s*)+/, '');
    if (FENCE.test(line)) {
      fenced = !fenced;
      close();
      continue;
    }
    if (fenced) continue;
    if (!line || NO_TEXT.test(line) || HEADING.test(line)) {
      close();
      continue;
    }
    const item = LIST_ITEM.exec(line);
    const text = unmarked(item ? item[1] : line);
    if (!text) continue;
    if (item) {
      cut();
      pieces.push({ text, item: true });
    } else if (!running && pieces.length && pieces.at(-1)!.item) {
      // a line under an item of a list goes on with that item
      pieces.at(-1)!.text += ` ${text}`;
    } else {
      running = running ? `${running} ${text}` : text;
    }
  }
  close();
  return paragraphs;
}

/** The beginning of a piece that is too long to be taken whole, cut between two words. */
function shortened(text: string, max: number): string {
  const room = cutAt(text, max - 1);
  const atWord = room.replace(/\s+\S*$/, '');
  return `${(atWord.length >= max / 2 ? atWord : room).replace(/[\s.,;:—–-]+$/, '')}…`;
}

/**
 * @param report what the agent wrote: markdown, or plain text
 * @param max the most characters the gist may have
 * @returns a few sentences or list items: a paragraph to a line, an item of a list
 *          to a line; null when the report has no text to give the gist of
 */
function digestOf(report: unknown, max: number = DIGEST_MAX): string|null {
  if (typeof report !== 'string') return null;
  const lines: string[] = [];
  // (half a character left over by whoever cut the text before is no character)
  const whole = report.slice(0, READ_MAX).toWellFormed();
  /** Takes a piece, on a line of its own or after the last one, if the gist has room for it. */
  const take = (text: string, onNewLine: boolean) => {
    const with_ = onNewLine || !lines.length ? [...lines, text] : [...lines.slice(0, -1), `${lines.at(-1)} ${text}`];
    if (with_.length > MAX_LINES || with_.join('\n').length > max) return false;
    lines.splice(0, lines.length, ...with_);
    return true;
  };
  reading: for (const paragraph of paragraphsOf(whole)) {
    // the opening says enough: the details under it are not the gist
    if (lines.join('\n').length >= SAYS_ENOUGH) break;
    let opens = true;
    for (const piece of paragraph) {
      const text = piece.item ? `• ${piece.text}` : piece.text;
      if (!take(text, opens || piece.item)) {
        // (a first piece too long by itself is given as far as it goes; after others, the gist ends before it)
        if (!lines.length) lines.push(shortened(text, max));
        break reading;
      }
      opens = false;
    }
  }
  const gist = lines.join('\n');
  // marks and nothing else (a row of dots, a lone dash) tell nothing
  return /[\p{L}\p{N}]/u.test(gist) ? gist : null;
}

export { digestOf, DIGEST_MAX };
