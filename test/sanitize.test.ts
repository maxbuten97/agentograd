/**
 * relay/sanitize.ts: fact sheets arrive from programs on other people's computers.
 * Everything here is fed through JSON first, exactly as a request body would be.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { cleanFacts } from '../relay/sanitize.ts';
import { wire } from '../testkit/wire.ts';
import type { Activity, Fact, Question } from '../types/facts.ts';

const T = 1800000000000;

const FACT_FIELDS = [
  'id', 'role', 'parentId', 'title', 'agentType', 'finished', 'project', 'branch', 'model', 'entrypoint',
  'phase', 'ended', 'endId', 'endedAt', 'error', 'limit', 'activity', 'pending', 'apiRetry', 'lastEventAt', 'turnStartedAt', 'recent', 'turn', 'report',
  'takesLetters', 'letter', 'answer', 'asksHere', 'question',
];
const ACTIVITY_FIELDS = ['id', 'kind', 'tool', 'detail', 'detailType', 'at', 'failed'];
const RETRY_FIELDS = ['attempt', 'max', 'at'];
const TEXT_FIELDS = ['title', 'agentType', 'project', 'branch', 'model', 'entrypoint', 'error'] as const;

const KINDS = ['code', 'research', 'terminal', 'web', 'delegate', 'plan', 'ask', 'integration', 'report', 'other', 'compact'];
const PHASES = ['unknown', 'thinking', 'tool', 'done'];
const ENDINGS = ['completed', 'interrupted', 'error'];
const LIMIT_KINDS = ['hours', 'week', 'model', 'other'];

/** Limits stated in relay/sanitize.ts. */
const MAX_AGENTS = 60;
const MAX_RECENT = 14;
const MAX_PENDING = 8;
const MAX_TEXT = 200;

/** Names that exist on every object: a table looked up with them answers with a function. */
const PROTOTYPE_NAMES = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'prototype'];

/** A tool call as server/sessionState.ts reports it: `id` names the call, and is null only for a compaction. */
const call = (overrides: Record<string, unknown> = {}) => ({ id: 'call-1', kind: 'code', tool: 'Edit', detail: 'app.js', detailType: 'file', at: T - 5000, failed: false, ...overrides });

const sheet = (overrides: Record<string, unknown> = {}) => ({
  id: 'session-1',
  role: 'main',
  parentId: null,
  title: 'Починить форму входа',
  agentType: null,
  finished: false,
  project: 'shop',
  branch: 'feature/login',
  model: 'claude-fable-5-2',
  entrypoint: 'claude-desktop',
  phase: 'tool',
  ended: null,
  endId: null,
  endedAt: null,
  error: null,
  limit: null,
  activity: call({ kind: 'ask', tool: 'AskUserQuestion', detail: 'Which database?', detailType: 'text', at: T - 4000 }),
  pending: [call({ at: T - 5000 }), call({ kind: 'ask', tool: 'AskUserQuestion', detail: 'Which database?', detailType: 'text', at: T - 4000 })],
  apiRetry: { attempt: 2, max: 10, at: T - 9000 },
  lastEventAt: T - 4000,
  turnStartedAt: T - 60000,
  recent: [
    call({ kind: 'research', tool: 'Read', detail: 'login.js', at: T - 50000 }),
    call({ kind: 'terminal', tool: 'Bash', detail: 'Run the tests', detailType: 'text', at: T - 40000, failed: true }),
    call({ id: null, kind: 'compact', tool: null, detail: null, detailType: null, at: T - 30000 }),
    call({ kind: 'integration', tool: 'mcp__github__create_issue', detail: null, detailType: null, at: T - 20000 }),
    call({ at: T - 5000 }),
    call({ kind: 'ask', tool: 'AskUserQuestion', detail: 'Which database?', detailType: 'text', at: T - 4000 }),
  ],
  turn: { calls: 12, failed: 1, files: 3 },
  report: null,
  takesLetters: false,
  letter: null,
  answer: null,
  asksHere: false,
  question: null,
  ...overrides,
});

/** An agent whose turn ran to its end, with the gist of its report (sent when the person asked for that). */
const reported = (report: unknown, overrides: Record<string, unknown> = {}) => sheet({
  id: 'session-9', phase: 'done', ended: 'completed', endId: 'end-9', endedAt: T - 4000, activity: null, pending: [], apiRetry: null, report, ...overrides,
});
const reportOf = (report: unknown, overrides?: Record<string, unknown>) => clean([reported(report, overrides)])![0].report;

/** An agent whose turn a limit of the account broke off (server/limit.ts). */
const limited = (limit: unknown, overrides: Record<string, unknown> = {}) => sheet({
  id: 'session-8', phase: 'done', ended: 'error', endId: 'end-8', endedAt: T - 4000, error: 'rate_limit', activity: null, pending: [], apiRetry: null, limit, ...overrides,
});
const limitOf = (limit: unknown, overrides?: Record<string, unknown>, shift = 0) => clean([limited(limit, overrides)], shift)![0].limit;

const helper = (overrides: Record<string, unknown> = {}) => sheet({
  id: 'session-1/agent-7', role: 'sub', parentId: 'session-1', title: 'Look for usages', agentType: 'Explore', finished: true,
  phase: 'done', ended: 'completed', endId: 'end-of-helper', endedAt: T - 4000, activity: null, pending: [], apiRetry: null, turnStartedAt: null, recent: [], ...overrides,
});

const clean = (sheets: unknown, shift = 0) => cleanFacts(wire(sheets), shift);
const cleanOne = (overrides: Record<string, unknown>, shift = 0) => clean([sheet(overrides)], shift)![0];

