/**
 * Fact sheets arrive from programs on other people's computers: nothing in them is trusted.
 * This rebuilds every sheet from scratch, keeping only fields of the expected shape and size,
 * and moves all timestamps from the sender's clock to the relay's clock.
 */

import { cutAt } from '../server/text.ts';
import { isRecord, isNumber, isWhole, isOneOf } from '../server/record.ts';
import type { Fact, Activity, Question, Limit, DayReport, Weather, Kind, Phase, Ending, Tally, Work, Sky, Sun } from '../types/facts.ts';

const KINDS: Set<Kind> = new Set(['code', 'research', 'terminal', 'web', 'delegate', 'plan', 'ask', 'integration', 'report', 'other', 'compact']);
const PHASES: Set<Phase> = new Set(['unknown', 'thinking', 'tool', 'done']);
const ENDINGS: Set<Ending> = new Set(['completed', 'interrupted', 'error']);
const LIMITS = { agents: 60, recent: 14, pending: 8, daySessions: 40, unlistedSessions: 10000 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 3600e3;

// What these look at is a piece of a report as it came: whatever was sent, of no known type until it
// is looked at — and the compiler lets nothing of it be used before that.
const text = (value: unknown, max: number) => (typeof value === 'string' && value ? cutAt(value, max) : null);
const count = (value: unknown): number|null => (isWhole(value) && value >= 0 ? value : null);
/** What was sent as a record, or a record of nothing: whatever is then asked of it is not there. */
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** Counters of work: whatever is not a count counts as nothing done. */
function cleanTally(raw: unknown): Tally {
  const tally = record(raw);
  return { calls: count(tally.calls) || 0, failed: count(tally.failed) || 0, files: count(tally.files) || 0 };
}

/**
 * @param raw one call of a tool as the collector sent it (not trusted, like the rest)
 * @param moment moves a moment of the sender's clock onto the relay's; null for what is no moment
 */
function cleanActivity(raw: unknown, moment: (value: unknown) => number|null): Activity|null {
  if (!isRecord(raw) || !isOneOf(KINDS, raw.kind)) return null;
  const at = moment(raw.at);
  if (at === null) return null;
  const detail = text(raw.detail, 120);
  return {
    id: text(raw.id, 40),
    kind: raw.kind,
    tool: text(raw.tool, 120),
    detail,
    detailType: detail === null ? null : raw.detailType === 'file' ? 'file' : 'text',
    at,
    failed: raw.failed === true,
  };
}

/** The gist of a report is a few short lines (server/digest.ts makes it of 400 characters and six lines at most). */
const REPORT_MAX = 500;
const REPORT_LINES = 6;

/**
 * The gist of what an agent wrote at the end of its turn, as a collector sends it when the person
 * asked for that. A few lines of plain text, or nothing: it goes into a message of the bot as it is.
 * @param raw what the collector sent as `report`
 */
function cleanReport(raw: unknown): string|null {
  if (typeof raw !== 'string') return null;
  const lines = raw
    // (marks that turn the direction of a text around have no business in a message)
    .replace(/\p{Bidi_Control}+/gu, '')
    .split(/[\r\n\p{Zl}\p{Zp}]+/u)
    .map(line => line.replace(/[\p{Cc}\s]+/gu, ' ').trim())
    .filter(Boolean)
    .slice(0, REPORT_LINES);
  return cutAt(lines.join('\n'), REPORT_MAX).trim() || null;
}

/** What a letter is called (relay/post.ts names them). */
const LETTER = /^[A-Za-z0-9_-]{4,40}$/;
/** As much of an agent's last words as a collector keeps (server/turnReport.ts). */
const ANSWER_MAX = 6000;

/**
 * What an agent answered to a letter the person wrote to it: its last words of the turn, as a
 * collector sends them where the person turned letters on. A text of several paragraphs, or nothing:
 * it goes into messages of the bot as it is.
 * @param raw what the collector sent as `answer`
 */
function cleanAnswer(raw: unknown): string|null {
  if (typeof raw !== 'string') return null;
  const lines = raw
    // (marks that turn the direction of a text around have no business in a message)
    .replace(/\p{Bidi_Control}+/gu, '')
    .split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u)
    // (a tab is the indent of a line of code; every other control is nothing to read)
    .map(line => line.replace(/[^\P{Cc}\t]+/gu, ' ').trimEnd());
  return cutAt(lines.join('\n').replace(/\n{3,}/g, '\n\n'), ANSWER_MAX).trim() || null;
}

