/**
 * The post of the relay: the letters people write to their agents in Telegram, on their way to the
 * computers the agents are on. A computer's collector asks for its letters (server/mailroom.ts) and
 * tells what became of each; the person who wrote is told in turn (relay/bot.ts).
 *
 * A letter is kept until its computer has told its outcome, and is named to that computer with every
 * answer until then (the computer says which letters it has): so it gets there once, whatever the
 * network does in between. Held in memory only: a relay that is started anew has no letters, and
 * whoever wrote one that was still on its way hears nothing of it and writes again.
 */

import crypto from 'crypto';
import { isRecord, isOneOf } from '../server/record.ts';
import type { LetterFate, LetterOutcome, QuestionAnswer, WireLetter } from '../types/wire.ts';

/** A request for letters is held this long when there are none: the collector then asks again. */
const HOLD_MS = 25e3;
/**
 * A letter whose computer says nothing of it for this long is lost. A little longer than a computer
 * keeps a letter for its agent (server/mailroom.ts): its own word on the letter comes first.
 */
const KEEP_MS = 65 * 60e3;
/** So many letters of one person may be on their way at once. */
const PENDING_MAX = 12;
/** What a computer says of a letter when it is done with it. */
const FINAL: Set<LetterOutcome> = new Set(['taken', 'nobody', 'expired']);

const listOf = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);

/** A letter of a person, while it is on its way to the computer of its agent. */
export interface Letter {
  id: string;
  /** the computer the agent is on */
  machine: string;
  /** the session it is for */
  agent: string;
  /** what that agent is called to the person */
  name: string;
  text: string;
  /** with it, this is the answer to a question the agent holds, and no letter for it to read */
  question: QuestionAnswer|null;
  at: number;
  /** the person was told that it waits for its agent */
  saidWaiting: boolean;
}

/**
 * @param deps.outcome
 *        told what became of a letter: `waiting` once at most and not as the last word, each of the others as the last
 */
function createPost({ outcome, clock = Date.now, holdMs = HOLD_MS, keepMs = KEEP_MS }: {
  outcome: (userId: string, letter: Letter, outcome: LetterFate) => void;
  clock?: () => number;
  holdMs?: number;
  keepMs?: number;
}) {
  /** userId -> the letters of that person that are on their way, by their names */
  const letters: Map<string, Map<string, Letter>> = new Map();
  /** "userId/machine" -> the request of that computer that waits for letters: { answer, have } */
  const held: Map<string, {have: Set<string>, answer: (list: WireLetter[]) => void}> = new Map();

  const keyOf = (userId: string, machine: string) => `${userId}/${machine}`;

  /** The letters of a person for one of their computers that the computer does not say it has. */
  function forMachine(userId: string, machine: string, have: Set<string>): WireLetter[] {
    const mine = letters.get(userId);
    if (!mine) return [];
    return [...mine.values()]
      .filter(letter => letter.machine === machine && !have.has(letter.id))
      .map(({ id, agent, text, question }) => ({ id, agent, text, ...(question ? { question } : {}) }));
  }

  /**
   * What a computer tells of the letters it was given.
   * @param done what it sent as `done`, as it came (nothing of it is trusted: every item is looked at before it is taken)
   */
  function settle(userId: string, done: unknown[]) {
    const mine = letters.get(userId);
    if (!mine) return;
    for (const item of done) {
      if (!isRecord(item) || typeof item.id !== 'string') continue;
      const letter = mine.get(item.id);
      if (!letter) continue;
      if (item.outcome === 'waiting') {
        if (letter.saidWaiting) continue;
        letter.saidWaiting = true;
        outcome(userId, letter, 'waiting');
      } else if (isOneOf(FINAL, item.outcome)) {
        mine.delete(letter.id);
        outcome(userId, letter, item.outcome);
      }
    }
    if (!mine.size) letters.delete(userId);
  }

  return {
    /**
     * Takes a letter of a person for an agent on one of their computers.
     * @param machine the computer the agent is on
     * @param written the agent, what it
     *        is called to the person, and the letter. With `question` it is no letter for the agent to read, but the
     *        person's answer to a question the agent holds for them (relay/bot.ts): the key of that question, and an
     *        answer to each thing asked; `text` is then those answers in words, for what the person is told of it
     * @returns the letter; null when too many letters of that person are on their way already
     */
    send(userId: string, machine: string, { agent, name, text, question = null }: {agent: string, name: string, text: string, question?: QuestionAnswer|null}): Letter|null {
      let mine = letters.get(userId);
      if (!mine) {
        mine = new Map();
        letters.set(userId, mine);
      }
      if (mine.size >= PENDING_MAX) return null;
      const letter = { id: crypto.randomBytes(9).toString('base64url'), machine, agent, name, text, question, at: clock(), saidWaiting: false };
      mine.set(letter.id, letter);
      // the computer may be waiting for exactly this
      const waiting = held.get(keyOf(userId, machine));
      if (waiting) waiting.answer(forMachine(userId, machine, waiting.have));
      return letter;
    },

    /**
     * A computer asks for its letters, and tells what became of those it was given.
     * @param said `have`: the letters it holds (their names);
     *        `done`: [{ id, outcome }]; `wait`: when there is nothing for it, the answer may wait until there is
     */
    ask(userId: string, machine: string, { wait = false, have, done }: {wait?: boolean, have?: unknown, done?: unknown} = {}): Promise<WireLetter[]> {
      settle(userId, listOf(done, 50));
      const holds = new Set(listOf(have, 50).filter(id => typeof id === 'string'));
      const ready = forMachine(userId, machine, holds);
      if (ready.length || !wait) return Promise.resolve(ready);
      return new Promise(resolve => {
        const key = keyOf(userId, machine);
        // one request waits for a computer: an older one of the same computer is answered with nothing
        const earlier = held.get(key);
        if (earlier) earlier.answer([]);
        const waiting = {
          have: holds,
          answer(list: WireLetter[]) {
            clearTimeout(timer);
            if (held.get(key) === waiting) held.delete(key);
            resolve(list);
          },
        };
        const timer = setTimeout(() => waiting.answer([]), holdMs);
        held.set(key, waiting);
      });
    },

    /** The letters whose computers have said nothing of them for too long are lost: their writers are told. */
    sweep(now: number) {
      for (const [userId, mine] of letters) {
        for (const letter of [...mine.values()]) {
          if (now - letter.at < keepMs) continue;
          mine.delete(letter.id);
          outcome(userId, letter, 'lost');
        }
        if (!mine.size) letters.delete(userId);
      }
    },

    /** The person is gone: so are their letters, and nobody is told of them. */
    forget(userId: string) {
      letters.delete(userId);
    },

    /** Answers every request that waits, with nothing: the relay stops. */
    stop() {
      for (const waiting of [...held.values()]) waiting.answer([]);
    },
  };
}

export { createPost };