function everyString(value: unknown, visit: (text: string) => void) {
  if (typeof value === 'string') visit(value);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) everyString(item, visit);
}

function everyNumber(value: unknown, visit: (moment: number) => void) {
  if (typeof value === 'number') visit(value);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) everyNumber(item, visit);
}

const assertKeys = (object: object, names: string[], what: string) => {
  assert.equal(Object.getPrototypeOf(object), Object.prototype, `${what} is a plain object`);
  assert.deepEqual(Reflect.ownKeys(object).map(String).sort(), [...names].sort(), `fields of ${what}`);
};

const textOrNull = (value: string | null) => value === null || (typeof value === 'string' && value.length > 0);
const momentOrNull = (value: number | null) => value === null || Number.isFinite(value);
const countOrNull = (value: number | null) => value === null || (Number.isInteger(value) && value >= 0);

function assertActivityShape(activity: Activity, what: string) {
  assertKeys(activity, ACTIVITY_FIELDS, what);
  assert.ok(textOrNull(activity.id), `${what}.id`);
  assert.ok(KINDS.includes(activity.kind), `${what}.kind`);
  assert.ok(textOrNull(activity.tool), `${what}.tool`);
  assert.ok(textOrNull(activity.detail), `${what}.detail`);
  assert.ok(activity.detail === null ? activity.detailType === null : ['file', 'text'].includes(activity.detailType!), `${what}.detailType`);
  assert.ok(Number.isFinite(activity.at), `${what}.at`);
  assert.equal(typeof activity.failed, 'boolean', `${what}.failed`);
}

/** A question an agent holds for its person: all of it, in the documented shape and size. */
function assertQuestionShape(question: Question) {
  assertKeys(question, ['key', 'items'], 'a question');
  assert.match(question.key, /^[A-Za-z0-9_-]{4,40}$/);
  assert.ok(Array.isArray(question.items) && question.items.length >= 1 && question.items.length <= 4, 'one to four things asked');
  for (const item of question.items) {
    assertKeys(item, ['question', 'header', 'multiSelect', 'options'], 'a thing asked');
    assert.ok(typeof item.question === 'string' && item.question.length > 0 && item.question.length <= 1000, 'question');
    assert.ok(item.header === null || (typeof item.header === 'string' && item.header.length > 0 && item.header.length <= 80), 'header');
    assert.equal(typeof item.multiSelect, 'boolean');
    assert.ok(Array.isArray(item.options) && item.options.length >= 1 && item.options.length <= 8, 'one to eight variants');
    for (const option of item.options) {
      assertKeys(option, ['label', 'description'], 'a variant');
      assert.ok(typeof option.label === 'string' && option.label.length > 0 && option.label.length <= 200, 'label');
      assert.ok(option.description === null || (typeof option.description === 'string' && option.description.length > 0 && option.description.length <= 600), 'description');
    }
    assert.equal(new Set(item.options.map(option => option.label)).size, item.options.length, 'no two variants of one name');
  }
}

/** The documented fact sheet and nothing else. */
function assertSheetShape(cleaned: Fact) {
  assertKeys(cleaned, FACT_FIELDS, 'a fact sheet');
  assert.ok(typeof cleaned.id === 'string' && cleaned.id.length > 0, 'id');
  assert.ok(['main', 'sub'].includes(cleaned.role), 'role');
  assert.ok(textOrNull(cleaned.parentId), 'parentId');
  for (const name of TEXT_FIELDS) assert.ok(textOrNull(cleaned[name]), name);
  assert.equal(typeof cleaned.takesLetters, 'boolean', 'takesLetters');
  assert.ok(textOrNull(cleaned.letter) && textOrNull(cleaned.answer), 'letter, answer');
  assert.ok(cleaned.role === 'main' || (cleaned.takesLetters === false && cleaned.letter === null), 'letters are written to agents, not to helpers');
  assert.equal(typeof cleaned.asksHere, 'boolean', 'asksHere');
  assert.ok(cleaned.question === null || (cleaned.role === 'main' && cleaned.asksHere === true), 'a question is of an agent whose computer holds such questions');
  if (cleaned.question !== null) assertQuestionShape(cleaned.question);
  if (cleaned.answer !== null) {
    assert.ok(cleaned.letter !== null && cleaned.phase === 'done' && cleaned.ended === 'completed', 'an answer is to a letter, of a turn that ran to its end');
    assert.ok(cleaned.answer.length <= 6000, 'an answer is as long as a collector keeps the last words of a turn');
  }
  assert.ok(textOrNull(cleaned.report), 'report');
  if (cleaned.report !== null) {
    assert.ok(cleaned.role === 'main' && cleaned.phase === 'done' && cleaned.ended === 'completed', 'a report is of an agent whose turn ran to its end');
    assert.ok(cleaned.report.length <= 500 && cleaned.report.split('\n').length <= 6, 'a report is a few short lines');
  }
  if (cleaned.limit !== null) {
    assertKeys(cleaned.limit, ['kind', 'resetsAt'], 'limit');
    assert.ok(LIMIT_KINDS.includes(cleaned.limit.kind), 'limit.kind');
    assert.ok(cleaned.limit.resetsAt === null || (Number.isSafeInteger(cleaned.limit.resetsAt) && cleaned.limit.resetsAt > 0), 'limit.resetsAt');
    assert.ok(cleaned.phase === 'done' && cleaned.ended === 'error', 'a limit is what broke a turn off');
  }
  assert.equal(typeof cleaned.finished, 'boolean', 'finished');
  assert.ok(PHASES.includes(cleaned.phase), 'phase');
  assert.ok(cleaned.ended === null || ENDINGS.includes(cleaned.ended), 'ended');
  assert.ok(Number.isFinite(cleaned.lastEventAt), 'lastEventAt');
  assert.ok(momentOrNull(cleaned.turnStartedAt), 'turnStartedAt');
  assert.ok(momentOrNull(cleaned.endedAt), 'endedAt');
  if (cleaned.endedAt !== null) assert.equal(cleaned.phase, 'done', 'a turn that is not over has no moment it ended at');
  if (cleaned.activity !== null) assertActivityShape(cleaned.activity, 'activity');
  assert.ok(Array.isArray(cleaned.pending), 'pending');
  assert.ok(Array.isArray(cleaned.recent), 'recent');
  cleaned.pending.forEach((item, index) => assertActivityShape(item, `pending[${index}]`));
  cleaned.recent.forEach((item, index) => assertActivityShape(item, `recent[${index}]`));
  if (cleaned.apiRetry !== null) {
    assertKeys(cleaned.apiRetry, RETRY_FIELDS, 'apiRetry');
    assert.ok(countOrNull(cleaned.apiRetry.attempt), 'apiRetry.attempt');
    assert.ok(countOrNull(cleaned.apiRetry.max), 'apiRetry.max');
    assert.ok(momentOrNull(cleaned.apiRetry.at), 'apiRetry.at');
  }
}