/** What a question an agent holds for its person is known by (server/letterbox.ts names it). */
const ASK_KEY = /^[A-Za-z0-9_-]{4,40}$/;
/** So much may be asked at once, and so long may its words be (server/asker.ts holds no more). */
const ASK = { items: 4, options: 8, question: 1000, header: 80, label: 200, description: 600 };

/** Words that go into a message of the bot as they are: without marks that turn a text around, and without controls. */
const plain = (raw: unknown, max: number, lines: boolean) => {
  if (typeof raw !== 'string') return null;
  const tidy = raw.replace(/\p{Bidi_Control}+/gu, '').replace(lines ? /[^\P{Cc}\n]+/gu : /[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return tidy ? cutAt(tidy, max).trim() || null : null;
};

/**
 * A question an agent asks its person, with the variants to choose from, as a collector sends it
 * where the person wants such questions in Telegram (server/asker.ts): rebuilt whole, or not at all
 * (a question that is not all there cannot be put to anybody).
 * @param raw what the collector sent as `question` (nothing of it is trusted: every field is looked at before it is taken)
 */
function cleanQuestion(raw: unknown): Question|null {
  if (!isRecord(raw) || typeof raw.key !== 'string' || !ASK_KEY.test(raw.key)) return null;
  if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > ASK.items) return null;
  const items = [];
  for (const given of raw.items) {
    const asked = record(given);
    const question = plain(asked.question, ASK.question, true);
    if (!question || !Array.isArray(asked.options) || asked.options.length < 1 || asked.options.length > ASK.options) return null;
    const options = [];
    for (const option of asked.options) {
      const label = plain(record(option).label, ASK.label, false);
      // The name of a variant is what the agent is answered with when the person chooses it: it goes
      // back as it came, or the question is not put at all (one that would have to be rewritten here
      // would come back to the agent as another name than its own).
      if (!label || label !== record(option).label) return null;
      options.push({ label, description: plain(record(option).description, ASK.description, false) });
    }
    // (the choice is told to the agent by the name of the variant: two of one name would be one)
    if (new Set(options.map(option => option.label)).size !== options.length) return null;
    items.push({ question, header: plain(asked.header, ASK.header, false), multiSelect: asked.multiSelect === true, options });
  }
  return { key: raw.key, items };
}

const LIMIT_KINDS: Set<Limit['kind']> = new Set(['hours', 'week', 'model', 'other']);
/** The latest moment a calendar has (the largest a Date holds). */
const MOMENT_MAX = 8.64e15;

/**
 * The limit of the account a turn ran into (server/limit.ts `Limit`), rebuilt. The moment it is
 * lifted at is on the clock of the service that set the limit, not on the sender's: it is not moved.
 * @param raw what the collector sent as `limit` (not trusted, like the rest)
 * @returns null when there is no usable limit
 */
function cleanLimit(raw: unknown): Limit|null {
  if (!isRecord(raw) || !isOneOf(LIMIT_KINDS, raw.kind)) return null;
  const at = raw.resetsAt;
  return { kind: raw.kind, resetsAt: isNumber(at) && at > 0 && at <= MOMENT_MAX ? Math.round(at) : null };
}

/**
 * @param raw one sheet as the collector sent it (not trusted, like the rest)
 * @param moment moves a moment of the sender's clock onto the relay's; null for what is no moment
 */
function cleanFact(raw: unknown, moment: (value: unknown) => number|null): Fact|null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 160);
  const lastEventAt = moment(raw.lastEventAt);
  if (!id || lastEventAt === null || !isOneOf(PHASES, raw.phase) || (raw.role !== 'main' && raw.role !== 'sub')) return null;
  // (what is left of a list when `filter(Boolean)` has taken out the calls that were none: calls)
  const activities = (list: unknown, max: number) => (Array.isArray(list) ? list.slice(-max).map(item => cleanActivity(item, moment)).filter(Boolean) as Activity[] : []);
  const retry = raw.apiRetry && typeof raw.apiRetry === 'object' ? record(raw.apiRetry) : null;
  // a letter is written to an agent, not to a helper
  const letter = raw.role === 'main' && typeof raw.letter === 'string' && LETTER.test(raw.letter) ? raw.letter : null;
  return {
    id,
    role: raw.role,
    parentId: raw.role === 'sub' ? text(raw.parentId, 160) : null,
    title: text(raw.title, 200),
    agentType: text(raw.agentType, 60),
    finished: raw.finished === true,
    project: text(raw.project, 80),
    branch: text(raw.branch, 120),
    model: text(raw.model, 60),
    entrypoint: text(raw.entrypoint, 40),
    phase: raw.phase,
    ended: isOneOf(ENDINGS, raw.ended) ? raw.ended : null,
    endId: raw.phase === 'done' ? text(raw.endId, 40) : null,
    // (a collector of an earlier version does not say when the turn ended: then it is not known here)
    endedAt: raw.phase === 'done' ? moment(raw.endedAt) : null,
    error: text(raw.error, 60),
    // a limit is what broke a turn off: a sheet of a turn that runs, or ended otherwise, has none
    limit: raw.phase === 'done' && raw.ended === 'error' ? cleanLimit(raw.limit) : null,
    activity: cleanActivity(raw.activity, moment),
    // a call that waits for its result is told apart from the next one by its id: without one it cannot be followed
    pending: activities(raw.pending, LIMITS.pending).filter(call => call.id !== null),
    apiRetry: retry ? { attempt: count(retry.attempt), max: count(retry.max), at: moment(retry.at) } : null,
    lastEventAt,
    turnStartedAt: moment(raw.turnStartedAt),
    recent: activities(raw.recent, LIMITS.recent),
    turn: cleanTally(raw.turn),
    // a report is of a turn that ran to its end, and of an agent, not of a helper
    report: raw.role === 'main' && raw.phase === 'done' && raw.ended === 'completed' ? cleanReport(raw.report) : null,
    // whether a letter to this agent would be taken on its computer now
    takesLetters: raw.role === 'main' && raw.takesLetters === true,
    // the letter the turn began with, and (of a turn that ran to its end) what the agent answered to it
    letter,
    answer: letter && raw.phase === 'done' && raw.ended === 'completed' ? cleanAnswer(raw.answer) : null,
    // whether the computer of this agent holds its questions for Telegram, and the one it holds now
    asksHere: raw.role === 'main' && raw.asksHere === true,
    question: raw.role === 'main' && raw.asksHere === true ? cleanQuestion(raw.question) : null,
  };
}

