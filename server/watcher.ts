/**
 * Finds the transcripts of recently active Claude Code sessions (and their subagents),
 * follows them as they grow and exposes the current fact sheet of every agent, and what every
 * session did today.
 *
 * Layout on disk:
 *   <projectsDir>/<project>/<sessionId>.jsonl                          main session
 *   <projectsDir>/<project>/<sessionId>/subagents/agent-<id>.jsonl     subagent transcript
 *   <projectsDir>/<project>/<sessionId>/subagents/agent-<id>.meta.json { agentType, description, finished }
 */

import fs from 'fs';
import path from 'path';
import { readTail, readAppended, readForward, offsetAtTime } from './jsonl.ts';
import { createState, applyEntry, toFact, toDayFact, isStateBearing } from './sessionState.ts';
import { localDate, startOfDay, noWork, addWork } from './day.ts';
import type { Sheet, DayReport } from '../types/facts.ts';
import type { Entry } from './jsonl.ts';
import type { State } from './sessionState.ts';

/** What a watcher goes by, of what the program is set to (server/config.ts). */
type Config = Pick<typeof import('./config.ts').default, 'projectsDir'|'windowMs'|'subStaleMs'|'subLingerMs'|'maxAgents'|'tail'>;

/** A session's own transcript, by the folder of its project. */
type Main = {role: 'main', sessionId: string, projectDir: string};

/** The transcript of a helper a session started, with the file that tells of the helper. */
type Sub = {role: 'sub', sessionId: string, agentId: string, metaFile: string};

/** A transcript as it is read: the file, whose it is, and what was read of it (server/sessionState.ts). */
interface Reading {
  file: string;
  role: 'main'|'sub';
  sessionId: string;
  state: State;
  /** the day of which the tail alone was read (see `firstRead`); null when all of the day was */
  partialDate: string|null;
}

/**
 * A transcript that is followed: read as far as `offset` (null before its first reading). `meta`: what
 * the file of a helper says of it; null for a session's own transcript, and for a helper not told of yet.
 */
type Tracked<Whose extends Main|Sub = Main|Sub> = Whose & Reading & {
  offset: number|null;
  meta: {agentType: string|null, description: string|null, finished: boolean}|null;
};

/** A transcript of today that is not followed: read for the day's totals alone. */
type Past = {file: string, stat: fs.Stats, role: 'main'|'sub', sessionId: string};

/** What a transcript did on the day of the book, as far as it was read: see `book` of SessionWatcher. */
type Page = {sessionId: string, role: 'main'|'sub', day: ReturnType<typeof toDayFact>, stamp: string};

/** How many sessions the day's report lists one by one (the busiest ones); the others are summed up as the rest. */
const REPORT_ROWS = 24;
/** How many transcripts that are read for the day's totals alone are read in one discovery pass. */
const PAST_READS_PER_PASS = 3;

/**
 * Files here are written and removed by other processes: these codes mean "not available right now".
 * (Asked with the code of whatever failure there was: one that has no code is not among them.)
 */
const UNAVAILABLE: Set<string|undefined> = new Set(['ENOENT', 'ENOTDIR', 'EPERM', 'EACCES', 'EBUSY']);

function whenAvailable<Read, Otherwise>(read: () => Read, fallback: Otherwise): Read|Otherwise {
  try {
    return read();
  } catch (err) {
    if (UNAVAILABLE.has((err as NodeJS.ErrnoException).code)) return fallback;
    throw err;
  }
}

const listDir = (dir: string) => whenAvailable(() => fs.readdirSync(dir, { withFileTypes: true }), []);
const statOrNull = (file: string) => whenAvailable(() => fs.statSync(file), null);

/** What a file was like when it was read: a file that still is like that has nothing new in it. */
const stampOf = (stat: fs.Stats) => `${stat.mtimeMs}:${stat.size}`;

class SessionWatcher {
  declare config: Config;
  declare tracked: Map<string, Tracked>;
  declare badLines: number;
  declare rootAvailable: boolean;
  declare book: {date: string|null, pages: Map<string, Page>};

  constructor(config: Config) {
    this.config = config;
    /** file path -> tracked transcript */
    this.tracked = new Map();
    this.badLines = 0;
    this.rootAvailable = false;
    /**
     * What every transcript that was written to on `date` did that day:
     *   file path -> { sessionId, role, day (the work, or null for none), stamp (the file as it was read) }.
     * It is written whenever a transcript is read, and holds the transcripts that are followed no
     * longer as well: the totals of a day are of the whole day, whoever is in town now.
     */
    this.book = { date: null, pages: new Map() };
  }

  /** The book is of one day: a new day begins with an empty one. */
  turnTo(now: number) {
    const date = localDate(now);
    if (this.book.date !== date) this.book = { date, pages: new Map() };
  }