describe('cleanFacts: the payload', () => {
  test('anything but a list gives null', () => {
    const payloads = [undefined, null, 0, 42, NaN, true, 'agents', '[]', {}, { length: 1, 0: sheet() }, { agents: [sheet()] }, new Map(), new Set([sheet()]), () => [sheet()]];
    for (const payload of payloads) {
      assert.equal(cleanFacts(payload, 0), null, Object.prototype.toString.call(payload));
    }
  });

  test('an empty list stays an empty list', () => {
    assert.deepEqual(cleanFacts([], 0), []);
  });

  test('genuine fact sheets come through unchanged when the clocks agree', () => {
    const sheets = [
      sheet(),
      helper(),
      sheet({ id: 'session-2', phase: 'done', ended: 'error', error: 'rate_limit', activity: null, pending: [], apiRetry: null }),
      sheet({ id: 'session-3', phase: 'thinking', title: null, project: null, branch: null, model: null, entrypoint: null, activity: null, pending: [], apiRetry: null, turnStartedAt: null, recent: [] }),
      helper({ id: 'session-3/agent-1', parentId: 'session-3', finished: false, phase: 'unknown', ended: null, endId: null, endedAt: null }),
      reported('Починил форму входа: пароль больше не теряется.\n• login.js\n• 12 тестов зелёные'),
      limited({ kind: 'hours', resetsAt: T + 3600e3 }),
      limited({ kind: 'model', resetsAt: null }, { id: 'session-8/agent-1', role: 'sub', parentId: 'session-8' }),
    ];
    assert.deepEqual(clean(sheets), sheets);
  });
});

describe('cleanFacts: the limit of the account a turn ran into', () => {
  test('it is a kind and the moment it is lifted at, or nothing', () => {
    for (const kind of LIMIT_KINDS) assert.deepEqual(limitOf({ kind, resetsAt: T + 5000 }), { kind, resetsAt: T + 5000 });
    assert.deepEqual(limitOf({ kind: 'model', resetsAt: null }), { kind: 'model', resetsAt: null }, 'the transcript did not say when');
    assert.deepEqual(limitOf({ kind: 'week', resetsAt: T + 0.6 }), { kind: 'week', resetsAt: T + 1 }, 'a whole millisecond');
    for (const none of [undefined, null, 'hours', 5, true, [], ['hours', T], {}, { resetsAt: T }]) assert.equal(limitOf(none), null, JSON.stringify(none));
  });

  test('a kind that is not known makes no limit: what it is called is not for the sender to say', () => {
    for (const kind of ['session', 'HOURS', 'hours ', '', 5, null, ['hours'], { name: 'hours' }, ...PROTOTYPE_NAMES]) {
      assert.equal(limitOf({ kind, resetsAt: T }), null, JSON.stringify(kind));
    }
  });

  test('a moment that is no moment is not known, and the limit stays', () => {
    for (const resetsAt of [undefined, 0, -T, String(T), [T], { at: T }, true, 8.64e15 + 1, 1e300]) {
      assert.deepEqual(limitOf({ kind: 'hours', resetsAt }), { kind: 'hours', resetsAt: null }, JSON.stringify(resetsAt));
    }
    const beyond = JSON.parse(JSON.stringify([limited({ kind: 'hours', resetsAt: 1 })]).replace('"resetsAt":1', '"resetsAt":1e999'));
    assert.deepEqual(cleanFacts(beyond, 0)![0].limit, { kind: 'hours', resetsAt: null }, 'beyond any number');
    assert.deepEqual(limitOf({ kind: 'hours', resetsAt: 8.64e15 }), { kind: 'hours', resetsAt: 8.64e15 }, 'the last moment a calendar has');
  });

  test('the moment is on the clock of the service that set the limit: the clock of the sender does not move it', () => {
    for (const shift of [-3600e3, 0, 90e3, 365 * 24 * 3600e3]) {
      const [cleaned] = clean([limited({ kind: 'hours', resetsAt: T + 5000 })], shift)!;
      assert.equal(cleaned.limit!.resetsAt, T + 5000, `with the clocks ${shift} ms apart`);
      assert.equal(cleaned.lastEventAt, T - 4000 + shift, 'the moments of the sender are moved');
    }
  });

  test('nothing but the kind and the moment gets through', () => {
    const sent = JSON.parse('{"kind":"week","resetsAt":1800000000000,"message":"Лимит исчерпан","account":"someone@example.test","__proto__":{"extra":1},"constructor":"x"}');
    const cleaned = cleanFacts([{ ...wire(limited(null)), limit: sent }], 0)![0].limit;
    assert.deepEqual(cleaned, { kind: 'week', resetsAt: T });
    assert.equal(Object.getPrototypeOf(cleaned), Object.prototype);
    assert.equal((cleaned as { extra?: unknown }).extra, undefined);
  });

  test('only a turn that broke off has run into a limit: on any other sheet it is dropped', () => {
    const limit = { kind: 'hours', resetsAt: T + 5000 };
    assert.deepEqual(limitOf(limit), limit);
    assert.equal(limitOf(limit, { phase: 'tool', ended: null, endId: null }), null, 'a turn that runs');
    assert.equal(limitOf(limit, { phase: 'thinking', ended: null, endId: null }), null);
    assert.equal(limitOf(limit, { phase: 'thinking' }), null, 'a turn that runs, on a sheet that still names the last end');
    assert.equal(limitOf(limit, { ended: 'completed', error: null }), null, 'a turn that ran to its end');
    assert.equal(limitOf(limit, { ended: 'interrupted', error: null }), null, 'a turn that was stopped');
    assert.equal(limitOf(limit, { ended: null }), null);
    assert.deepEqual(limitOf(limit, { error: 'server_error' }), limit, 'what the error is called is the word of the sender: the limit is told by itself');
    assert.deepEqual(clean([limited(limit, { id: 'session-8/agent-1', role: 'sub', parentId: 'session-8' })])![0].limit, limit, 'a helper runs into the limits of the same account');
  });
});