/**
 * What one session, or `sessions` of them together, did in a day (server/day.ts `Work`), rebuilt.
 * @param work the record as it was sent (not trusted: every count is looked at)
 * @param sessions how many sessions it is the work of: nobody works more than a day in a day
 */
function cleanWork(work: Record<string, unknown>, sessions: number): Work {
  const given = record(work.kinds);
  const kinds: Work['kinds'] = {};
  for (const kind of KINDS) {
    const calls = Object.prototype.hasOwnProperty.call(given, kind) ? count(given[kind]) : null;
    if (calls) kinds[kind] = calls;
  }
  return {
    turns: count(work.turns) || 0,
    workMs: Math.min(count(work.workMs) || 0, sessions * DAY_MS),
    ...cleanTally(work),
    kinds,
    helperCalls: count(work.helperCalls) || 0,
  };
}

/**
 * The day's report of a collector (SessionWatcher.dayReport), rebuilt like the fact sheets are.
 * @param raw what the collector sent as `day` (not trusted, like the rest)
 * @returns null when there is no usable report;
 *          `rest` is the work of the sessions that are not listed (of none, when it was not sent)
 */
function cleanDay(raw: unknown): DayReport|null {
  if (!isRecord(raw) || typeof raw.date !== 'string' || !DATE.test(raw.date) || !Array.isArray(raw.sessions)) return null;
  const sessions = [];
  for (const item of raw.sessions.slice(0, LIMITS.daySessions)) {
    const row = record(item);
    const id = text(row.id, 160);
    if (id) sessions.push({ id, project: text(row.project, 80), ...cleanWork(row, 1) });
  }
  const rest = record(raw.rest);
  const others = Math.min(count(rest.sessions) || 0, LIMITS.unlistedSessions);
  return { date: raw.date, sessions, rest: { sessions: others, ...cleanWork(rest, others) } };
}