  /**
   * Looks for transcripts that entered or left the reporting window, and reads those that were
   * written to today but are not followed (they fell silent, or the program started after them).
   */
  discover(now: number) {
    const { projectsDir, windowMs, subStaleMs } = this.config;
    this.rootAvailable = statOrNull(projectsDir) !== null;
    this.turnTo(now);
    const midnight = startOfDay(now);
    const live = new Set<string>();
    /** transcripts of today that are not followed: only the day's totals need them */
    const past: Past[] = [];
    /** the sessions whose helpers are looked for: those followed, and those of today */
    const sessions: Array<{sessionId: string, projectDir: string, followed: boolean}> = [];

    for (const project of listDir(projectsDir)) {
      if (!project.isDirectory()) continue;
      const projectDir = path.join(projectsDir, project.name);
      for (const item of listDir(projectDir)) {
        if (!item.isFile() || !item.name.endsWith('.jsonl')) continue;
        const file = path.join(projectDir, item.name);
        const stat = statOrNull(file);
        if (!stat) continue;
        const sessionId = item.name.slice(0, -'.jsonl'.length);
        // mtime is an upper bound for the last event, so an old mtime means an old session
        const followed = now - stat.mtimeMs <= windowMs;
        const ofToday = stat.mtimeMs >= midnight;
        if (followed) {
          live.add(file);
          this.track(file, { role: 'main', sessionId, projectDir });
        } else if (ofToday) {
          past.push({ file, stat, role: 'main', sessionId });
        }
        if (followed || ofToday) sessions.push({ sessionId, projectDir, followed });
      }
    }

    for (const { sessionId, projectDir, followed } of sessions) {
      const subDir = path.join(projectDir, sessionId, 'subagents');
      for (const item of listDir(subDir)) {
        const match = item.isFile() ? /^agent-(.+)\.jsonl$/.exec(item.name) : null;
        if (!match) continue;
        const file = path.join(subDir, item.name);
        const stat = statOrNull(file);
        if (!stat) continue;
        if (followed && now - stat.mtimeMs <= subStaleMs * 2) {
          live.add(file);
          // (a file is a session's own transcript or a helper's by where it lies: what is tracked by this name is a helper's)
          const sub = this.track(file, {
            role: 'sub',
            sessionId,
            agentId: match[1],
            metaFile: path.join(subDir, `agent-${match[1]}.meta.json`),
          }) as Tracked<Sub>;
          this.refreshMeta(sub);
        } else if (stat.mtimeMs >= midnight) {
          past.push({ file, stat, role: 'sub', sessionId });
        }
      }
    }

    for (const file of this.tracked.keys()) {
      if (!live.has(file)) this.tracked.delete(file);
    }
    this.readPast(past, now);
  }

  track(file: string, info: Main|Sub): Tracked {
    let entry = this.tracked.get(file);
    if (!entry) {
      entry = { ...info, file, offset: null, state: createState(), meta: null, partialDate: null };
      this.tracked.set(file, entry);
    }
    return entry;
  }

  refreshMeta(sub: Tracked<Sub>) {
    if (sub.meta && sub.meta.finished) return; // finished is final
    const raw = whenAvailable(() => fs.readFileSync(sub.metaFile, 'utf8'), null);
    if (raw === null) return;
    let meta;
    try {
      meta = JSON.parse(raw);
    } catch (err) {
      return; // caught mid-write: the next discovery pass reads the complete file
    }
    sub.meta = {
      agentType: typeof meta.agentType === 'string' ? meta.agentType : null,
      description: typeof meta.description === 'string' ? meta.description : null,
      finished: meta.finished === true,
    };
  }

  /** Reads whatever was appended to every tracked transcript. */
  poll(now = Date.now()) {
    this.turnTo(now);
    for (const entry of this.tracked.values()) {
      whenAvailable(() => this.readNew(entry, now), undefined);
    }
  }

  /**
   * The first reading of a transcript. Its tail says what the agent is doing now; when the agent
   * has worked today, everything since midnight is read instead, so that the day's totals are whole.
   */
  firstRead(entry: Reading, size: number, now: number): {entries: Entry[], badLines: number, offset: number} {
    const { tail } = this.config;
    const tailRead = readTail(entry.file, size, tail, isStateBearing);
    const today = offsetAtTime(entry.file, size, startOfDay(now));
    if (today >= tailRead.start) return tailRead; // the tail holds all of today already
    if (size - today > tail.maxDayBytes) {
      console.warn(`[agentograd] ${path.basename(entry.file)}: сегодняшняя часть журнала слишком велика, в итоги дня эта сессия не войдёт.`);
      entry.partialDate = localDate(now);
      return tailRead;
    }
    return { entries: [], ...readForward(entry.file, today, size, line => applyEntry(entry.state, line)) };
  }

  readNew(entry: Tracked, now: number) {
    const stat = fs.statSync(entry.file);
    const { tail } = this.config;
    const appended = entry.offset === null ? -1 : stat.size - entry.offset;
    let result;
    if (appended < 0 || appended > tail.maxAppendBytes) {
      // first sight, or the file was truncated / rewritten: the state is built anew
      entry.state = createState();
      result = this.firstRead(entry, stat.size, now);
    } else if (appended > 0) {
      // (something was appended: there is an offset it was counted from)
      result = readAppended(entry.file, entry.offset!, stat.size);
    } else {
      return;
    }
    for (const line of result.entries) applyEntry(entry.state, line);
    entry.offset = result.offset;
    this.badLines += result.badLines;
    this.note(entry, stat);
  }