describe('cleanFacts: the gist of a report', () => {
  test('it is a few lines of plain text, or nothing', () => {
    assert.equal(reportOf('Готово. Всё работает.'), 'Готово. Всё работает.');
    assert.equal(reportOf('  Готово.  \r\n\r\n\t• раз\n\n\n• два   и   три  '), 'Готово.\n• раз\n• два и три', 'lines are trimmed, empty ones dropped, runs of spaces made one');
    for (const none of [undefined, null, '', '   ', '\n\n', 5, 0, true, ['Готово'], { text: 'Готово' }]) assert.equal(reportOf(none), null, JSON.stringify(none));
  });

  test('a report too long or too tall is cut: a message of the bot stays a message', () => {
    assert.equal(reportOf('я'.repeat(2000))!.length, 500);
    assert.equal(reportOf(`${'я'.repeat(499)}😀`)!.length, 499, 'not in the middle of a character');
    const tall = reportOf(Array.from({ length: 40 }, (_, i) => `строка ${i}`).join('\n'))!;
    assert.deepEqual(tall.split('\n'), ['строка 0', 'строка 1', 'строка 2', 'строка 3', 'строка 4', 'строка 5']);
    assert.equal(reportOf('\n'.repeat(5000) + 'Готово'), 'Готово');
  });

  test('what cannot be read is taken out: controls, and marks that turn the text around', () => {
    const turned = String.fromCodePoint(0x202E);
    const isolate = String.fromCodePoint(0x2066);
    const separator = String.fromCodePoint(0x2028);
    const bell = String.fromCodePoint(7);
    const nul = String.fromCodePoint(0);
    assert.equal(reportOf(`Го${turned}то${isolate}во`), 'Готово');
    assert.equal(reportOf(`раз${separator}два${bell}три${nul}четыре`), 'раз\nдва три четыре');
    const cleaned = reportOf(`${turned}${nul}${bell}`);
    assert.equal(cleaned, null);
  });

  test('only an agent whose turn ran to its end has a report: on any other sheet it is dropped', () => {
    assert.equal(reportOf('Готово'), 'Готово');
    assert.equal(reportOf('Готово', { phase: 'tool', ended: null, endId: null }), null, 'a turn that runs');
    assert.equal(reportOf('Готово', { phase: 'thinking', ended: null, endId: null }), null);
    assert.equal(reportOf('Готово', { ended: 'interrupted' }), null, 'a turn that was stopped');
    assert.equal(reportOf('Готово', { ended: 'error', error: 'rate_limit' }), null, 'a turn that broke off');
    assert.equal(reportOf('Готово', { ended: null }), null);
    assert.equal(clean([helper({ report: 'Готово' })])![0].report, null, 'a helper hands over to its agent, not to the person');
  });

  test('a report is text, whatever it says: nothing in it is taken for anything else', () => {
    for (const name of PROTOTYPE_NAMES) assert.equal(reportOf(name), name);
    const markup = '<b>Готово</b> & <a href="tg://user?id=1">нажмите</a>';
    assert.equal(reportOf(markup), markup, 'kept as it is: the bot writes it as text, not as markup (see test/bot.test.ts)');
  });
});

