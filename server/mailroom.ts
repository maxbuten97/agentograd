/**
 * The mailroom of the collector: brings the letters people wrote to their agents from the relay to
 * the letterbox of this computer (server/letterbox.ts), and tells the relay what became of each.
 *
 *   POST <relay>/api/collector/letters
 *        { machine, wait, have: [id], done: [{ id, outcome }] }  ->  { letters: [{ id, agent, text }] }
 *
 * `have` names the letters that are in the box here, `done` those whose outcome is known. The relay
 * answers with the letters for this computer that are neither, and keeps every letter until it is
 * told its outcome. So a letter is handed to its agent once, whatever the network does in between,
 * and whichever of the two programs is started anew meanwhile. What becomes of a letter:
 *
 *   taken     a waiter has handed it to the agent;
 *   waiting   not yet: the agent is in the middle of a turn, and gets it when the turn ends (said once);
 *   nobody    there is no session to hand it to: it is closed, or no waiter has come to it yet (it was
 *             open when letters were turned on, and has not ended a turn since);
 *   expired   the agent did not come free for as long as a letter is kept.
 *
 * The same way comes the person's answer to a question an agent holds for them (server/asker.ts): a
 * letter that carries `question: { key, answers }`. It is not for the agent to read: it is put beside
 * the question in the box, for the asker that holds it, and followed there like a letter. What becomes
 * of it is `taken` (the asker has it, and the agent goes on with it) or `nobody` (the question is not
 * held any more: the person answered in the window of the session first, or the session is gone).
 */

import { failureReason } from './fetchFailure.ts';
import { isRecord } from './record.ts';
import type { letterboxAt } from './letterbox.ts';
import type { LetterOutcome } from '../types/wire.ts';
import type { Fetch } from '../types/fetch.ts';

/** The relay holds a request for letters this long at most (relay/post.ts); a request that takes much longer has failed. */
const ASK_TIMEOUT_MS = 45e3;
const RETRY_MS = 5000;
/** How often the box is looked into for what became of the letters put there. */
const LOOK_MS = 400;
/** A letter nobody has taken for this long has an agent that is at work: the person is told that it waits. */
const WAITING_AFTER_MS = 4000;
/** A letter is kept for its agent this long. */
const KEEP_MS = 60 * 60e3;
/** The box is cleared of what sessions that are over have left this often. */
const SWEEP_MS = 10 * 60e3;
/** An asker looks for its answer several times a second: one that has not taken it for this long will not. */
const ANSWER_WAIT_MS = 15e3;
/** An answer is to so many questions at most, each of so many characters (server/asker.ts). */
const ANSWERS_MAX = 4;
const ANSWER_MAX = 2000;

const LETTER_ID = /^[A-Za-z0-9_-]{4,40}$/;
const TEXT_MAX = 8000;

/**
 * @param options.server the address of the relay
 * @param options.code the personal code the collector reports with
 * @param options.machine the name of this computer among the person's computers
 * @param options.pace other waits than the usual ones
 * @param options.say where it says that the relay cannot be reached, and that it can again
 */