  /**
   * Reads what the transcripts that are not followed did today: each one once (again only if the
   * file has changed since), a few per pass, so that a day of many sessions does not hold up the program.
   */
  readPast(past: Past[], now: number) {
    let reads = 0;
    for (const { file, stat, role, sessionId } of past) {
      const page = this.book.pages.get(file);
      if (page && page.stamp === stampOf(stat)) continue;
      if (reads++ >= PAST_READS_PER_PASS) return;
      whenAvailable(() => {
        const entry: Reading = { file, role, sessionId, state: createState(), partialDate: null };
        const read = this.firstRead(entry, stat.size, now);
        for (const line of read.entries) applyEntry(entry.state, line);
        this.badLines += read.badLines;
        this.note(entry, stat);
      }, undefined);
    }
  }

  /** Writes into the book what a transcript has done today, as far as it was read just now. */
  note(entry: Reading, stat: fs.Stats) {
    const { date, pages } = this.book;
    const day = toDayFact(entry.state);
    const page = { sessionId: entry.sessionId, role: entry.role, day: day && day.date === date ? day : null, stamp: stampOf(stat) };
    // What was read from a tail alone (see firstRead) shows a part of the day. A part does not
    // replace the whole; where nothing is written yet, it is put down as no work rather than as less.
    if (entry.partialDate === date) {
      if (!pages.has(entry.file)) pages.set(entry.file, { ...page, day: null });
      return;
    }
    pages.set(entry.file, page);
  }

  /** @returns fact sheets of all current agents, most recently active first */
  snapshot(now: number): Sheet[] {
    const { windowMs, subStaleMs, subLingerMs, maxAgents } = this.config;
    const mains: Array<Tracked<Main>> = [];
    const subs: Array<Tracked<Sub>> = [];
    for (const entry of this.tracked.values()) {
      const last = entry.state.lastEventAt;
      if (!last) continue;
      const age = now - last;
      if (entry.role === 'main') {
        if (age <= windowMs) mains.push(entry);
      } else {
        const finished = Boolean(entry.meta && entry.meta.finished);
        if (age <= (finished ? subLingerMs : subStaleMs)) subs.push(entry);
      }
    }

    // a session with busy subagents is active even when its own transcript is quiet
    const activeAt = new Map(mains.map(entry => [entry.sessionId, entry.state.lastEventAt]));
    for (const sub of subs) {
      if (activeAt.has(sub.sessionId)) activeAt.set(sub.sessionId, Math.max(activeAt.get(sub.sessionId)!, sub.state.lastEventAt));
    }
    // (every one of `mains` was put into `activeAt` above)
    mains.sort((a, b) => activeAt.get(b.sessionId)! - activeAt.get(a.sessionId)!);
    const kept = mains.slice(0, maxAgents);
    const keptIds = new Set(kept.map(entry => entry.sessionId));

    const facts = kept.map(entry => toFact(entry.state, {
      id: entry.sessionId,
      role: 'main',
      parentId: null,
      title: entry.state.customTitle || entry.state.aiTitle,
      agentType: null,
      finished: false,
    }));
    for (const sub of subs) {
      if (!keptIds.has(sub.sessionId)) continue;
      facts.push(toFact(sub.state, {
        id: `${sub.sessionId}/${sub.agentId}`,
        role: 'sub',
        parentId: sub.sessionId,
        title: sub.meta ? sub.meta.description : null,
        agentType: sub.meta ? sub.meta.agentType : null,
        finished: Boolean(sub.meta && sub.meta.finished),
      }));
    }
    return facts;
  }

  /**
   * What every session did today (this computer's calendar day): the busiest ones row by row, the
   * others summed up. The calls of helpers are counted into the row of their session, which has a
   * row for them even when it did nothing itself today.
   */
  dayReport(now: number): DayReport {
    this.turnTo(now);
    // (turned to today just now: the book is of a day)
    const { date, pages } = this.book as {date: string, pages: Map<string, Page>};
    /** the row of a session, by the name of the session */
    const rows: Map<string, DayReport['sessions'][number]> = new Map();
    for (const { sessionId, role, day } of pages.values()) {
      if (!day || role !== 'main') continue;
      const { date: ofDay, ...work } = day;
      rows.set(sessionId, { id: sessionId, ...work, helperCalls: 0 });
    }
    for (const { sessionId, role, day } of pages.values()) {
      if (!day || role !== 'sub') continue;
      if (!rows.has(sessionId)) rows.set(sessionId, { id: sessionId, project: day.project, ...noWork() });
      rows.get(sessionId)!.helperCalls += day.calls;
    }
    const ranked = [...rows.values()].sort((a, b) => b.calls - a.calls || b.helperCalls - a.helperCalls || (a.id < b.id ? -1 : 1));
    const others = ranked.slice(REPORT_ROWS);
    return { date, sessions: ranked.slice(0, REPORT_ROWS), rest: { sessions: others.length, ...others.reduce(addWork, noWork()) } };
  }
}

export { SessionWatcher };
