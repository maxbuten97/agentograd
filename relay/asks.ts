/**
 * The questions agents put to their people through the bot. An agent asks with variants to choose
 * from (and several things at once, sometimes); its computer holds the question for Telegram
 * (server/asker.ts) while the window of the session shows it too, and the first answer is the
 * answer. Here is what the bot has to remember of such a question while it is open: what was chosen
 * so far, and which of its messages shows which part of it.
 *
 * An answer is, to each thing asked, the name of the variant chosen, the names of several (where
 * several may be chosen), or words of the person's own.
 *
 * Held in memory only. A relay that is started anew has none; the notifier has then forgotten what
 * it announced as well, and announces the questions that still wait again.
 */

import crypto from 'crypto';
import type { QuestionItem } from '../types/facts.ts';

/** A question nobody has answered for this long is not waited for any more (its asker holds it no longer: server/asker.ts). */
const KEEP_MS = 24 * 3600e3;
/** So many questions are remembered at once: the oldest go first. */
const OPEN_MAX = 200;
/** An answer of the person's own words may be this long (server/asker.ts takes no longer one). */
const OWN_MAX = 2000;

export interface Ask {
  /** what the buttons of the question name it by */
  short: string;
  userId: string;
  /** the session that asks */
  agent: string;
  /** what its computer knows the question by */
  key: string;
  /** what the agent is called to the person */
  name: string;
  /** the things asked, each with its variants */
  items: QuestionItem[];
  /** the answer to each thing asked, as far as given */
  answers: (string|null)[];
  /** the variants marked so far, where several may be chosen */
  picked: Set<number>[];
  /** message of the bot -> the thing asked it shows */
  messages: Map<number, number>;
  at: number;
}

function createAsks({ clock = Date.now, keepMs = KEEP_MS }: {clock?: () => number, keepMs?: number} = {}) {
  const open: Map<string, Ask> = new Map();
  const fresh = (ask: Ask) => clock() - ask.at < keepMs;

  return {
    /**
     * A question is put to a person. The same question put again (the relay's notifier has forgotten
     * that it was announced) takes the place of what was open of it.
     */
    put(userId: string, { agent, key, name, items }: Pick<Ask, 'agent'|'key'|'name'|'items'>): Ask {
      for (const ask of [...open.values()]) if (!fresh(ask) || (ask.userId === userId && ask.agent === agent && ask.key === key)) open.delete(ask.short);
      // (as many as there may be: so there is a first, the oldest)
      while (open.size >= OPEN_MAX) open.delete(open.keys().next().value!);
      const ask: Ask = {
        short: crypto.randomBytes(6).toString('base64url'), userId, agent, key, name, items,
        answers: items.map(() => null), picked: items.map(() => new Set()), messages: new Map(), at: clock(),
      };
      open.set(ask.short, ask);
      return ask;
    },

    /** @returns the open question of this person that a button names */
    of(userId: string, short: string): Ask|null {
      const ask = open.get(short);
      if (!ask || ask.userId !== userId) return null;
      if (fresh(ask)) return ask;
      open.delete(short);
      return null;
    },

    /** A message of the bot shows a part of a question: whoever answers that message answers that part. */
    shown(ask: Ask, messageId: number, item: number) {
      if (this.isOpen(ask) && Number.isSafeInteger(messageId)) ask.messages.set(messageId, item);
    },

    /** @returns the part of an open question a message of the bot shows */
    byMessage(userId: string, messageId: number): {ask: Ask, item: number}|null {
      for (const ask of open.values()) {
        // (`has`: so there is a part to `get`)
        if (ask.userId === userId && ask.messages.has(messageId) && fresh(ask)) return { ask, item: ask.messages.get(messageId)! };
      }
      return null;
    },

    /** @returns the open question of this person that the computer of an agent knows by this key */
    held(userId: string, agent: string, key: string): Ask|null {
      for (const ask of open.values()) if (ask.userId === userId && ask.agent === agent && ask.key === key) return ask;
      return null;
    },

    /** Whether a question is open still (one that was closed is not to be shown, nor answered). */
    isOpen: (ask: Ask) => open.get(ask.short) === ask,

    /** The question is answered, or given up: it is open no more. */
    close(ask: Ask) {
      open.delete(ask.short);
    },

    forget(userId: string) {
      for (const ask of [...open.values()]) if (ask.userId === userId) open.delete(ask.short);
    },
  };
}

const partOf = (ask: Ask, item: number) => (Number.isSafeInteger(item) && item >= 0 && item < ask.items.length ? ask.items[item] : null);

/**
 * A variant is chosen where one may be: that is the answer to that part.
 * @returns whether it was a variant of a part that takes one
 */
function choose(ask: Ask, item: number, option: number): boolean {
  const part = partOf(ask, item);
  if (!part || part.multiSelect || !part.options[option]) return false;
  ask.answers[item] = part.options[option].label;
  return true;
}

/**
 * A variant is marked, or unmarked, where several may be chosen.
 * @returns whether it was a variant of such a part (one that is not answered yet)
 */
function toggle(ask: Ask, item: number, option: number): boolean {
  const part = partOf(ask, item);
  if (!part || !part.multiSelect || !part.options[option] || ask.answers[item] !== null) return false;
  if (!ask.picked[item].delete(option)) ask.picked[item].add(option);
  return true;
}

/**
 * The marking is done: the variants marked, in the order they were offered, are the answer.
 * @returns whether something was marked (nothing marked is no answer)
 */
function settle(ask: Ask, item: number): boolean {
  const part = partOf(ask, item);
  if (!part || !part.multiSelect || !ask.picked[item].size) return false;
  ask.answers[item] = part.options.filter((option, index) => ask.picked[item].has(index)).map(option => option.label).join(', ');
  return true;
}

/**
 * The person answers a part in words of their own.
 * @returns whether those are words that can be an answer
 */
function own(ask: Ask, item: number, text: unknown): boolean {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!partOf(ask, item) || !words || words.length > OWN_MAX) return false;
  ask.answers[item] = words;
  return true;
}

/** A question every part of which has its answer. */
type Answered = Omit<Ask, 'answers'> & {answers: string[]};

/** Whether every part of the question has its answer. */
const complete = (ask: Ask): ask is Answered => ask.answers.every(answer => answer !== null);

export { createAsks, choose, toggle, settle, own, complete, OWN_MAX };
