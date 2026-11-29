/**
 * The letterbox of this computer: a folder where the collector puts the letters people wrote to
 * their agents from Telegram, and where the waiters of the sessions (server/waiter.ts) take them
 * from. The two are different programs that know nothing of each other but this folder:
 *
 *   <root>/open                    the box takes letters: a collector with letters on is at work.
 *                                  Without it every waiter leaves, and none begins to wait.
 *   <root>/<session>/waiter.json   who waits for the letters of that session, written by the waiter:
 *                                  { token, pid, claude, handing }
 *   <root>/<session>/<id>.letter   a letter that waits to be taken: { id, text, at }
 *   <root>/<session>/<id>.taken    the mark that a waiter has handed that letter to its agent
 *
 * A session takes letters while somebody waits for them there: a waiter that is alive, or one that
 * has just handed a letter over and left (the turn the letter began ends with a new waiter).
 * A letter is taken by renaming it, so of two waiters that see it one gets it.
 *
 * The other way round goes a question: what an agent asks its person in the middle of a turn, with
 * variants to choose from. An asker (server/asker.ts) holds it here for whoever would answer it from
 * Telegram, and the collector puts their answer beside it:
 *
 *   <root>/<session>/question.json   the question that is held: { key, pid, claude, items, at }
 *   <root>/<session>/<id>.answer     an answer to it, by the name of the letter that brought it: { id, key, answers, at }
 *   <root>/<session>/<id>.taken      the mark of an answer the asker has taken (emptied), as of any letter
 *
 * A question is held while its asker is there: the asker leaves when the person has answered in the
 * window of the session, and a question whose asker is gone is no question any more. An answer is a
 * letter to the asker: taken by renaming, so of the asker that takes it and the collector that
 * withdraws one nobody took, one gets it; and that it was taken is known by its mark, not by its absence.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { whileBusy, replaceFile } from './files.ts';
import { isNumber, isWhole } from './record.ts';
import type { Question, QuestionItem } from '../types/facts.ts';

/** A letter as it lies in the box: named, with its text, and with whatever else its file says (when it was put there: `at`). */
type Lying = Record<string, unknown> & {id: string, text: string};

/** What a session is called: the name of its transcript, which is the name of a folder here. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
/** What a letter is called: the relay names it. */
const LETTER = /^[A-Za-z0-9_-]{4,40}$/;
/** What waits in the box to be taken: a letter to an agent (a waiter takes it), an answer to a question (its asker does). */
const WAITING_KINDS = ['letter', 'answer'];
/**
 * Where a waiter cannot tell whether its session is still there (Claude Code did not name its
 * process), a turn that a letter began is given this long to end: with its end comes the next
 * waiter. Where the process is known, the session takes letters for as long as it is there.
 */
const HANDING_MS = 60 * 60e3;
/**
 * A letter that has been in the box for this long is nobody's any more: the collector that put it
 * there gives a letter up long before (server/mailroom.ts), so it was left by one that is gone. It
 * is not handed over: an instruction of hours ago is not what the person wants done now.
 */
const LETTER_MAX_AGE_MS = 2 * 3600e3;

/** Whether a process of this computer is there. */
function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // (a process that may not be signalled is a process that is there)
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * What a file says, when it is there and whole.
 * @returns a record, as it was parsed: whatever a program wrote there (a waiter, an asker, a collector;
 *          or anybody else). Every field is looked at where it is read;
 *          null when there is no such file, or it holds no record
 */
