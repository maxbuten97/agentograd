/**
 * relay/notifier.ts: which changes in a person's town deserve a Telegram message.
 * The notifier is given the real functions of the browser side, as the relay will do.
 */

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';

import { createNotifier } from '../relay/notifier.ts';
import { loadTown } from '../relay/town.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import type { News } from '../relay/notifier.ts';
import type { Activity, Ending, Fact, Kind, Question, Weather } from '../types/facts.ts';

const T0 = 1800000000000;
const SEC = 1000;
const MIN = 60 * SEC;
const MIN_TURN_MS = 30 * SEC;

const unwatched = { watched: false };
const watched = { watched: true };

/** Names that exist on every object: a table looked up with them answers with a function. */
const PROTOTYPE_NAMES = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'];

let deps: Awaited<ReturnType<typeof loadTown>>;
/** How long an instant call must be pending before it is taken for a wait for approval. */
let hintMs: number;

before(async () => {
  deps = await loadTown();
  hintMs = deps.tiers.blockedHintMs;
});

const notifierWith = (options: { minTurnMs?: number } = {}) => inWords(createNotifier({ ...deps, minTurnMs: MIN_TURN_MS, ...options }));

/** A tool call; like a real one it has an id of its own (here made of what tells the test's calls apart). */
const call = (kind: Kind, tool: string, at: number, detail: string | null = null, detailType: 'file' | 'text' = 'text'): Activity => ({ id: `${tool}@${at}`, kind, tool, detail, detailType: detail === null ? null : detailType, at, failed: false });

/** A fact sheet as server/sessionState.ts toFact builds it. */
const sheet = (overrides: Partial<Fact> = {}) => ({
  id: 'session-1',
  role: 'main',
  parentId: null,
  title: 'Fix the login form',
  agentType: null,
  finished: false,
  project: 'shop',
  branch: 'main',
  model: 'claude-fable-5-2',
  entrypoint: 'cli',
  phase: 'thinking',
  ended: null,
  endedAt: null,
  error: null,
  activity: null,
  pending: [] as Activity[],
  apiRetry: null,
  lastEventAt: T0,
  turnStartedAt: T0,
  recent: [] as Activity[],
  ...overrides,
} as Fact);

/** The model is generating: a turn is running. */
const thinking = (lastEventAt: number, overrides: Partial<Fact> = {}) => sheet({ phase: 'thinking', lastEventAt, ...overrides });

/** Tool calls that have no result yet. */
const calling = (calls: Activity[], overrides: Partial<Fact> = {}) => sheet({
  phase: 'tool', pending: calls, activity: calls[calls.length - 1], recent: calls, lastEventAt: Math.max(...calls.map(item => item.at)), ...overrides,
});

/** The turn is over: it ended with the last entry of the session, unless said otherwise. */
const ended = (how: Ending, lastEventAt: number, overrides: Partial<Fact> = {}) => sheet({ phase: 'done', ended: how, endedAt: lastEventAt, lastEventAt, ...overrides });

const helperOf = (parentId: string, finished: boolean, lastEventAt: number) => sheet({
  id: `${parentId}/agent-7`, role: 'sub', parentId, finished, title: 'Look for usages', agentType: 'Explore',
  phase: finished ? 'done' : 'thinking', ended: finished ? 'completed' : null, lastEventAt, turnStartedAt: null,
});

const kindOf = (message: string) => (
  message.startsWith('❓') ? 'question'
    : message.startsWith('🔐') ? 'approval'
      : message.startsWith('✅') ? 'finished'
        : message.startsWith('⚠') ? 'error'
          : `unknown: ${message}`
);
const kinds = (messages: Array<string | undefined> | undefined) => (messages as string[] | undefined)!.map(kindOf);

/** What arrives at the relay: the value after a trip through JSON and the sanitizer. */
const received = (sheets: Fact[]) => cleanFacts(JSON.parse(JSON.stringify(sheets)), 0)!;

describe('notifier: questions', () => {
  const question = (at: number) => call('ask', 'AskUserQuestion', at, 'Which database should I use?');

  test('a pending question gives one message that names the project and the question', () => {
    const notifier = notifierWith();
    const messages = notifier.review('u1', [calling([question(T0)])], T0 + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['question']);
    assert.ok(messages[0]!.includes('shop'), messages[0]);
    assert.ok(messages[0]!.includes('Which database should I use?'), messages[0]);
  });

  test('the question is not repeated on later reviews', () => {
    const notifier = notifierWith();
    const asked = calling([question(T0)]);
    assert.deepEqual(kinds(notifier.review('u1', [asked], T0 + SEC, unwatched)), ['question']);
    for (const later of [SEC + 1, 2 * SEC, 16 * SEC, MIN, 5 * MIN, 19 * MIN]) {
      assert.deepEqual(notifier.review('u1', [asked], T0 + later, unwatched), [], `after ${later} ms`);
    }
  });

  test('a new pending question gives a new message', () => {
    const notifier = notifierWith();
    assert.deepEqual(kinds(notifier.review('u1', [calling([call('ask', 'AskUserQuestion', T0, 'First question?')])], T0 + SEC, unwatched)), ['question']);
    // answered: the model goes on
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 10 * SEC)], T0 + 11 * SEC, unwatched), []);
    const second = calling([call('ask', 'AskUserQuestion', T0 + 20 * SEC, 'Second question?')]);
    const messages = notifier.review('u1', [second], T0 + 21 * SEC, unwatched);
    assert.deepEqual(kinds(messages), ['question']);
    assert.ok(messages[0]!.includes('Second question?'), messages[0]);
    assert.deepEqual(notifier.review('u1', [second], T0 + 22 * SEC, unwatched), []);
  });

  test('a question that directly follows another one gives a new message too', () => {
    const notifier = notifierWith();
    assert.deepEqual(kinds(notifier.review('u1', [calling([question(T0)])], T0 + SEC, unwatched)), ['question']);
    assert.deepEqual(kinds(notifier.review('u1', [calling([question(T0 + 5 * SEC)])], T0 + 6 * SEC, unwatched)), ['question']);
  });

  test('a question is reported while other calls are pending beside it', () => {
    const notifier = notifierWith();
    const busy = calling([call('terminal', 'Bash', T0, 'npm test'), question(T0), call('code', 'Edit', T0, 'app.js', 'file')]);
    assert.deepEqual(kinds(notifier.review('u1', [busy], T0 + SEC, unwatched)), ['question']);
    assert.deepEqual(notifier.review('u1', [busy], T0 + hintMs + SEC, unwatched), [], 'and it is not taken for a wait for approval later');
  });

  test('a question whose text and project the collector withheld is still reported', () => {
    const notifier = notifierWith();
    const messages = notifier.review('u1', [calling([call('ask', 'AskUserQuestion', T0)], { project: null, title: null, branch: null })], T0 + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['question']);
    assert.doesNotMatch(messages[0]!, /null|undefined/);
  });
});