describe('cleanFacts: junk', () => {
  test('entries that are not fact sheets are dropped and the good ones keep their order', () => {
    const payload = [null, sheet({ id: 'a' }), 5, 'sheet', true, [], [sheet()], {}, sheet({ id: 'b' }), { id: 'c' }, [['id', 'd']], sheet({ id: 'e' })];
    assert.deepEqual(clean(payload)!.map(cleaned => cleaned.id), ['a', 'b', 'e']);
  });

  test('a sheet without a usable id, time, phase or role is dropped', () => {
    const broken = {
      'no id': { id: undefined },
      'empty id': { id: '' },
      'numeric id': { id: 42 },
      'id as a list': { id: ['session-1'] },
      'id as an object': { id: { value: 'session-1' } },
      'no lastEventAt': { lastEventAt: undefined },
      'lastEventAt as text': { lastEventAt: String(T) },
      'lastEventAt as a date': { lastEventAt: new Date(T).toISOString() },
      'lastEventAt zero': { lastEventAt: 0 },
      'lastEventAt negative': { lastEventAt: -T },
      'lastEventAt null': { lastEventAt: null },
      'lastEventAt as a list': { lastEventAt: [T] },
      'no phase': { phase: undefined },
      'no role': { role: undefined },
      'role as a list': { role: ['main'] },
    };
    for (const [what, overrides] of Object.entries(broken)) {
      assert.deepEqual(clean([sheet(overrides)]), [], what);
    }
    assert.deepEqual(cleanFacts(JSON.parse(`[${JSON.stringify(sheet()).replace(`"lastEventAt":${T - 4000}`, '"lastEventAt":1e999')}]`), 0), [], 'lastEventAt beyond any number');
  });

  test('unknown phases and roles drop the sheet, the known ones are kept', () => {
    for (const phase of PHASES) assert.equal(cleanOne({ phase }).phase, phase);
    for (const role of ['main', 'sub']) assert.equal(cleanOne({ role }).role, role);
    for (const phase of ['working', 'DONE', 'Thinking', ' tool', '', 5, true, null, ['done'], { name: 'done' }, ...PROTOTYPE_NAMES]) {
      assert.deepEqual(clean([sheet({ phase })]), [], `phase ${JSON.stringify(phase)}`);
    }
    for (const role of ['admin', 'MAIN', 'main ', '', 1, true, null, ...PROTOTYPE_NAMES]) {
      assert.deepEqual(clean([sheet({ role })]), [], `role ${JSON.stringify(role)}`);
    }
  });

  test('unknown kinds of work are dropped, the known ones are kept', () => {
    for (const kind of KINDS) {
      const cleaned = cleanOne({ activity: call({ kind }), pending: [call({ kind })], recent: [call({ kind })] });
      assert.equal(cleaned.activity!.kind, kind);
      assert.equal(cleaned.pending[0].kind, kind);
      assert.equal(cleaned.recent[0].kind, kind);
    }
    const unknown = ['hack', 'CODE', 'code ', '', 7, true, null, ['code'], { name: 'code' }, ...PROTOTYPE_NAMES];
    for (const kind of unknown) {
      const cleaned = cleanOne({
        activity: call({ kind }),
        pending: [call({ at: T - 3 }), call({ kind }), call({ at: T - 1 })],
        recent: [call({ kind }), call({ at: T - 2 }), call({ kind })],
      });
      assert.equal(cleaned.activity, null, `activity of kind ${JSON.stringify(kind)}`);
      assert.deepEqual(cleaned.pending.map(item => item.at), [T - 3, T - 1], `pending of kind ${JSON.stringify(kind)}`);
      assert.deepEqual(cleaned.recent.map(item => item.at), [T - 2], `recent of kind ${JSON.stringify(kind)}`);
    }
  });

  test('things that are not activities are dropped from the lists', () => {
    const cleaned = cleanOne({
      activity: 'Edit app.js',
      pending: [null, 5, 'call', [], [call()], {}, call({ at: T - 1 })],
      recent: { 0: call(), length: 1 },
    });
    assert.equal(cleaned.activity, null);
    assert.deepEqual(cleaned.pending.map(item => item.at), [T - 1]);
    assert.deepEqual(cleaned.recent, []);
    assert.deepEqual(cleanOne({ pending: 'none', recent: 7 }).pending, []);
    assert.deepEqual(cleanOne({ pending: null, recent: null }).recent, []);
  });

  test('an unknown ending becomes null, the known ones are kept', () => {
    for (const ended of ENDINGS) assert.equal(cleanOne({ phase: 'done', ended }).ended, ended);
    for (const ended of ['finished', 'COMPLETED', '', 1, true, ['error'], {}, ...PROTOTYPE_NAMES]) {
      const cleaned = cleanOne({ phase: 'done', ended });
      assert.equal(cleaned.ended, null, `ended ${JSON.stringify(ended)}`);
    }
  });

  test('fields of the wrong type become null or false, never the junk itself', () => {
    const junk: unknown[] = [5, 0, true, false, {}, [], ['text'], { toString: 'text' }, ''];
    for (const value of junk) {
      const overrides = Object.fromEntries(TEXT_FIELDS.map(name => [name, value]));
      const cleaned = clean([sheet({ ...overrides, activity: call({ tool: value, detail: value }) }), helper({ parentId: value })])!;
      assert.equal(cleaned.length, 2, `junk ${JSON.stringify(value)}`);
      for (const name of TEXT_FIELDS) assert.equal(cleaned[0][name], null, `${name} = ${JSON.stringify(value)}`);
      assert.equal(cleaned[0].activity!.tool, null);
      assert.equal(cleaned[0].activity!.detail, null);
      assert.equal(cleaned[0].activity!.detailType, null, 'no detail, no type of detail');
      assert.equal(cleaned[1].parentId, null);
      cleaned.forEach(assertSheetShape);
    }
    for (const value of ['true', 'yes', 1, {}, [], [true], null]) {
      const cleaned = cleanOne({ finished: value, activity: call({ failed: value }) });
      assert.equal(cleaned.finished, false, `finished = ${JSON.stringify(value)}`);
      assert.equal(cleaned.activity!.failed, false, `failed = ${JSON.stringify(value)}`);
    }
    assert.equal(cleanOne({ finished: true }).finished, true);
    assert.equal(cleanOne({ activity: call({ failed: true }) }).activity!.failed, true);
  });

  test('a detail of an unknown type is never passed off as a file name', () => {
    for (const detailType of ['FILE', 'File', 'path', '', 5, true, null, undefined, ['file'], { type: 'file' }, ...PROTOTYPE_NAMES]) {
      const cleaned = cleanOne({ activity: call({ detail: 'something', detailType }) });
      assertSheetShape(cleaned);
      assert.notEqual(cleaned.activity!.detailType, 'file', JSON.stringify(detailType));
    }
    assert.equal(cleanOne({ activity: call({ detail: 'app.js', detailType: 'file' }) }).activity!.detailType, 'file');
    assert.equal(cleanOne({ activity: call({ detail: 'npm test', detailType: 'text' }) }).activity!.detailType, 'text');
  });

  test('the parent is kept for helpers only', () => {
    assert.equal(cleanOne({ role: 'main', parentId: 'session-9' }).parentId, null);
    assert.equal(cleanOne({ role: 'sub', parentId: 'session-9' }).parentId, 'session-9');
    assert.equal(cleanOne({ role: 'sub', parentId: null }).parentId, null);
  });

  test('retry counters must be whole and not negative; a retry that is not a record is no retry', () => {
    assert.deepEqual(cleanOne({ apiRetry: { attempt: 3, max: 10, at: T } }).apiRetry, { attempt: 3, max: 10, at: T });
    for (const value of [-1, 1.5, '3', true, [3], {}, null]) {
      const cleaned = cleanOne({ apiRetry: { attempt: value, max: value, at: T } });
      assert.deepEqual(cleaned.apiRetry, { attempt: null, max: null, at: T }, JSON.stringify(value));
    }
    for (const value of [null, 0, 3, true, 'retrying', '']) {
      assert.equal(cleanOne({ apiRetry: value }).apiRetry, null, JSON.stringify(value));
    }
  });
});