function readJson(file: string): Record<string, unknown>|null {
  let raw;
  try {
    raw = whileBusy(() => fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

/** @param root the folder of the box */
function letterboxAt(root: string, { clock = Date.now, isAlive = alive }: {clock?: () => number, isAlive?: (pid: number) => boolean} = {}) {
  const openMark = path.join(root, 'open');

  /** The folder of a session; a name that is none is refused before it becomes a path. */
  function dirOf(session: unknown): string {
    if (typeof session !== 'string' || !SESSION.test(session)) throw new RangeError(`"${session}" is no name of a session`);
    return path.join(root, session);
  }
  function fileOf(session: unknown, id: unknown, kind: string): string {
    if (typeof id !== 'string' || !LETTER.test(id)) throw new RangeError(`"${id}" is no name of a letter`);
    return path.join(dirOf(session), `${id}.${kind}`);
  }
  const presenceOf = (session: string) => path.join(dirOf(session), 'waiter.json');
  const questionOf = (session: string) => path.join(dirOf(session), 'question.json');
  /** Whether what a file names as a process is there: a file may name anything, and what is no number of a process is none. */
  const lives = (pid: unknown) => isWhole(pid) && isAlive(pid);

  /**
   * Whoever a letter of this kind is for takes it, by renaming it: of several that try (and of them and
   * the collector that withdraws it), one succeeds.
   * @returns whether it is the taker's now
   */
  function takeAs(session: string, id: string, kind: string): boolean {
    try {
      fs.renameSync(fileOf(session, id, kind), fileOf(session, id, 'taken'));
    } catch (err) {
      return false; // somebody else has it, or it was withdrawn
    }
    // The mark says that it was handed over; what it said has no business staying on the disk.
    // (It is the taker's by now, whether or not the mark could be emptied.)
    try {
      fs.writeFileSync(fileOf(session, id, 'taken'), '');
    } catch (err) {
      // it goes with the mark, when the collector has told the relay of it
    }
    return true;
  }

  /** The question held in a session, as its file says it, while whoever holds it is there; null when nobody does. */
  function heldIn(session: string): Question|null {
    const held = readJson(questionOf(session));
    if (!held || typeof held.key !== 'string' || !Array.isArray(held.items)) return null;
    // (the asker is gone, or the session it asked in: nobody would take the answer)
    if (!lives(held.pid) || (isWhole(held.claude) && !isAlive(held.claude))) return null;
    // (what is asked is read from the file as it is: the asker has seen to its shape, `itemsOf` of server/asker.ts)
    return { key: held.key, items: held.items };
  }

  return {
    root,

    /** Whether this is a name a session can have: a letter for anything else has nobody to go to. */
    names: (session: unknown) => typeof session === 'string' && SESSION.test(session),

    // ---- the box as a whole (the collector's) ---------------------------------------------------

    /** Letters are taken on this computer from now on. */
    open() {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      fs.writeFileSync(openMark, '');
    },
    /** Letters are taken no more: the waiters leave. */
    close() {
      fs.rmSync(openMark, { force: true });
    },
    isOpen: () => fs.existsSync(openMark),

    // ---- who waits (the waiter's) ---------------------------------------------------------------

    /**
     * A waiter begins to wait for the letters of a session. Whoever waited there before is waiting no
     * more: it finds the token of another in its place, and leaves.
     * @param who the waiter's process, and the process of its session where that is known
     * @returns the token that says "it is still me"
     */
    attend(session: string, { pid, claude }: {pid: number, claude: number|null}): string {
      const token = crypto.randomBytes(9).toString('base64url');
      fs.mkdirSync(dirOf(session), { recursive: true, mode: 0o700 });
      replaceFile(presenceOf(session), JSON.stringify({ token, pid, claude: Number.isSafeInteger(claude) ? claude : null, handing: null }));
      return token;
    },
    /** Whether the waiter with this token is still the one that waits there. */
    attending(session: string, token: string) {
      const who = readJson(presenceOf(session));
      return Boolean(who && who.token === token);
    },
    /** The waiter has handed a letter to its agent and leaves: the next waiter comes when the turn ends. */
    handing(session: string, token: string) {
      const who = readJson(presenceOf(session));
      if (who && who.token === token) replaceFile(presenceOf(session), JSON.stringify({ ...who, handing: clock() }));
    },
    /** The waiter leaves and nobody comes after it: its session has ended. */
    leave(session: string, token: string) {
      const who = readJson(presenceOf(session));
      if (who && who.token === token) fs.rmSync(presenceOf(session), { force: true });
    },

    /**
     * Whether a letter to this session would be taken: somebody waits for it there now, or a waiter
     * has just handed a letter over (then the next one is expected with the end of that turn).
     */
    takes(session: string): boolean {
      // (a box that is closed takes no letter, whoever is still in it)
      if (!this.names(session) || !this.isOpen()) return false;
      const who = readJson(presenceOf(session));
      if (!who) return false;
      // (where the waiter knows the process of its session: no session, nobody to hand a letter to)
      if (who.claude !== null && !lives(who.claude)) return false;
      // a letter was handed over: the next waiter comes when that turn ends, however long it takes
      if (isNumber(who.handing)) return who.claude !== null || clock() - who.handing < HANDING_MS;
      return lives(who.pid);
    },

    // ---- the letters ----------------------------------------------------------------------------

    /** The collector puts a letter down for a session. */
    put(session: string, { id, text }: {id: string, text: string}) {
      // (both names are looked at before anything is made of them)
      const file = fileOf(session, id, 'letter');
      fs.mkdirSync(dirOf(session), { recursive: true, mode: 0o700 });
      replaceFile(file, JSON.stringify({ id, text, at: clock() }));
    },

    /**
     * @returns the letters that wait for a session, oldest first.
     *          One that was left there too long ago is no letter any more, and is taken away.
     */
    waiting(session: string): Array<{id: string, text: string}> {
      let names;
      try {
        names = fs.readdirSync(dirOf(session));
      } catch (err) {
        return [];
      }
      const now = clock();
      return names
        .filter(name => name.endsWith('.letter'))
        .map(name => readJson(path.join(dirOf(session), name)))
        .filter((letter): letter is Lying => letter !== null && typeof letter.id === 'string' && LETTER.test(letter.id) && typeof letter.text === 'string')
        .filter((letter): letter is Lying & {at: number} => {
          const fresh = isNumber(letter.at) && now - letter.at < LETTER_MAX_AGE_MS;
          if (!fresh) this.drop(session, letter.id);
          return fresh;
        })
        .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
        .map(({ id, text }) => ({ id, text }));
    },

    /**
     * A waiter takes a letter to hand it over. Of several that try, one succeeds.
     * @returns whether the letter is this waiter's now
     */
    take(session: string, id: string): boolean {
      return takeAs(session, id, 'letter');
    },

    /** @returns what has become of a letter, or of an answer, that was put down */
    stateOf(session: string, id: string): 'waiting'|'taken'|'gone' {
      if (fs.existsSync(fileOf(session, id, 'taken'))) return 'taken';
      return WAITING_KINDS.some(kind => fs.existsSync(fileOf(session, id, kind))) ? 'waiting' : 'gone';
    },

    /**
     * The collector takes back a letter (or an answer) that nobody will take, so that nobody takes it
     * after it was said to be lost.
     * @returns whether it was there to take back: false when it was not — taken a moment before (then its
     *          mark is there), or gone
     */
    withdraw(session: string, id: string): boolean {
      let withdrawn = false;
      for (const kind of WAITING_KINDS) {
        try {
          fs.rmSync(fileOf(session, id, kind));
          withdrawn = true;
        } catch (err) {
          // not there
        }
      }
      return withdrawn;
    },

    /** The collector is done with a letter: nothing of it stays in the box. */
    drop(session: string, id: string) {
      for (const kind of [...WAITING_KINDS, 'taken']) fs.rmSync(fileOf(session, id, kind), { force: true });
    },

    // ---- a question and its answer ---------------------------------------------------------------

    /**
     * An asker holds a question of the agent of a session. Whoever held one there before holds it no
     * more (it finds the key of another in its place, and leaves); an answer to that one is no answer
     * to this one (it names the key of the question it answers).
     * @param asked the asker's process, the process of its
     *        session where that is known, and what is asked (server/asker.ts `itemsOf`)
     * @returns the key the question is known by to whoever answers it
     */
    ask(session: string, { pid, claude, items }: {pid: number, claude: number|null, items: QuestionItem[]}): string {
      const key = crypto.randomBytes(9).toString('base64url');
      fs.mkdirSync(dirOf(session), { recursive: true, mode: 0o700 });
      replaceFile(questionOf(session), JSON.stringify({ key, pid, claude: Number.isSafeInteger(claude) ? claude : null, items, at: clock() }));
      return key;
    },
    /** Whether the asker with this key is still the one that holds a question there. */
    asking(session: string, key: string) {
      const held = readJson(questionOf(session));
      return Boolean(held && held.key === key);
    },
    /**
     * The question that waits for its answer in a session now: as its asker put it down (what is asked
     * is read from the file of the box as it is: the asker has seen to its shape, `itemsOf`).
     * @returns null when none is held there (or the box is closed)
     */
    asked(session: string): Question|null {
      if (!this.names(session) || !this.isOpen()) return null;
      return heldIn(session);
    },
    /**
     * The collector puts the person's answer down for the asker that holds the question. What becomes
     * of it is told as of any letter: `stateOf`, `withdraw`, `drop`.
     * @param key the question it answers
     * @param given the name of the letter that brought it, and an answer to each
     *        thing asked, in the order they were asked
     * @returns whether that question is held there now: an answer to another, or to none, is put nowhere
     */
    answer(session: string, key: string, { id, answers }: {id: string, answers: string[]}): boolean {
      const file = fileOf(session, id, 'answer');
      const held = this.asked(session);
      if (!held || held.key !== key) return false;
      replaceFile(file, JSON.stringify({ id, key, answers, at: clock() }));
      return true;
    },
    /** @returns the answer to the question of this key that waits to be taken */
    answered(session: string, key: string): {id: string, answers: unknown[]}|null {
      let names;
      try {
        names = fs.readdirSync(dirOf(session));
      } catch (err) {
        return null;
      }
      for (const name of names.filter(name => name.endsWith('.answer')).sort()) {
        const given = readJson(path.join(dirOf(session), name));
        // (the file is called by the letter it says it is: nothing else is taken by that name)
        if (given && given.key === key && typeof given.id === 'string' && `${given.id}.answer` === name && LETTER.test(given.id) && Array.isArray(given.answers)) return { id: given.id, answers: given.answers };
      }
      return null;
    },
    /**
     * The asker takes an answer to go on with it. Of the asker and the collector that withdraws an
     * answer nobody took, one succeeds.
     * @returns whether the answer is this asker's now
     */
    takeAnswer(session: string, id: string): boolean {
      return takeAs(session, id, 'answer');
    },
    /**
     * The asker is done with its question, answered or given up: it holds none any more. (An answer
     * it did not take stays where it is: the collector that put it there sees that nobody will.)
     */
    unask(session: string, key: string) {
      if (this.asking(session, key)) fs.rmSync(questionOf(session), { force: true });
    },

    /**
     * Clears away what sessions that are over have left: the folders of those nobody waits in, no
     * letter waits for, and no question is held in.
     */
    sweep() {
      let entries;
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch (err) {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || !SESSION.test(entry.name) || this.takes(entry.name) || heldIn(entry.name)) continue;
        const dir = path.join(root, entry.name);
        try {
          if (fs.readdirSync(dir).some(name => /\.(letter|answer|taken)$/.test(name))) continue;
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (err) {
          // (a waiter has just come to it: it is nobody's to clear away any more)
        }
      }
    },
  };
}

export { letterboxAt, alive, HANDING_MS, LETTER_MAX_AGE_MS };