describe('notifier: waiting for approval', () => {
  const held: Array<[Kind, string, string, 'file' | 'text']> = [
    ['code', 'Edit', 'app.js', 'file'],
    ['research', 'Read', 'README.md', 'file'],
    ['plan', 'TodoWrite', 'Write the tests', 'text'],
  ];

  for (const [kind, tool, detail, detailType] of held) {
    test(`a pending ${kind} call gives the approval message only after blockedHintMs`, () => {
      const notifier = notifierWith();
      const waiting = calling([call(kind, tool, T0, detail, detailType)]);
      assert.deepEqual(notifier.review('u1', [waiting], T0 + 1, unwatched), []);
      assert.deepEqual(notifier.review('u1', [waiting], T0 + hintMs / 2, unwatched), []);
      assert.deepEqual(notifier.review('u1', [waiting], T0 + hintMs - 1, unwatched), []);
      const messages = notifier.review('u1', [waiting], T0 + hintMs + 1, unwatched);
      assert.deepEqual(kinds(messages), ['approval']);
      assert.ok(messages[0]!.includes('shop'), messages[0]);
      assert.ok(messages[0]!.includes(detail), messages[0]);
      assert.deepEqual(notifier.review('u1', [waiting], T0 + hintMs + 2, unwatched), []);
      assert.deepEqual(notifier.review('u1', [waiting], T0 + 5 * MIN, unwatched), []);
    });
  }

  test('several instant calls held together give one message', () => {
    const notifier = notifierWith();
    const waiting = calling([call('research', 'Read', T0, 'a.js', 'file'), call('research', 'Read', T0, 'b.js', 'file'), call('code', 'Edit', T0 + 1, 'c.js', 'file')]);
    assert.deepEqual(kinds(notifier.review('u1', [waiting], T0 + hintMs + SEC, unwatched)), ['approval']);
    assert.deepEqual(notifier.review('u1', [waiting], T0 + hintMs + 2 * SEC, unwatched), []);
  });

  test('nothing is inferred while a slow call runs beside the instant one', () => {
    const notifier = notifierWith();
    const waiting = calling([call('code', 'Edit', T0, 'app.js', 'file'), call('terminal', 'Bash', T0, 'npm test')]);
    for (const later of [SEC, hintMs + SEC, 5 * MIN]) {
      assert.deepEqual(notifier.review('u1', [waiting], T0 + later, unwatched), [], `after ${later} ms`);
    }
  });

  test('a long call of another kind is not taken for a wait for approval', () => {
    for (const [kind, tool] of [['terminal', 'Bash'], ['web', 'WebFetch'], ['delegate', 'Agent'], ['integration', 'mcp__github__create_issue'], ['report', 'Artifact'], ['other', 'Skill']] as Array<[Kind, string]>) {
      const notifier = notifierWith();
      const waiting = calling([call(kind, tool, T0, 'something long')]);
      for (const later of [SEC, hintMs + SEC, 10 * MIN]) {
        assert.deepEqual(notifier.review('u1', [waiting], T0 + later, unwatched), [], `${kind} after ${later} ms`);
      }
    }
  });

  test('the next held call gives a new message', () => {
    const notifier = notifierWith();
    const first = calling([call('code', 'Edit', T0, 'app.js', 'file')]);
    assert.deepEqual(kinds(notifier.review('u1', [first], T0 + hintMs + SEC, unwatched)), ['approval']);
    // approved: the turn goes on, and a minute later another edit is held
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 30 * SEC)], T0 + 31 * SEC, unwatched), []);
    const second = calling([call('code', 'Write', T0 + MIN, 'new.js', 'file')]);
    assert.deepEqual(notifier.review('u1', [second], T0 + MIN + SEC, unwatched), []);
    const messages = notifier.review('u1', [second], T0 + MIN + hintMs + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['approval']);
    assert.ok(messages[0]!.includes('new.js'), messages[0]);
  });
});

