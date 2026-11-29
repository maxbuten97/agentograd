// relay/status.ts: the line the bot's /status gives about an agent, made with the town's own
// reading of the facts and wording (the real modules of the browser side, as the relay uses them).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createStatusLine } from '../relay/status.ts';
import { loadTown } from '../relay/town.ts';
import type { Activity, Ending, Fact, Kind } from '../types/facts.ts';

const T0 = 1800000000000;
const SEC = 1000;
const MIN = 60 * SEC;

let statusOf: ReturnType<typeof createStatusLine>;
let hintMs: number;

before(async () => {
  const town = await loadTown();
  statusOf = createStatusLine(town);
  hintMs = town.tiers.blockedHintMs;
});

const call = (kind: Kind, tool: string | null, detail: string | null = null, detailType: 'file' | 'text' = 'text'): Activity => ({ id: `${tool}-1`, kind, tool, detail, detailType: detail === null ? null : detailType, at: T0, failed: false });

const sheet = (overrides: Partial<Fact> = {}) => ({
  id: 'session-1', role: 'main', parentId: null, title: null, agentType: null, finished: false, project: 'shop', branch: 'main',
  model: 'claude-fable-5-2', entrypoint: 'cli', phase: 'thinking', ended: null, error: null, activity: null, pending: [],
  apiRetry: null, lastEventAt: T0, turnStartedAt: T0, recent: [], ...overrides,
} as Fact);

/** A turn in which these calls have no result yet. */
const calling = (...calls: Activity[]) => sheet({ phase: 'tool', pending: calls, activity: calls[calls.length - 1], recent: calls });

test('a running call is named with its subject, the subject written as it is', () => {
  assert.equal(statusOf(calling(call('code', 'Edit', 'README.md', 'file')), [], T0 + SEC), 'правит файл: README.md');
  assert.equal(statusOf(calling(call('terminal', 'Bash', 'Run the tests')), [], T0 + SEC), 'команда: Run the tests');
  assert.equal(statusOf(calling(call('research', 'Read', 'App.tsx', 'file')), [], T0 + SEC), 'читает: App.tsx');
});

test('a call whose subject the collector withheld is still named in full words', () => {
  assert.equal(statusOf(calling(call('terminal', 'Bash')), [], T0 + SEC), 'выполняет команду');
  assert.equal(statusOf(calling(call('terminal', 'PowerShell')), [], T0 + SEC), 'выполняет команду');
  assert.equal(statusOf(calling(call('research', 'Read')), [], T0 + SEC), 'читает файл');
  assert.equal(statusOf(calling(call('research', 'Grep')), [], T0 + SEC), 'ищет в коде');
  // no tool name either: the kind of work is all that is known
  assert.equal(statusOf(calling(call('terminal', null)), [], T0 + SEC), 'выполняет команду');
});

test('a thinking model and a retried request', () => {
  assert.equal(statusOf(sheet(), [], T0 + SEC), 'думает…');
  // (the wording is kept in capitals for the pixel font, so how "API" is cased in a chat line is not promised here)
  assert.match(statusOf(sheet({ apiRetry: { attempt: 2, max: 10, at: T0 } }), [], T0 + SEC), /^сбой api, повтор 2 из 10$/i);
});

test('a question is told as a question, once', () => {
  assert.equal(statusOf(calling(call('ask', 'AskUserQuestion', 'Which database?')), [], T0 + SEC), 'спрашивает вас: Which database?');
  assert.equal(statusOf(calling(call('ask', 'AskUserQuestion')), [], T0 + SEC), 'спрашивает вас');
  assert.equal(statusOf(calling(call('ask', 'ExitPlanMode')), [], T0 + SEC), 'ждёт утверждения плана');
});

test('an instant call that stays pending is told as a probable wait for approval', () => {
  const held = calling(call('code', 'Edit', 'app.js', 'file'));
  assert.equal(statusOf(held, [], T0 + SEC), 'правит файл: app.js');
  assert.equal(statusOf(held, [], T0 + hintMs + SEC), 'похоже, ждёт вашего разрешения (правит файл: app.js)');
});

test('after the turn: how it ended and how long ago', () => {
  const done = (how: Ending) => sheet({ phase: 'done', ended: how, error: how === 'error' ? 'rate_limit' : null });
  assert.equal(statusOf(done('completed'), [], T0 + 6 * MIN), 'закончил ход, ждёт новую задачу, 6 мин назад');
  assert.equal(statusOf(done('completed'), [], T0 + 5 * 60 * MIN + 9 * MIN), 'закончил ход, ждёт новую задачу, 5 ч 9 мин назад');
  assert.equal(statusOf(done('interrupted'), [], T0 + 40 * SEC), 'остановлен вами, 40 с назад');
  assert.match(statusOf(done('error'), [], T0 + 2 * MIN), /^ошибка api: лимит запросов, 2 мин назад$/i);
});

test('a finished turn with helpers at work is told as waiting for them, without "ago"', () => {
  const helper = sheet({ id: 'session-1/a1', role: 'sub', parentId: 'session-1', lastEventAt: T0 + 5 * MIN });
  const done = sheet({ phase: 'done', ended: 'completed' });
  assert.equal(statusOf(done, [helper], T0 + 5 * MIN), 'ждёт помощников: 1');
});