describe('cleanFacts: sizes', () => {
  test('over-long strings are clipped', () => {
    const long = 'x'.repeat(100000);
    const longCall = call({ tool: long, detail: long });
    const cleaned = clean([
      sheet({ id: long, title: long, agentType: long, project: long, branch: long, model: long, entrypoint: long, error: long, activity: longCall, pending: [longCall], recent: [longCall] }),
      helper({ parentId: long }),
    ])!;
    assert.equal(cleaned.length, 2);
    let strings = 0;
    everyString(cleaned, value => {
      strings++;
      assert.ok(value.length <= MAX_TEXT, `a string of ${value.length} characters got through`);
      assert.ok(long.startsWith(value) || value.length < 40, 'a clipped string is the beginning of the original');
    });
    assert.ok(strings > 20);
    for (const name of ['id', ...TEXT_FIELDS] as const) assert.ok(cleaned[0][name]!.length > 0 && long.startsWith(cleaned[0][name]!), name);
    for (const item of [cleaned[0].activity, cleaned[0].pending[0], cleaned[0].recent[0]]) {
      assert.ok(long.startsWith(item!.tool!) && long.startsWith(item!.detail!));
    }
    assert.ok(long.startsWith(cleaned[1].parentId!));
    cleaned.forEach(assertSheetShape);
  });

  test('clipping does not cut a character in half', () => {
    for (let lead = 0; lead < 2; lead++) {
      const long = 'x'.repeat(lead) + '😀'.repeat(400);
      const longCall = call({ tool: long, detail: long });
      const cleaned = clean([sheet({ id: long, title: long, agentType: long, project: long, branch: long, model: long, entrypoint: long, error: long, activity: longCall }), helper({ parentId: long })]);
      everyString(cleaned, value => assert.ok(value.isWellFormed(), `${JSON.stringify(value.slice(-3))} ends with half a character`));
    }
  });

  test('the lists are capped', () => {
    const many = Array.from({ length: 500 }, (_, index) => sheet({ id: `session-${index}` }));
    const cleaned = clean(many)!;
    assert.ok(cleaned.length > 0 && cleaned.length <= MAX_AGENTS, `${cleaned.length} fact sheets`);
    assert.deepEqual(cleaned.map(item => item.id), many.slice(0, cleaned.length).map(item => item.id), 'the first sheets are the ones kept (the collector sends the most active first)');

    const calls = Array.from({ length: 300 }, (_, index) => call({ at: T - 1000 + index }));
    const crowded = cleanOne({ pending: calls, recent: calls });
    assert.ok(crowded.pending.length > 0 && crowded.pending.length <= MAX_PENDING, `${crowded.pending.length} pending calls`);
    assert.ok(crowded.recent.length > 0 && crowded.recent.length <= MAX_RECENT, `${crowded.recent.length} recent activities`);
    for (const list of [crowded.pending, crowded.recent]) {
      const times = list.map(item => item.at);
      assert.deepEqual(times, [...times].sort((a, b) => a - b), 'the order is kept');
      assert.equal(times[times.length - 1], T - 1000 + 299, 'the latest entry is kept: it is what the agent is doing now');
    }
  });

  test('a full recent list of a genuine collector fits', () => {
    const recent = Array.from({ length: 14 }, (_, index) => call({ at: T - 14000 + index * 1000 }));
    assert.deepEqual(cleanOne({ recent }).recent, recent);
  });
});