describe('notifier: the end of a turn', () => {
  test('a turn seen running and then completed gives one finished message', () => {
    const notifier = notifierWith();
    assert.deepEqual(notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched), []);
    const done = ended('completed', T0 + 45 * SEC);
    const messages = notifier.review('u1', [done], T0 + 46 * SEC, unwatched);
    assert.deepEqual(kinds(messages), ['finished']);
    assert.ok(messages[0]!.includes('shop'), messages[0]);
    for (const later of [47 * SEC, 2 * MIN, 10 * MIN, 3 * 60 * MIN]) {
      assert.deepEqual(notifier.review('u1', [done], T0 + later, unwatched), [], `after ${later} ms`);
    }
  });

  test('where two sessions of one project are in the town, every piece of news says which of them it is about, and says the title once', () => {
    const notifier = notifierWith();
    const catalog = { id: '59799a45-1', title: 'Корзина V3', branch: 'feat/catalog-v2' };
    const handover = { id: '6d55d857-1', title: 'Проверка оплаты for_backend', branch: 'feat/catalog-v2' };
    assert.deepEqual(notifier.review('u1', [thinking(T0 + SEC, catalog), thinking(T0 + SEC, handover)], T0 + 2 * SEC, unwatched), []);

    // a turn has ended: the name says the title, so the title has no line of its own under it
    const done = ended('completed', T0 + 45 * SEC, catalog);
    const [finished, ...rest] = notifier.review('u1', [done, thinking(T0 + 45 * SEC, handover)], T0 + 46 * SEC, unwatched);
    assert.deepEqual(rest, []);
    assert.equal(finished, '✅ shop · Корзина V3: ход закончен');
    // a question of the other
    const asking = calling([call('ask', 'AskUserQuestion', T0 + 50 * SEC, 'Что берём следующим?')], handover);
    assert.deepEqual(notifier.review('u1', [done, asking], T0 + 51 * SEC, unwatched), ['❓ shop · Проверка оплаты for_backend: ждёт вашего ответа\nЧто берём следующим?']);
    // and its answer to a letter
    const answered = ended('completed', T0 + 70 * SEC, { ...handover, letter: 'letter-1', answer: 'Беру второе.' });
    assert.deepEqual(notifier.review('u1', [done, answered], T0 + 71 * SEC, unwatched), ['💬 shop · Проверка оплаты for_backend:\nБеру второе.']);

    // one of the two has left the town: the other is called by its project again, with its title on a line of its own
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 80 * SEC, catalog)], T0 + 81 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('u1', [ended('completed', T0 + 125 * SEC, catalog)], T0 + 126 * SEC, unwatched), ['✅ shop: ход закончен за 2 мин\nКорзина V3']);
  });

  test('a title too long to be said whole in a name is said whole under it, as the title of a session always was', () => {
    const notifier = notifierWith();
    const long = 'Очень длинный заголовок сессии, который не помещается в имя целиком и потому режется';
    const one = { id: 's1', title: long };
    const two = { id: 's2', title: 'Короткий' };
    notifier.review('u1', [thinking(T0 + SEC, one), thinking(T0 + SEC, two)], T0 + 2 * SEC, unwatched);
    const [finished] = notifier.review('u1', [ended('completed', T0 + 45 * SEC, one), thinking(T0 + 45 * SEC, two)], T0 + 46 * SEC, unwatched);
    assert.equal(finished, `✅ shop · ${long.slice(0, 47)}…: ход закончен\n${long}`);
  });

  test('a turn seen running with a tool call and then completed gives the message as well', () => {
    const notifier = notifierWith();
    assert.deepEqual(notifier.review('u1', [calling([call('terminal', 'Bash', T0 + SEC, 'npm test')])], T0 + 2 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + 45 * SEC)], T0 + 46 * SEC, unwatched)), ['finished']);
  });

  test('only a turn that lasted at least minTurnMs is reported', () => {
    for (const [lasted, expected] of [[SEC, []], [MIN_TURN_MS - 1, []], [MIN_TURN_MS, ['finished']], [MIN_TURN_MS + 1, ['finished']], [10 * MIN, ['finished']]] as Array<[number, string[]]>) {
      const notifier = notifierWith();
      notifier.review('u1', [thinking(T0 + 1)], T0 + 2, unwatched);
      const messages = notifier.review('u1', [ended('completed', T0 + lasted)], T0 + lasted + SEC, unwatched);
      assert.deepEqual(kinds(messages), expected, `a turn of ${lasted} ms`);
    }
  });

  test('the message says how long the turn took, counted from where the turn began', () => {
    const notifier = notifierWith();
    // first seen four minutes into a turn that began at T0
    notifier.review('u1', [thinking(T0 + 4 * MIN)], T0 + 4 * MIN + SEC, unwatched);
    const messages = notifier.review('u1', [ended('completed', T0 + 5 * MIN)], T0 + 5 * MIN + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['finished']);
    assert.match(messages[0]!, /ход закончен за 5 мин/);
  });

  test('a turn whose beginning the collector did not read is reported without a duration', () => {
    const notifier = notifierWith();
    const midway = { turnStartedAt: null };
    notifier.review('u1', received([thinking(T0 + 20 * MIN, midway)]), T0 + 20 * MIN, unwatched);
    const messages = notifier.review('u1', received([ended('completed', T0 + 25 * MIN, midway)]), T0 + 25 * MIN + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['finished']);
    assert.ok(messages[0]!.includes('shop'), messages[0]);
    assert.doesNotMatch(messages[0]!, / за |мин/, 'five minutes is how long it was watched, not how long it took');
  });

  test('such a turn is reported once it was seen running for minTurnMs', () => {
    const midway = { turnStartedAt: null };
    for (const [seenFor, expected] of [[SEC, []], [MIN_TURN_MS - 1, []], [MIN_TURN_MS, ['finished']], [10 * MIN, ['finished']]] as Array<[number, string[]]>) {
      const notifier = notifierWith();
      notifier.review('u1', [thinking(T0, midway)], T0, unwatched);
      const messages = notifier.review('u1', [ended('completed', T0 + seenFor, midway)], T0 + seenFor + SEC, unwatched);
      assert.deepEqual(kinds(messages), expected, `seen running for ${seenFor} ms`);
    }
  });

  test('a waiting call whose subject the collector withheld is still named in full words', () => {
    const notifier = notifierWith();
    const held = calling([call('research', 'Read', T0)]);
    const messages = notifier.review('u1', [held], T0 + hintMs + SEC, unwatched);
    assert.deepEqual(kinds(messages), ['approval']);
    assert.ok(messages[0]!.endsWith('\nЧитает файл'), messages[0]);
  });

  test('minTurnMs is taken from the options', () => {
    const notifier = notifierWith({ minTurnMs: 5 * MIN });
    notifier.review('u1', [thinking(T0 + 1)], T0 + 2, unwatched);
    assert.deepEqual(notifier.review('u1', [ended('completed', T0 + 4 * MIN)], T0 + 4 * MIN + SEC, unwatched), []);
    notifier.review('u1', [thinking(T0 + 10 * MIN, { turnStartedAt: T0 + 10 * MIN })], T0 + 10 * MIN + SEC, unwatched);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + 16 * MIN, { turnStartedAt: T0 + 10 * MIN })], T0 + 16 * MIN + SEC, unwatched)), ['finished']);
  });

  test('no finished message while the person has the town open', () => {
    const notifier = notifierWith();
    notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    const done = ended('completed', T0 + 45 * SEC);
    assert.deepEqual(notifier.review('u1', [done], T0 + 46 * SEC, watched), []);
    // they saw it end: closing the town afterwards does not bring the message
    assert.deepEqual(notifier.review('u1', [done], T0 + 50 * SEC, unwatched), []);
  });

  test('a session first seen already finished gives nothing', () => {
    for (const how of ['completed', 'error', 'interrupted'] as Ending[]) {
      const notifier = notifierWith();
      const done = ended(how, T0 + 10 * MIN, { error: how === 'error' ? 'rate_limit' : null });
      for (const context of [unwatched, watched, unwatched]) {
        assert.deepEqual(notifier.review('u1', [done], T0 + 10 * MIN + SEC, context), [], how);
      }
      assert.deepEqual(notifier.review('u1', [done], T0 + 60 * MIN, unwatched), [], how);
    }
  });

  test('a turn that ended with an API error gives a message, also when the town is open', () => {
    for (const context of [watched, unwatched]) {
      const notifier = notifierWith();
      notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, context);
      const broken = ended('error', T0 + 45 * SEC, { error: 'rate_limit' });
      const messages = notifier.review('u1', [broken], T0 + 46 * SEC, context);
      assert.deepEqual(kinds(messages), ['error']);
      assert.ok(messages[0]!.includes('shop'), messages[0]);
      assert.deepEqual(notifier.review('u1', [broken], T0 + 47 * SEC, context), []);
      assert.deepEqual(notifier.review('u1', [broken], T0 + 10 * MIN, unwatched), []);
    }
  });

  test('an interrupted turn gives nothing', () => {
    for (const context of [watched, unwatched]) {
      const notifier = notifierWith();
      notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, context);
      const stopped = ended('interrupted', T0 + 45 * SEC);
      assert.deepEqual(notifier.review('u1', [stopped], T0 + 46 * SEC, context), []);
      assert.deepEqual(notifier.review('u1', [stopped], T0 + 47 * SEC, unwatched), []);
    }
  });

  test('every turn is reported when it ends, not only the first', () => {
    const notifier = notifierWith();
    notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + MIN)], T0 + MIN + SEC, unwatched)), ['finished']);
    const next = { turnStartedAt: T0 + 5 * MIN };
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 5 * MIN + SEC, next)], T0 + 5 * MIN + 2 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + 7 * MIN, next)], T0 + 7 * MIN + SEC, unwatched)), ['finished']);
    assert.deepEqual(notifier.review('u1', [ended('completed', T0 + 7 * MIN, next)], T0 + 8 * MIN, unwatched), []);
  });

  test('a question that was answered does not stand in the way of the finished message', () => {
    const notifier = notifierWith();
    assert.deepEqual(kinds(notifier.review('u1', [calling([call('ask', 'AskUserQuestion', T0 + SEC, 'Deploy?')])], T0 + 2 * SEC, unwatched)), ['question']);
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 20 * SEC)], T0 + 21 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + 50 * SEC)], T0 + 51 * SEC, unwatched)), ['finished']);
  });
});

