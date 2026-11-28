/**
 * The book of a session's work: what the turn that runs (or ran last) has done, and what the
 * session has done on the latest calendar day it worked on — calls issued, calls that failed, files
 * changed, turns that ended, and the time turns were running.
 *
 * server/sessionState.ts reads the transcript and tells the book what happens to the turn (it
 * begins, it works, a request starts, a call is issued, results come, it ends). How that is counted
 * is said here and nowhere else:
 *   - work time is given to the day entry by entry, up to the latest one; a silence longer than the
 *     town takes for a turn that still runs is not work (the computer slept, the session was killed);
 *   - a turn is counted among the turns of the day it ended on, once, however many times it ends;
 *   - a file is changed by the call that went through, not by the attempt;
 *   - counting moves on to a new day when the entries do, and never back.
 */

import config from './config.ts';
import { localDate, startOfDay } from './day.ts';
import type { Kind, Tally, Work } from '../types/facts.ts';

/** The counts of some stretch of work as they are kept: with the files that were changed by their paths, each once (see `newTally`). */
type Counts = {calls: number, failed: number, files: Set<string>};

/** The work of one calendar day as it is kept: see `newDay`. `from`: the midnight the day began with. */
type Day = Counts & {date: string, from: number, turns: number, workMs: number, kinds: Work['kinds']};

/** The book of a session: what each thing in it is, is said at `createBook`. */
export interface Book {
  turn: Counts;
  turnCounted: boolean;
  workFrom: number|null;
  requestAt: number|null;
  day: Day|null;
}

/** What has been done over some stretch of work: calls issued, calls that failed, files changed. */
const newTally = (): Counts => ({ calls: 0, failed: 0, files: new Set() });

/** The work of one calendar day (this computer's clock). */
const newDay = (at: number): Day => ({ ...newTally(), date: localDate(at), from: startOfDay(at), turns: 0, workMs: 0, kinds: {} });

function createBook(): Book {
  return {
    /** the work of the turn that is running, or of the last one; counted from where the turn was read from */
    turn: newTally(),
    /** a day has counted this turn among its turns: it ended at least once */
    turnCounted: false,
    /** since when the turn works without the day having been given that time; null while no turn is running */
    workFrom: null,
    /** when a request started in a session where no turn was running: work begins there if the model answers */
    requestAt: null,
    /** the work of the latest day that was counted (see newDay), null before anything was counted */
    day: null,
  };
}

/**
 * The day `at` falls on, for counting into. An entry stamped with an earlier day than the one being
 * counted is not today's work, and gets no day (null).
 */
function dayFor(book: Book, at: number): Day|null {
  if (!(at > 0)) return null; // an entry without a time, before any that had one: it is on no day
  const date = localDate(at);
  if (!book.day || date > book.day.date) book.day = newDay(at);
  return book.day.date === date ? book.day : null;
}

/** Gives the day the time the turn has worked since it was last given: up to the entry at `at`. */
function accrue(book: Book, at: number) {
  if (book.workFrom === null || at <= book.workFrom) return;
  const day = dayFor(book, at);
  // (a turn that began yesterday works today from midnight)
  if (day) {
    const worked = at - Math.max(book.workFrom, day.from);
    if (worked <= config.staleTurnMs) day.workMs += worked;
  }
  book.workFrom = at;
}

/** The turn is counted among the turns of the day it ended on: once, however many times it ends. */
function countTurn(book: Book, at: number) {
  if (book.turnCounted) return;
  const day = dayFor(book, at);
  if (day) day.turns++;
  book.turnCounted = true;
}

/**
 * A new turn begins where its prompt was given. If a turn was running, the prompt cut it short: it
 * worked up to the prompt and is over. (So is one left running when the session was killed and
 * taken up hours later: such a silence is not work.)
 */
function turnBegins(book: Book, at: number) {
  if (book.workFrom !== null) {
    const worked = book.workFrom;
    accrue(book, at);
    countTurn(book, worked);
  }
  book.turn = newTally();
  book.turnCounted = false;
  book.workFrom = at;
  book.requestAt = null;
}

/** A model request starts at `at`: in a session where no turn runs, work begins there if the model answers. */
function requestStarts(book: Book, at: number) {
  accrue(book, at);
  if (book.workFrom === null && book.requestAt === null) book.requestAt = at;
}

/**
 * The model said something, or a tool finished. If no turn was running, one is from the request
 * that was open; without a request (the reading began inside a turn) from `at` on, when the entry
 * shows a turn that goes on.
 * @param goesOn a tool call, a result or a part of a longer answer: more than the last words of a turn
 */
function turnWorks(book: Book, at: number, goesOn: boolean) {
  if (book.workFrom === null) {
    if (book.requestAt !== null) book.workFrom = book.requestAt;
    else if (goesOn) book.workFrom = at;
  }
  book.requestAt = null;
}

/** A tool call of this kind of work was issued at `at`. */
function callIssued(book: Book, at: number, kind: Kind) {
  const day = dayFor(book, at);
  book.turn.calls++;
  if (day) {
    day.calls++;
    day.kinds[kind] = (day.kinds[kind] || 0) + 1;
  }
}

/**
 * A result came at `at`.
 * @param failed the tool returned an error
 * @param changed the file the call changed, when it went through and changed one
 */
function resultCame(book: Book, at: number, failed: boolean, changed: string|null) {
  const day = dayFor(book, at);
  if (failed) {
    book.turn.failed++;
    if (day) day.failed++;
  } else if (changed) {
    book.turn.files.add(changed);
    if (day) day.files.add(changed);
  }
}

/** The turn ends at `at`. */
function turnEnds(book: Book, at: number) {
  accrue(book, at);
  countTurn(book, at);
  book.workFrom = null;
  book.requestAt = null;
}

/**
 * What the book says of the last turn and of the day, to put back if what follows turns out to be
 * no turn at all (a request in an idle session that ends in a compaction).
 */
const kept = (book: Book) => ({ turn: book.turn, turnCounted: book.turnCounted, day: book.day, workMs: book.day ? book.day.workMs : 0 });

/** Puts back what `kept` took: no turn runs, and the time since then was nobody's work. */
function putBack(book: Book, was: ReturnType<typeof kept>) {
  book.turn = was.turn;
  book.turnCounted = was.turnCounted;
  book.workFrom = null;
  book.requestAt = null;
  if (was.day && was.day === book.day) book.day.workMs = was.workMs;
}

const publicTally = (tally: Counts): Tally => ({ calls: tally.calls, failed: tally.failed, files: tally.files.size });

/** What the last turn has done, in counts. */
const turnOf = (book: Book) => publicTally(book.turn);

/** @returns the work of the latest day, null when nothing was counted */
function dayOf(book: Book): {date: string, turns: number, workMs: number, calls: number, failed: number, files: number, kinds: Work['kinds']}|null {
  const day = book.day;
  if (!day) return null;
  return { date: day.date, turns: day.turns, workMs: day.workMs, ...publicTally(day), kinds: { ...day.kinds } };
}

export {
  createBook, accrue, turnBegins, requestStarts, turnWorks, callIssued, resultCame, turnEnds, kept, putBack,
  turnOf, dayOf,
};