describe('cleanFacts: prototype keys', () => {
  const hostile = () => JSON.parse(`[{
    "__proto__": {"polluted": "yes", "title": "from the prototype", "isAdmin": true},
    "constructor": {"prototype": {"polluted": "yes"}},
    "prototype": {"polluted": "yes"},
    "id": "session-1", "role": "main", "phase": "tool", "lastEventAt": ${T},
    "activity": {"__proto__": {"polluted": "yes", "detail": "from the prototype"}, "constructor": {"prototype": {"polluted": "yes"}}, "kind": "code", "at": ${T}},
    "pending": [
      {"id": "call-0", "__proto__": {"kind": "ask", "at": ${T}, "detail": "from the prototype"}},
      {"id": "call-1", "kind": "code", "at": ${T}, "__proto__": {"failed": true}, "constructor": "x"}
    ],
    "recent": {"__proto__": [], "length": 1, "0": {"kind": "code", "at": ${T}}},
    "apiRetry": {"__proto__": {"attempt": 3, "max": 5}, "constructor": {"prototype": {"polluted": "yes"}}, "at": ${T}}
  }]`);

  test('__proto__ and constructor keys leak nothing into the result', () => {
    const cleaned = cleanFacts(hostile(), 0)!;
    assert.equal(cleaned.length, 1);
    assertSheetShape(cleaned[0]);
    assert.equal(cleaned[0].title, null);
    assert.equal(cleaned[0].activity!.detail, null);
    assert.equal(cleaned[0].pending.length, 1, 'a call whose kind exists only under __proto__ is not a call');
    assert.equal(cleaned[0].pending[0].failed, false);
    assert.deepEqual(cleaned[0].recent, []);
    assert.deepEqual(cleaned[0].apiRetry, { attempt: null, max: null, at: T });
    assert.ok(!JSON.stringify(cleaned).includes('polluted'));
    assert.ok(!JSON.stringify(cleaned).includes('from the prototype'));
    for (const value of [cleaned[0], cleaned[0].activity, cleaned[0].pending[0], cleaned[0].apiRetry]) {
      assert.equal((value as Record<string, unknown>).polluted, undefined);
      assert.equal((value as Record<string, unknown>).isAdmin, undefined);
      assert.equal(value!.constructor, Object);
    }
  });

  test('nothing is written to Object.prototype or Array.prototype', () => {
    cleanFacts(hostile(), 0);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(([] as { polluted?: unknown }).polluted, undefined);
    assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
    assert.equal((Object.prototype as Record<string, unknown>).isAdmin, undefined);
  });

  test('a sheet described only through __proto__ is not a sheet', () => {
    const payload = JSON.parse(`[{"__proto__": ${JSON.stringify(sheet())}}, {"constructor": ${JSON.stringify(sheet())}}]`);
    assert.deepEqual(cleanFacts(payload, 0), []);
  });

  test('names of Object.prototype members are just text in the free fields', () => {
    for (const name of PROTOTYPE_NAMES) {
      const overrides = Object.fromEntries(TEXT_FIELDS.map(field => [field, name]));
      const cleaned = clean([sheet({ ...overrides, id: name, activity: call({ tool: name, detail: name }) }), helper({ parentId: name })])!;
      cleaned.forEach(assertSheetShape);
      assert.equal(cleaned[0].id, name);
      assert.equal(cleaned[0].activity!.tool, name);
      assert.equal(cleaned[1].parentId, name);
    }
  });
});