describe('notifier: helpers', () => {
  test('a finished turn is not reported while its helpers are at work, and is reported once they are done', () => {
    const notifier = notifierWith();
    assert.deepEqual(notifier.review('u1', [thinking(T0 + SEC), helperOf('session-1', false, T0 + SEC)], T0 + 2 * SEC, unwatched), []);
    const done = ended('completed', T0 + 45 * SEC);
    assert.deepEqual(notifier.review('u1', [done, helperOf('session-1', false, T0 + 46 * SEC)], T0 + 47 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('u1', [done, helperOf('session-1', false, T0 + 80 * SEC)], T0 + 81 * SEC, unwatched), []);
    const after = [done, helperOf('session-1', true, T0 + 95 * SEC)];
    assert.deepEqual(kinds(notifier.review('u1', after, T0 + 96 * SEC, unwatched)), ['finished']);
    assert.deepEqual(notifier.review('u1', after, T0 + 97 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('u1', [done], T0 + 3 * MIN, unwatched), []);
  });

  test('the report also comes when the helpers simply leave the list', () => {
    const notifier = notifierWith();
    notifier.review('u1', [thinking(T0 + SEC), helperOf('session-1', false, T0 + SEC)], T0 + 2 * SEC, unwatched);
    const done = ended('completed', T0 + 45 * SEC);
    assert.deepEqual(notifier.review('u1', [done, helperOf('session-1', false, T0 + 46 * SEC)], T0 + 47 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', [done], T0 + 96 * SEC, unwatched)), ['finished']);
  });

  test('helpers of another session do not hold the report back', () => {
    const notifier = notifierWith();
    const foreign = helperOf('session-2', false, T0 + 46 * SEC);
    notifier.review('u1', [thinking(T0 + SEC), foreign], T0 + 2 * SEC, unwatched);
    assert.deepEqual(kinds(notifier.review('u1', [ended('completed', T0 + 45 * SEC), foreign], T0 + 47 * SEC, unwatched)), ['finished']);
  });

  test('a helper by itself gives no message', () => {
    const notifier = notifierWith();
    const busy = helperOf('session-1', false, T0 + SEC);
    const finished = helperOf('session-1', true, T0 + 50 * SEC);
    assert.deepEqual(notifier.review('u1', [busy], T0 + 2 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('u1', [finished], T0 + 51 * SEC, unwatched), []);
  });
});

describe('notifier: what it remembers', () => {
  test('an agent that disappears is forgotten: back and finished, it is a session first seen finished', () => {
    const notifier = notifierWith();
    notifier.review('u1', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    assert.deepEqual(notifier.review('u1', [], T0 + 3 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('u1', [ended('completed', T0 + 45 * SEC)], T0 + 46 * SEC, unwatched), []);
  });

  test('a question of a forgotten agent is announced again when the agent is back', () => {
    const notifier = notifierWith();
    const asked = calling([call('ask', 'AskUserQuestion', T0, 'Deploy?')]);
    assert.deepEqual(kinds(notifier.review('u1', [asked], T0 + SEC, unwatched)), ['question']);
    assert.deepEqual(notifier.review('u1', [], T0 + 2 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', [asked], T0 + 3 * SEC, unwatched)), ['question']);
  });

  test('the other agents of the person are not forgotten along with it', () => {
    const notifier = notifierWith();
    const asked = calling([call('ask', 'AskUserQuestion', T0, 'Deploy?')], { id: 'session-2', project: 'blog' });
    assert.deepEqual(kinds(notifier.review('u1', [thinking(T0 + SEC), asked], T0 + 2 * SEC, unwatched)), ['question']);
    assert.deepEqual(notifier.review('u1', [asked], T0 + 3 * SEC, unwatched), [], 'session-1 left; the question of session-2 is not repeated');
    assert.deepEqual(notifier.review('u1', [asked, thinking(T0 + 4 * SEC, { id: 'session-3' })], T0 + 5 * SEC, unwatched), []);
    const messages = notifier.review('u1', [asked, ended('completed', T0 + 50 * SEC, { id: 'session-3' })], T0 + 51 * SEC, unwatched);
    assert.deepEqual(kinds(messages), ['finished']);
  });

  test('forget(userId) drops what was known about a person', () => {
    const notifier = notifierWith();
    const asked = calling([call('ask', 'AskUserQuestion', T0, 'Deploy?')], { id: 'session-2' });
    assert.deepEqual(kinds(notifier.review('u1', [thinking(T0 + SEC), asked], T0 + 2 * SEC, unwatched)), ['question']);
    notifier.forget('u1');
    notifier.forget('nobody');
    const messages = notifier.review('u1', [ended('completed', T0 + 45 * SEC), asked], T0 + 46 * SEC, unwatched);
    assert.deepEqual(kinds(messages), ['question'], 'the question is new again, the finished turn was never seen running');
  });
});

describe('notifier: several people', () => {
  test('agents with the same id in two towns are told apart', () => {
    const notifier = notifierWith();
    // Anna's agent is seen running; Boris's agent of the same id was never seen running
    notifier.review('anna', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    const done = ended('completed', T0 + 45 * SEC);
    assert.deepEqual(notifier.review('boris', [done], T0 + 46 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('anna', [done], T0 + 46 * SEC, unwatched)), ['finished']);
    assert.deepEqual(notifier.review('boris', [done], T0 + 47 * SEC, unwatched), []);
  });

  test('a question announced to one person is still announced to another', () => {
    const notifier = notifierWith();
    const asked = calling([call('ask', 'AskUserQuestion', T0, 'Deploy?')]);
    assert.deepEqual(kinds(notifier.review('anna', [asked], T0 + SEC, unwatched)), ['question']);
    assert.deepEqual(kinds(notifier.review('boris', [asked], T0 + SEC, unwatched)), ['question']);
    assert.deepEqual(notifier.review('anna', [asked], T0 + 2 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('boris', [asked], T0 + 2 * SEC, unwatched), []);
  });

  test('forgetting one person, or one person\'s agents leaving, changes nothing for another', () => {
    const notifier = notifierWith();
    notifier.review('anna', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    notifier.review('boris', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    notifier.review('clara', [thinking(T0 + SEC)], T0 + 2 * SEC, unwatched);
    notifier.forget('boris');
    notifier.review('clara', [], T0 + 3 * SEC, unwatched);
    const done = ended('completed', T0 + 45 * SEC);
    assert.deepEqual(kinds(notifier.review('anna', [done], T0 + 46 * SEC, unwatched)), ['finished']);
    assert.deepEqual(notifier.review('boris', [done], T0 + 46 * SEC, unwatched), []);
    assert.deepEqual(notifier.review('clara', [done], T0 + 46 * SEC, unwatched), []);
  });

  test('a review returns text about the reviewed person\'s agents only', () => {
    const notifier = notifierWith();
    const annas = [
      calling([call('ask', 'AskUserQuestion', T0, 'Anna\'s question?')], { id: 's1', project: 'anna-shop', title: 'Anna\'s title' }),
      thinking(T0 + SEC, { id: 's2', project: 'anna-blog', title: 'Anna\'s other title' }),
    ];
    const borises = [
      calling([call('ask', 'AskUserQuestion', T0, 'Boris\'s question?')], { id: 's1', project: 'boris-shop', title: 'Boris\'s title' }),
      thinking(T0 + SEC, { id: 's2', project: 'boris-blog', title: 'Boris\'s other title' }),
    ];
    const first = { anna: notifier.review('anna', annas, T0 + 2 * SEC, unwatched), boris: notifier.review('boris', borises, T0 + 2 * SEC, unwatched) };
    const finish = (sheets: Fact[]) => [sheets[0], ended('completed', T0 + 50 * SEC, { id: 's2', project: sheets[1].project, title: sheets[1].title })];
    const second = { anna: notifier.review('anna', finish(annas), T0 + 51 * SEC, unwatched), boris: notifier.review('boris', finish(borises), T0 + 51 * SEC, unwatched) };
    assert.deepEqual(kinds(first.anna), ['question']);
    assert.deepEqual(kinds(first.boris), ['question']);
    assert.deepEqual(kinds(second.anna), ['finished']);
    assert.deepEqual(kinds(second.boris), ['finished']);
    for (const message of [...first.anna, ...second.anna] as string[])assert.doesNotMatch(message, /boris/i);
    for (const message of [...first.boris, ...second.boris] as string[])assert.doesNotMatch(message, /anna/i);
  });

  test('several agents of one person are each reported', () => {
    const notifier = notifierWith();
    const sheets = [
      calling([call('ask', 'AskUserQuestion', T0, 'Deploy?')], { id: 's1', project: 'shop' }),
      calling([call('code', 'Edit', T0, 'app.js', 'file')], { id: 's2', project: 'blog' }),
      thinking(T0 + SEC, { id: 's3', project: 'docs' }),
      thinking(T0 + SEC, { id: 's4', project: 'api' }),
    ];
    assert.deepEqual(kinds(notifier.review('u1', sheets, T0 + 2 * SEC, unwatched)), ['question']);
    const later = [
      sheets[0],
      sheets[1],
      ended('completed', T0 + 50 * SEC, { id: 's3', project: 'docs' }),
      ended('error', T0 + 50 * SEC, { id: 's4', project: 'api', error: 'server_error' }),
    ];
    const messages = notifier.review('u1', later, T0 + 51 * SEC, unwatched) as string[];
    assert.deepEqual(kinds(messages).sort(), ['approval', 'error', 'finished']);
    assert.ok(messages.find(message => kindOf(message) === 'approval')!.includes('blog'));
    assert.ok(messages.find(message => kindOf(message) === 'finished')!.includes('docs'));
    assert.ok(messages.find(message => kindOf(message) === 'error')!.includes('api'));
    assert.deepEqual(notifier.review('u1', later, T0 + 52 * SEC, unwatched), []);
  });
});

describe('notifier: fact sheets from a hostile collector, as the sanitizer lets them through', () => {
  test('ordinary sheets behave the same after the sanitizer', () => {
    const notifier = notifierWith();
    assert.deepEqual(notifier.review('u1', received([thinking(T0 + SEC)]), T0 + 2 * SEC, unwatched), []);
    assert.deepEqual(kinds(notifier.review('u1', received([ended('error', T0 + 45 * SEC, { error: 'rate_limit' })]), T0 + 46 * SEC, unwatched)), ['error']);
  });

  test('an error named like a member of Object.prototype does not break the review', () => {
    for (const name of PROTOTYPE_NAMES) {
      const notifier = notifierWith();
      notifier.review('u1', received([thinking(T0 + SEC)]), T0 + 2 * SEC, unwatched);
      const broken = received([ended('error', T0 + 45 * SEC, { error: name })])!;
      assert.equal(broken[0].error, name, 'the sanitizer lets the name through as text');
      let messages;
      assert.doesNotThrow(() => {
        messages = notifier.review('u1', broken, T0 + 46 * SEC, unwatched);
      }, `error: "${name}"`);
      assert.deepEqual(kinds(messages), ['error']);
    }
  });

  test('a tool named like a member of Object.prototype does not break the review', () => {
    for (const name of PROTOTYPE_NAMES) {
      const notifier = notifierWith();
      const waiting = received([calling([call('code', name, T0)])])!;
      assert.equal(waiting[0].pending[0].tool, name, 'the sanitizer lets the name through as text');
      let messages;
      assert.doesNotThrow(() => {
        messages = notifier.review('u1', waiting, T0 + hintMs + SEC, unwatched);
      }, `tool: "${name}"`);
      assert.deepEqual(kinds(messages), ['approval']);
    }
  });

  test('every message is text of a length Telegram accepts, whatever the sheet holds', () => {
    const long = 'я&<'.repeat(50000);
    const hostile = (overrides?: { turnStartedAt: number; }) => ({ id: long, title: long, project: long, branch: long, agentType: long, model: long, entrypoint: long, error: long, ...overrides });
    const longCall = (kind: Kind, at: number): Activity => ({ id: `long-${at}`, kind, tool: long, detail: long, detailType: 'text', at, failed: false });
    const runs: Array<[Fact[], number]> = [
      [received([calling([longCall('ask', T0)], hostile())]), T0 + SEC],
      [received([calling([longCall('code', T0)], hostile())]), T0 + hintMs + SEC],
      [received([ended('completed', T0 + 10 * MIN, hostile())]), T0 + 10 * MIN + SEC],
      [received([thinking(T0 + 20 * MIN, hostile({ turnStartedAt: T0 + 20 * MIN }))]), T0 + 20 * MIN + SEC],
      [received([ended('error', T0 + 30 * MIN, hostile())]), T0 + 30 * MIN + SEC],
    ];
    const notifier = notifierWith();
    const all = runs.flatMap(([sheets, now]) => notifier.review('u1', sheets, now, unwatched)) as string[];
    assert.deepEqual(kinds(all), ['question', 'approval', 'finished', 'error']);
    for (const message of all) {
      assert.equal(typeof message, 'string');
      // the bot escapes &, < and > for HTML, which makes them up to five times longer
      const escaped = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      assert.ok(escaped.length <= 4096, `a message of ${escaped.length} characters`);
    }
  });
});

describe('notifier: what a person missed while the bot could not reach Telegram', () => {
  /** The notifier as the relay has it: its news whole, with whom each piece is about. */
  const whole = () => createNotifier({ ...deps, minTurnMs: MIN_TURN_MS });
  const textsOf = (news: News[]) => news.map(one => one.text);
  /** The weather of a city whose clock is seven hours ahead of UTC: T0 is three in the afternoon of a Friday there. */
  const CITY: Weather = { sky: 'clear', force: 0, tempC: 3, windKmh: 0, windFrom: 0, cloud: 0, snowCm: 0, south: false, sun: null, offsetMin: 7 * 60, at: T0 };

  // The break of these tests: the bot stopped getting through ten minutes after T0, got through
  // again at fifty-five, and the person's town is looked at on the hour.
  const SINCE = T0 + 10 * MIN;
  const UNTIL = T0 + 55 * MIN;
  const NOW = T0 + 60 * MIN;
  const gap = { since: SINCE, until: UNTIL };

  /** A turn of seventeen minutes that ran to its end a quarter of an hour into the break. */
  const finished = (overrides: Partial<Fact> = {}) => ended('completed', T0 + 25 * MIN, { turnStartedAt: T0 + 8 * MIN, endId: 'end-1', ...overrides });
  const broken = (overrides: Partial<Fact> = {}) => ended('error', T0 + 40 * MIN, { id: 'session-2', project: 'api', title: null, endId: 'end-2', ...overrides });

  test('the turns that ended in the break are told of in one piece of news of the whole town, under a line that says when the bot was cut off', () => {
    const news = whole().catchUp('u1', [finished(), broken()], NOW, { ...gap, weather: CITY });
    assert.deepEqual(news, [{
      text: [
        '🔌 Не было связи с Telegram с 15:10 до 15:55. Что было за это время:',
        '✅ shop: ход закончен в 15:25, шёл 17 мин\nFix the login form',
        '⚠️ api: ход прерван ошибкой API в 15:40',
      ].join('\n\n'),
      agent: null, reply: false, direct: false,
    }]);
  });

  test('where the clock of the person\'s city is not known, it says how long instead of when', () => {
    const news = whole().catchUp('u1', [finished(), broken()], NOW, gap);
    assert.deepEqual(textsOf(news), [[
      '🔌 Не было связи с Telegram 45 мин. Что было за это время:',
      '✅ shop: ход закончен 35 мин назад, шёл 17 мин\nFix the login form',
      '⚠️ api: ход прерван ошибкой API 20 мин назад',
    ].join('\n\n')]);
  });

  test('a break that began on another day is told with the day of the week', () => {
    const since = NOW - 26 * 60 * MIN;
    const late = finished({ lastEventAt: NOW - 20 * 60 * MIN, endedAt: NOW - 20 * 60 * MIN, turnStartedAt: null });
    const news = whole().catchUp('u1', [late], NOW, { since, until: UNTIL, weather: CITY });
    assert.deepEqual(textsOf(news), ['🔌 Не было связи с Telegram с чт 14:00 до 15:55. Что было за это время:\n\n✅ shop: ход закончен в чт 20:00\nFix the login form']);
  });

  test('what the turn did is said with it: its counts, the title of its session, the gist of its report', () => {
    const told = finished({ turn: { calls: 12, failed: 1, files: 3 }, report: 'Починил форму входа.\n• login.ts' });
    assert.deepEqual(textsOf(whole().catchUp('u1', [told], NOW, gap)), [
      '🔌 Не было связи с Telegram 45 мин. Что было за это время:\n\n✅ shop: ход закончен 35 мин назад, шёл 17 мин\nДействий: 12 · файлов: 3 · ошибок: 1\nFix the login form\n\nПочинил форму входа.\n• login.ts',
    ]);
    // (a turn whose beginning was not read has no known length, and its counts are of the part that was read)
    const midway = finished({ turnStartedAt: null, turn: { calls: 4, failed: 0, files: 1 } });
    assert.deepEqual(textsOf(whole().catchUp('u1', [midway], NOW, gap)), [
      '🔌 Не было связи с Telegram 45 мин. Что было за это время:\n\n✅ shop: ход закончен 35 мин назад\nFix the login form',
    ]);
  });

  test('nothing is told of what did not end in the break: a turn that ended before it, one that runs, one the person stopped, one too short to be news', () => {
    const sheets = [
      finished({ id: 'before', lastEventAt: SINCE - 20 * SEC, endedAt: SINCE - 20 * SEC, turnStartedAt: T0 }),
      thinking(T0 + 59 * MIN, { id: 'running' }),
      ended('interrupted', T0 + 30 * MIN, { id: 'stopped' }),
      finished({ id: 'short', turnStartedAt: T0 + 25 * MIN - 20 * SEC }),
    ];
    assert.deepEqual(whole().catchUp('u1', sheets, NOW, gap), []);
  });

  test('an idle session that was only written to in the break is not taken for one whose turn ended then; nor is a sheet that does not say when its turn ended', () => {
    // (a notification the harness hands an idle session is an entry of its transcript, and no end of a turn)
    const touched = finished({ id: 'touched', endedAt: T0 - 5 * 60 * MIN, lastEventAt: T0 + 30 * MIN });
    // (the sheet of a collector of an earlier version)
    const silent = finished({ id: 'earlier', endedAt: null });
    const toCome = finished({ id: 'to-come', endedAt: NOW + MIN, lastEventAt: NOW + MIN });
    assert.deepEqual(whole().catchUp('u1', [touched, silent, toCome], NOW, gap), []);
  });

  test('a turn that ended a moment before the break is told of: a moment of a sheet is not the same to the second from one report to the next', () => {
    const justBefore = finished({ lastEventAt: SINCE - 5 * SEC, endedAt: SINCE - 5 * SEC, turnStartedAt: T0 });
    assert.equal(whole().catchUp('u1', [justBefore], NOW, gap).length, 1);
  });

  test('the answer to a letter of the person comes as the piece of news it always is, after the line about the break', () => {
    const answered = finished({ letter: 'letter-1', answer: 'Готово: тесты зелёные.', takesLetters: true });
    assert.deepEqual(whole().catchUp('u1', [answered], NOW, gap), [
      { text: '🔌 Не было связи с Telegram 45 мин.', agent: null, reply: false, direct: false },
      { text: '💬 shop:\nГотово: тесты зелёные.', agent: 'session-1', reply: true, direct: true },
    ]);
  });

  test('a limit the turns ran into is told of once, however many of them it broke off, and is remembered as told', () => {
    const limit = { kind: 'hours' as const, resetsAt: NOW + 2 * 60 * MIN };
    const notifier = whole();
    const held = [broken({ id: 'session-1', project: 'shop', error: 'rate_limit', limit }), broken({ error: 'rate_limit', limit })];
    assert.deepEqual(textsOf(notifier.catchUp('u1', held, NOW, gap)), ['🔌 Не было связи с Telegram 45 мин. Что было за это время:\n\n⏳ shop: ход остановлен — исчерпан пятичасовой лимит\nСброс через 2 ч.']);
    assert.deepEqual(notifier.review('u1', held, NOW + SEC, unwatched), [], 'the review that follows does not tell of it again');
    assert.deepEqual(notifier.due(limit.resetsAt + SEC).map(([userId, lifted]) => [userId, textsOf(lifted)]), [['u1', ['🟢 Пятичасовой лимит сброшен: можно продолжать']]]);
  });

  test('the review that follows has nothing to add to it, and the next turn is told of as every turn is', () => {
    // a relay that was started anew in the break: it saw nothing of the turn
    const fresh = whole();
    assert.deepEqual(fresh.review('u1', [finished()], NOW - SEC, unwatched), []);
    assert.equal(fresh.catchUp('u1', [finished()], NOW, gap).length, 1);
    assert.deepEqual(fresh.review('u1', [finished()], NOW + SEC, unwatched), []);
    assert.deepEqual(fresh.review('u1', [thinking(NOW + MIN, { turnStartedAt: NOW + MIN })], NOW + MIN + SEC, unwatched), []);
    const next = ended('completed', NOW + 3 * MIN, { turnStartedAt: NOW + MIN, endId: 'end-9' });
    assert.deepEqual(textsOf(fresh.review('u1', [next], NOW + 3 * MIN + SEC, unwatched)), ['✅ shop: ход закончен за 2 мин\nFix the login form']);

    // a relay that went on running: it told of the end as it came, into the break
    const same = whole();
    assert.deepEqual(same.review('u1', [thinking(T0 + 9 * MIN, { turnStartedAt: T0 + 8 * MIN })], T0 + 9 * MIN, unwatched), []);
    assert.equal(same.review('u1', [finished()], T0 + 25 * MIN + SEC, unwatched).length, 1, 'said when the turn ended: it did not reach the person');
    assert.equal(same.catchUp('u1', [finished()], NOW, gap).length, 1);
    assert.deepEqual(same.review('u1', [finished()], NOW + SEC, unwatched), []);
  });

  test('a turn that ends in the very report the bot gets through with is told of once: by this, not by the review as well', () => {
    const notifier = whole();
    assert.deepEqual(notifier.review('u1', [thinking(T0 + 9 * MIN, { turnStartedAt: T0 + 8 * MIN })], T0 + 9 * MIN, unwatched), []);
    const justNow = finished({ lastEventAt: NOW - SEC, endedAt: NOW - SEC });
    assert.equal(notifier.catchUp('u1', [justNow], NOW, gap).length, 1);
    assert.deepEqual(notifier.review('u1', [justNow], NOW, unwatched), []);
  });

  test('whoever waits for the person was told so into the break: it is forgotten that they were, and the review that follows says it', () => {
    const notifier = whole();
    const asking = calling([call('ask', 'AskUserQuestion', T0 + 50 * MIN, 'Which database should I use?')]);
    assert.equal(notifier.review('u1', [asking], T0 + 50 * MIN + SEC, unwatched).length, 1, 'said into the break');
    assert.deepEqual(notifier.review('u1', [asking], T0 + 54 * MIN, unwatched), [], 'and not repeated by itself');

    assert.deepEqual(notifier.catchUp('u1', [asking], NOW, gap), [], 'no line about the break for this alone');
    assert.deepEqual(textsOf(notifier.review('u1', [asking], NOW, unwatched)), ['❓ shop: ждёт вашего ответа\nWhich database should I use?']);
    assert.deepEqual(notifier.review('u1', [asking], NOW + MIN, unwatched), []);
  });

  test('what was announced before the break reached the person: it is not said again', () => {
    const notifier = whole();
    // (the agent has waited for a quarter of an hour; the bot was cut off for the last ten minutes of it)
    const asking = calling([call('ask', 'AskUserQuestion', NOW - 15 * MIN, 'Which database should I use?')]);
    assert.equal(notifier.review('u1', [asking], NOW - 15 * MIN + SEC, unwatched).length, 1);
    assert.deepEqual(notifier.catchUp('u1', [asking], NOW, { since: NOW - 10 * MIN, until: NOW - MIN }), []);
    assert.deepEqual(notifier.review('u1', [asking], NOW, unwatched), []);
  });

  test('a question that was put into the break with its variants is held open no more, and is put anew by the review that follows', () => {
    const notifier = whole();
    const question: Question = { key: 'ask-key-1', items: [{ question: 'Which database should I use?', header: null, multiSelect: false, options: [{ label: 'Postgres', description: null }, { label: 'SQLite', description: null }] }] };
    const asking = calling([call('ask', 'AskUserQuestion', T0 + 50 * MIN, 'Which database should I use?')], { asksHere: true, question });
    const [put] = notifier.review('u1', [asking], T0 + 50 * MIN + SEC, unwatched);
    assert.deepEqual(put.ask, { ...question, name: 'shop' });

    assert.deepEqual(notifier.catchUp('u1', [asking], NOW, gap), [{ agent: 'session-1', askOver: 'ask-key-1' }]);
    const [again, ...rest] = notifier.review('u1', [asking], NOW, unwatched);
    assert.deepEqual(again.ask, { ...question, name: 'shop' });
    assert.deepEqual(rest, [], 'and the question it has just put is not taken for one that is over');
  });

  test('a question held for Telegram is put anew although the agent has waited too long to be taken for one at work: once for a break', () => {
    const question: Question = { key: 'ask-key-2', items: [{ question: 'Выкатывать сейчас?', header: null, multiSelect: false, options: [{ label: 'Да', description: null }, { label: 'Позже', description: null }] }] };
    // (asked forty minutes ago, in the break: the town counts such a turn as one that runs no more)
    const asking = calling([call('ask', 'AskUserQuestion', T0 + 20 * MIN, 'Выкатывать сейчас?')], { asksHere: true, question });
    const again = { text: '❓ shop: ждёт вашего ответа\nВыкатывать сейчас?', agent: 'session-1', reply: false, direct: false, ask: { ...question, name: 'shop' } };

    // a relay that was started anew in the break: by itself it announces nothing of this agent
    const fresh = whole();
    assert.deepEqual(fresh.review('u1', [asking], NOW - SEC, unwatched), []);
    assert.deepEqual(fresh.catchUp('u1', [asking], NOW, gap), [again]);
    assert.deepEqual(fresh.review('u1', [asking], NOW + SEC, unwatched), [], 'the question it has just put is not taken for one that is over');
    assert.deepEqual(fresh.catchUp('u1', [asking], NOW + 30 * MIN, { since: NOW + 10 * MIN }), [], 'put before the next break, it stands');
    // (and when the agent has its answer, the buttons go as they always do)
    assert.deepEqual(fresh.review('u1', [thinking(NOW + 31 * MIN)], NOW + 31 * MIN, unwatched), [{ agent: 'session-1', askOver: 'ask-key-2' }]);

    // a relay that went on running had put it into the break: what was open of it is closed, and it is put anew
    const same = whole();
    assert.equal(same.review('u1', [asking], T0 + 20 * MIN + SEC, unwatched).length, 1);
    assert.deepEqual(same.catchUp('u1', [asking], NOW, gap), [{ agent: 'session-1', askOver: 'ask-key-2' }, again]);
  });

  test('one person is told of their own town alone', () => {
    const notifier = whole();
    assert.deepEqual(notifier.catchUp('u2', [], NOW, gap), []);
    assert.equal(notifier.catchUp('u1', [finished()], NOW, gap).length, 1);
    assert.deepEqual(notifier.review('u2', [finished()], NOW + SEC, unwatched), [], 'a session first seen finished, as ever');
  });
});