function createMailroom({ server, code, machine, box, fetch = globalThis.fetch, clock = Date.now, pace = {}, say = line => console.error(line) }: {
  server: string;
  code: string;
  machine: string;
  box: ReturnType<typeof letterboxAt>;
  fetch?: Fetch;
  clock?: () => number;
  pace?: {retryMs?: number, lookMs?: number, waitingAfterMs?: number, keepMs?: number, answerWaitMs?: number};
  say?: (line: string) => void;
}) {
  const timing = { retryMs: RETRY_MS, lookMs: LOOK_MS, waitingAfterMs: WAITING_AFTER_MS, keepMs: KEEP_MS, answerWaitMs: ANSWER_WAIT_MS, ...pace };
  /** the letters that are in the box and have no outcome yet: id -> { session, at, saidWaiting } */
  const held: Map<string, {session: string, at: number, saidWaiting: boolean}> = new Map();
  /** the answers to questions that were put beside them and have no outcome yet: id -> { session, key, at } */
  const answering: Map<string, {session: string, key: string, at: number}> = new Map();
  /**
   * What became of letters, and the relay has not been told yet: { id, outcome, session }. The mark
   * of a letter that was taken stays in the box until the relay has heard of it: if this program is
   * started anew before that, the relay names the letter again, and the mark says it is not to be
   * handed over a second time.
   */
  let outcomes: Array<{id: string, outcome: LetterOutcome, session: string|null}> = [];
  let running = false;
  let reporting = false;
  /** no report is tried before this moment: the relay did not answer the last one */
  let reportAfter = 0;
  let reachable = true;
  const timers: NodeJS.Timeout[] = [];
  /** the request that waits for letters now: ended when the mailroom stops */
  let waiting: AbortController|null = null;

  /**
   * Asks the relay for letters, telling it which it has and what became of the others.
   * @param wait whether the answer may wait until there is a letter
   * @returns what the relay handed over as letters: each is looked at before it is taken (`accept`)
   */
  async function ask(wait: boolean): Promise<unknown[]> {
    const telling = outcomes.slice();
    const signals = [AbortSignal.timeout(ASK_TIMEOUT_MS)];
    if (wait) {
      waiting = new AbortController();
      signals.push(waiting.signal);
    }
    let response;
    try {
      response = await fetch(`${server}/api/collector/letters`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
        body: JSON.stringify({ machine, wait, have: [...held.keys(), ...answering.keys()], done: telling.map(({ id, outcome }) => ({ id, outcome })) }),
        signal: AbortSignal.any(signals),
      });
    } catch (err) {
      throw new Error(failureReason(err));
    }
    if (!response.ok) throw new Error(`сервер ответил ${response.status}`);
    const answer: unknown = await response.json();
    // told: these are the relay's to remember now, and nothing of them need stay in the box
    for (const { id, outcome, session } of telling) if (outcome !== 'waiting' && session) box.drop(session, id);
    outcomes = outcomes.filter(outcome => !telling.includes(outcome));
    return isRecord(answer) && Array.isArray(answer.letters) ? answer.letters : [];
  }

  /**
   * Takes a letter in: into the box, or straight to its outcome when there is nobody to take it.
   * @param letter what the relay handed over as one (`WireLetter` of types/wire.ts, when it is as it should be)
   */
  function accept(letter: unknown) {
    if (!isRecord(letter) || typeof letter.id !== 'string' || !LETTER_ID.test(letter.id)) return;
    const { id, agent: session, text } = letter;
    // (named again before its outcome has reached the relay: it is where it was)
    if (held.has(id) || answering.has(id) || outcomes.some(outcome => outcome.id === id && outcome.outcome !== 'waiting')) return;
    if (typeof session !== 'string' || !box.names(session)) {
      outcomes.push({ id, outcome: 'nobody', session: null });
      return;
    }
    // An answer to a question: put beside the question, when that very question is still held there.
    // (One this program put down before it was started anew is followed from where it is, like a letter.)
    if (letter.question !== undefined) {
      const { key, answers }: Record<string, unknown> = isRecord(letter.question) ? letter.question : {};
      const wellMade = typeof key === 'string' && Array.isArray(answers) && answers.length >= 1 && answers.length <= ANSWERS_MAX
        && answers.every(answer => typeof answer === 'string' && answer.trim() !== '' && answer.length <= ANSWER_MAX);
      if (!wellMade || (box.stateOf(session, id) === 'gone' && !box.answer(session, key, { id, answers }))) {
        outcomes.push({ id, outcome: 'nobody', session });
        return;
      }
      answering.set(id, { session, key, at: clock() });
      return;
    }
    // A letter this program put into the box before it was started anew is still there, waiting or
    // handed over already: it is followed from where it is, and not put down a second time.
    const state = box.stateOf(session, id);
    if (state === 'gone') {
      if (typeof text !== 'string' || !text.trim() || text.length > TEXT_MAX || !box.takes(session)) {
        outcomes.push({ id, outcome: 'nobody', session });
        return;
      }
      box.put(session, { id, text });
    }
    held.set(id, { session, at: clock(), saidWaiting: false });
  }

  /**
   * Takes back what nobody will take (a letter, or an answer to a question).
   * @returns whether it was taken after all, a moment before: then it is not lost, whatever it looked like
   */
  function wasTaken(session: string, id: string): boolean {
    return !box.withdraw(session, id) && box.stateOf(session, id) === 'taken';
  }

  /** Finds out what became of the letters in the box. */
  function look() {
    const now = clock();
    for (const [id, letter] of held) {
      const state = box.stateOf(letter.session, id);
      const age = now - letter.at;
      let outcome: LetterOutcome|null = null;
      if (state === 'taken') outcome = 'taken';
      // (gone: the box was cleared from under it; nobody to take: the session ended meanwhile)
      else if (state === 'gone' || !box.takes(letter.session)) outcome = 'nobody';
      else if (age >= timing.keepMs) outcome = 'expired';
      // a letter nobody will take is withdrawn at once, so that nobody takes it after it was said to be lost
      if (outcome && outcome !== 'taken' && wasTaken(letter.session, id)) outcome = 'taken';
      if (outcome) {
        held.delete(id);
        outcomes.push({ id, outcome, session: letter.session });
      } else if (!letter.saidWaiting && age >= timing.waitingAfterMs) {
        letter.saidWaiting = true;
        outcomes.push({ id, outcome: 'waiting', session: letter.session });
      }
    }
    for (const [id, answer] of answering) {
      const state = box.stateOf(answer.session, id);
      if (state === 'waiting') {
        const asked = box.asked(answer.session);
        // (its question is held still, and an asker looks for its answer several times a second: one
        // that has not taken it for this long will not)
        if (asked && asked.key === answer.key && now - answer.at < timing.answerWaitMs) continue;
      }
      // not taken: its question is held no more (answered in the window first, or the session is gone),
      // or nobody takes the answer — it is withdrawn, so that nobody does after it was said to be lost
      const taken = state === 'taken' || wasTaken(answer.session, id);
      answering.delete(id);
      outcomes.push({ id, outcome: taken ? 'taken' : 'nobody', session: answer.session });
    }
    if (outcomes.length && clock() >= reportAfter) report();
  }

  /** Tells the relay what it has not heard, now: the request that waits for letters may wait for long. */
  async function report() {
    if (reporting || !running) return;
    reporting = true;
    try {
      for (const letter of await ask(false)) accept(letter);
    } catch (err) {
      // (the outcomes stay to be told; the relay is asked again no sooner than it is for letters)
      reportAfter = clock() + timing.retryMs;
    } finally {
      reporting = false;
    }
  }

  async function loop() {
    while (running) {
      try {
        for (const letter of await ask(true)) accept(letter);
        if (!reachable) say('Сообщения агентам: сервер снова отвечает.');
        reachable = true;
      } catch (err) {
        if (!running) return;
        if (reachable) say(`Сообщения агентам: сервер не отвечает (${(err as Error).message}). Повторяю.`);
        reachable = false;
        await new Promise(resolve => { timers.push(setTimeout(resolve, timing.retryMs)); });
      }
    }
  }

  return {
    /** Begins to bring letters. (The box itself is opened and closed with the person's choice: server/letters.ts.) */
    start() {
      if (running) return;
      running = true;
      loop();
      timers.push(setInterval(look, timing.lookMs), setInterval(() => box.sweep(), SWEEP_MS));
    },
    stop() {
      running = false;
      for (const timer of timers) clearTimeout(timer);
      if (waiting) waiting.abort();
    },
    /** Whether a letter to this session would be taken now. */
    takes: (session: string) => box.takes(session),
    /** The question the agent of this session holds for its person now: { key, items }; null when none. */
    asked: (session: string) => box.asked(session),
  };
}

export { createMailroom };