/**
 * @param raw what the collector sent as `agents`
 * @param shift milliseconds to add to the sender's timestamps (relay clock minus sender clock)
 * @returns clean fact sheets, or null when the payload is not a list
 */
function cleanFacts(raw: unknown, shift: number): Fact[]|null {
  if (!Number.isFinite(shift)) throw new TypeError('cleanFacts: the clock shift must be a finite number of milliseconds');
  if (!Array.isArray(raw)) return null;
  const moment = (value: unknown): number|null => (isNumber(value) && value > 0 ? Math.round(value + shift) : null);
  // (what is left when `filter(Boolean)` has taken out the sheets that were none: sheets)
  return raw.slice(0, LIMITS.agents).map(item => cleanFact(item, moment)).filter(Boolean) as Fact[];
}

const SKIES: Set<Sky> = new Set(['clear', 'cloudy', 'overcast', 'fog', 'rain', 'snow', 'storm']);
const FALLING: Set<Sky> = new Set(['rain', 'snow', 'storm']);

/** A number put on the whole numbers between `min` and `max` (a zero without a minus); null for what is not a number. */
const within = (value: unknown, min: number, max: number): number|null => (isNumber(value) ? Math.min(max, Math.max(min, Math.round(value))) || 0 : null);

/**
 * Sunrise and sunset as hours of the place's day, to the half hour as a collector gives them (see
 * server/forecast.ts SUN_STEP_H): a day that begins and ends within the day, or nothing.
 */
function cleanSun(raw: unknown): Sun|null {
  const sun = record(raw);
  const hour = (value: unknown): number|null => (isNumber(value) && value >= 0 && value <= 24 ? Math.round(value * 2) / 2 : null);
  const rise = hour(sun.rise);
  const set = hour(sun.set);
  const offsetMin = within(sun.offsetMin, -14 * 60, 14 * 60);
  if (rise === null || set === null || offsetMin === null || set - rise < 0.5) return null;
  return { rise, set, offsetMin };
}

/**
 * The weather a collector reports for its city (server/forecast.ts `Weather`), rebuilt like the fact sheets are.
 * The moment of the observation is on the weather service's clock, not on the sender's: it is not moved.
 * @param raw what the collector sent as `weather`
 * @returns null when there is no usable weather
 */
function cleanWeather(raw: unknown): Weather|null {
  const given = record(raw);
  const at = isNumber(given.at) && given.at > 0 ? Math.round(given.at) : null;
  const tempC = within(given.tempC, -90, 60);
  if (!isOneOf(SKIES, given.sky) || at === null || tempC === null) return null;
  const force = within(given.force, 0, 3) || 0;
  const sun = cleanSun(given.sun);
  // How the clock of the place stands. A collector of an earlier version says it only together with
  // the sun (so not where the sun does not rise and set): from such a one it is taken from there.
  const offsetMin = within(given.offsetMin, -14 * 60, 14 * 60);
  return {
    sky: given.sky,
    // a sky nothing falls from has no force; one that rains or snows has at least a little
    force: FALLING.has(given.sky) ? Math.max(1, force) : 0,
    tempC,
    windKmh: within(given.windKmh, 0, 300) || 0,
    windFrom: (within(given.windFrom, 0, 360) || 0) % 360,
    cloud: within(given.cloud, 0, 100) || 0,
    snowCm: within(given.snowCm, 0, 1000) || 0,
    south: given.south === true,
    sun,
    offsetMin: offsetMin !== null ? offsetMin : sun ? sun.offsetMin : null,
    at,
  };
}

/** The longest name of a city the town shows: longer ones are cut. */
const PLACE_MAX = 40;

/**
 * The name of the city a collector's weather is of: sent only when the person said so (the
 * collector's `--show-city`). One line of text, as it will stand beside the town's clock.
 * @param raw what the collector sent as `place`
 */
function cleanPlace(raw: unknown): string|null {
  if (typeof raw !== 'string') return null;
  // (whatever is not there to be read: marks that turn the text around are taken out, line breaks and tabs become spaces)
  const line = raw.replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return line ? cutAt(line, PLACE_MAX).trim() : null;
}

export { cleanFacts, cleanDay, cleanWeather, cleanPlace };