describe('cleanFacts: clocks', () => {
  const stamped = () => sheet({
    lastEventAt: T + 100,
    turnStartedAt: T + 200,
    activity: call({ at: T + 300 }),
    pending: [call({ at: T + 400 }), call({ at: T + 500 })],
    recent: [call({ at: T + 600 }), call({ at: T + 700 }), call({ at: T + 800 })],
    apiRetry: { attempt: 1, max: 10, at: T + 900 },
  });

  const moments = (cleaned: Fact): Record<string, number | number[]> => ({
    lastEventAt: cleaned.lastEventAt,
    turnStartedAt: cleaned.turnStartedAt!,
    activity: cleaned.activity!.at,
    pending: cleaned.pending.map(item => item.at),
    recent: cleaned.recent.map(item => item.at),
    apiRetry: cleaned.apiRetry!.at!,
  });

  test('every timestamp is moved by the shift', () => {
    for (const shift of [0, 1, -1, 5000, -5000, 3600e3, -86400e3, 123456789]) {
      const [cleaned] = clean([stamped()], shift)!;
      assert.deepEqual(moments(cleaned), {
        lastEventAt: T + 100 + shift,
        turnStartedAt: T + 200 + shift,
        activity: T + 300 + shift,
        pending: [T + 400 + shift, T + 500 + shift],
        recent: [T + 600 + shift, T + 700 + shift, T + 800 + shift],
        apiRetry: T + 900 + shift,
      }, `shift ${shift}`);
    }
  });

  test('nothing else is changed by the shift', () => {
    const strip = (cleaned: ReturnType<typeof clean>) => JSON.parse(JSON.stringify(cleaned, (key, value) => (['at', 'lastEventAt', 'turnStartedAt', 'endedAt'].includes(key) ? undefined : value)));
    assert.deepEqual(strip(clean([stamped(), helper()], 98765)), strip(clean([stamped(), helper()], 0)));
  });

  test('the moment a turn ended at is moved like the others, and is said of a turn that is over alone', () => {
    const over = { phase: 'done', ended: 'completed', endId: 'end-1' };
    for (const shift of [0, 5000, -86400e3]) {
      assert.equal(cleanOne({ ...over, endedAt: T + 150 }, shift).endedAt, T + 150 + shift, `shift ${shift}`);
    }
    for (const phase of ['tool', 'thinking', 'unknown']) assert.equal(cleanOne({ phase, endedAt: T + 150 }).endedAt, null, `a turn that is ${phase}`);
    // (a collector of an earlier version does not say it; and what is no moment is not known either)
    for (const endedAt of [undefined, null, 0, -5, String(T), '2027-01-15', true, [T], {}]) {
      const cleaned = cleanOne({ ...over, endedAt });
      assert.equal(cleaned.endedAt, null, `endedAt = ${JSON.stringify(endedAt)}`);
      assertSheetShape(cleaned);
    }
  });

  test('a shift with a fraction moves the timestamps by that much, to the millisecond', () => {
    const [cleaned] = clean([stamped()], 1234.4)!;
    const expected = moments(clean([stamped()], 0)![0]);
    const got = moments(cleaned);
    for (const [name, value] of Object.entries(expected)) {
      for (const [index, moment] of [value].flat().entries()) {
        assert.ok(Math.abs([got[name]].flat()[index] - (moment + 1234.4)) <= 0.5, name);
      }
    }
  });

  test('an activity without a usable time is dropped, a turn start without one becomes null', () => {
    for (const at of [undefined, null, 0, -5, String(T), '2027-01-15', true, [T], {}]) {
      const cleaned = cleanOne({ activity: call({ at }), pending: [call({ at }), call({ at: T - 1 })], recent: [call({ at })], turnStartedAt: at });
      assert.equal(cleaned.activity, null, `at = ${JSON.stringify(at)}`);
      assert.deepEqual(cleaned.pending.map(item => item.at), [T - 1]);
      assert.deepEqual(cleaned.recent, []);
      assert.equal(cleaned.turnStartedAt, null);
      assertSheetShape(cleaned);
    }
  });

  test('a shift that is not a finite number never yields unusable timestamps', () => {
    for (const shift of [NaN, Infinity, -Infinity, undefined]) {
      let cleaned;
      try {
        cleaned = cleanFacts(wire([stamped()]), shift!);
      } catch (err) {
        continue; // refusing such a shift is a fine answer
      }
      everyNumber(cleaned, value => assert.ok(Number.isFinite(value), `shift ${shift} gave the timestamp ${value}`));
    }
  });
});

describe('cleanFacts: the result', () => {
  test('holds only the documented fields', () => {
    const extra = { secret: 'do not pass', cwd: 'C:\\Users\\ivan\\projects\\shop', prompt: 'the whole prompt', env: { TOKEN: 'x' }, nested: [{ deep: true }], 0: 'zero' };
    const payload = [
      { ...sheet(), ...extra, activity: { ...call(), ...extra }, pending: [{ ...call(), ...extra }], recent: [{ ...call(), ...extra }], apiRetry: { attempt: 1, max: 2, at: T, ...extra } },
      { ...helper(), ...extra },
    ];
    const cleaned = clean(payload)!;
    assert.equal(cleaned.length, 2);
    cleaned.forEach(assertSheetShape);
    const json = JSON.stringify(cleaned);
    for (const word of ['secret', 'do not pass', 'cwd', 'ivan', 'prompt', 'TOKEN', 'nested', 'deep', 'zero']) {
      assert.ok(!json.includes(word), `"${word}" got through`);
    }
  });

  test('every sheet that gets through has the documented shape, whatever was sent', () => {
    const odd = [null, undefined, 0, 1, -1, 1.5, T, '', 'x', 'main', 'done', 'code', true, false, [], {}, [1], { at: T, kind: 'code' }, ...PROTOTYPE_NAMES];
    const names = [...FACT_FIELDS, 'at', 'kind', 'tool', 'detail', 'detailType', 'failed', 'attempt', 'max'];
    let state = 12345;
    const random = () => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return state / 4294967296;
    };
    const pick = <Item>(list: Item[]) => list[Math.floor(random() * list.length)];
    let kept = 0;
    for (let round = 0; round < 3000; round++) {
      const base = wire(sheet());
      for (let change = 0; change < 4; change++) {
        const targets = [base, base, base.activity, base.pending?.[0], base.recent?.[0], base.apiRetry];
        const target = pick(targets.filter(item => item && typeof item === 'object' && !Array.isArray(item)));
        // a request body is a tree: every odd value is put in as a copy, so no object ends up inside itself
        target[pick(names)] = structuredClone(pick(odd));
      }
      const cleaned = clean([base], pick([0, 250, -250]));
      assert.ok(Array.isArray(cleaned));
      cleaned.forEach(assertSheetShape);
      kept += cleaned.length;
    }
    assert.ok(kept > 500, 'the check is not vacuous');
  });

  test('does not share objects with what was sent', () => {
    const payload = wire([sheet()]);
    const cleaned = cleanFacts(payload, 0);
    const before = JSON.stringify(cleaned);
    payload[0].title = 'changed afterwards';
    payload[0].activity.detail = 'changed afterwards';
    payload[0].pending.length = 0;
    payload[0].recent[0].kind = 'ask';
    payload[0].apiRetry.attempt = 99;
    assert.equal(JSON.stringify(cleaned), before);
  });
});
