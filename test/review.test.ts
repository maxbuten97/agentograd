// Defects found by the review of the whole application: each test is the scenario that failed.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';
import path from 'node:path';
import { createStaticHandler } from '../server/static.ts';
import { createState, applyEntry, toFact } from '../server/sessionState.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import { createNotifier } from '../relay/notifier.ts';
import { createStatusLine } from '../relay/status.ts';
import { loadTown } from '../relay/town.ts';
import { pairingCommands } from '../relay/pairing.ts';
import type { Activity, Fact, Identity } from '../types/facts.ts';
import type { Entry } from '../server/jsonl.ts';

/** The town's reading and wording, as the relay loads them. */
let town: Awaited<ReturnType<typeof loadTown>>;
let text: Awaited<ReturnType<typeof loadTown>>['text'];
let events: typeof import('../public/js/sim/events.ts');

before(async () => {
  [town, events] = await Promise.all([loadTown(), import('../public/js/sim/events.ts')]);
  ({ text } = town);
});

// ---------------------------------------------------------------------------------------------

/** What a request for `pathname` is answered with: the status, or the error thrown instead of an answer. */
function statusFor(pathname: string) {
  const serve = createStaticHandler(path.join(import.meta.dirname, '..', 'public'));
  return new Promise(resolve => {
    const res = { writeHead: (status: number) => resolve(status), end() {} };
    try {
      serve(res, pathname);
    } catch (err) {
      resolve(err);
    }
  });
}

test('an address with a NUL byte is refused, not thrown out of the request handler', async () => {
  for (const pathname of ['/%00', '/js/main.ts%00.html', '/%00/index.html']) {
    assert.equal(await statusFor(pathname), 400, pathname);
  }
  assert.equal(await statusFor('/index.html'), 200);
  assert.equal(await statusFor('/no-such-file.js'), 404);
  assert.equal(await statusFor('/..%2f..%2fpackage.json'), 403);
});

// ---------------------------------------------------------------------------------------------

const T0 = Date.parse('2026-11-22T10:00:00Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const IDENTITY: Identity = { id: 's1', role: 'main', parentId: null, title: null, agentType: null, finished: false };

/** A session whose turn ran from 0 to 600 seconds. */
function sessionAfterOneTurn() {
  const state = createState();
  const feed = (entry: Entry) => applyEntry(state, entry);
  feed({ type: 'user', uuid: 'u-1', origin: { kind: 'human' }, message: { content: 'do it' }, timestamp: at(0), cwd: 'C:/shop' });
  feed({ type: 'api-request', timestamp: at(1) });
  feed({ type: 'assistant', uuid: 'a-1', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }, timestamp: at(600) });
  return { state, feed, sheet: () => cleanFacts(JSON.parse(JSON.stringify([toFact(state, IDENTITY)])), 0) };
}

test('every end of a turn has a name of its own, and a running turn has none', () => {
  const { state, feed } = sessionAfterOneTurn();
  const first = toFact(state, IDENTITY).endId;
  assert.match(first!, /^[\w-]{12}$/);
  feed({ type: 'user', uuid: 'u-2', origin: { kind: 'human' }, message: { content: 'again' }, timestamp: at(700) });
  feed({ type: 'api-request', timestamp: at(701) });
  assert.equal(toFact(state, IDENTITY).endId, null);
  feed({ type: 'assistant', uuid: 'a-2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }, timestamp: at(760) });
  const second = toFact(state, IDENTITY).endId;
  assert.match(second!, /^[\w-]{12}$/);
  assert.notEqual(second, first);
});

test('the sheet says when the turn came to its end: what is written to an idle session afterwards moves the time of its last entry, and not that moment', () => {
  const { state, feed } = sessionAfterOneTurn();
  assert.deepEqual([toFact(state, IDENTITY).endedAt, toFact(state, IDENTITY).lastEventAt], [T0 + 600e3, T0 + 600e3]);

  // three hours later the harness hands the idle session a notification of a hook: nothing takes it up
  feed({ type: 'user', uuid: 'u-n', origin: { kind: 'task-notification' }, message: { content: 'a hook has something to say' }, timestamp: at(3 * 3600) });
  const idle = toFact(state, IDENTITY);
  assert.deepEqual([idle.phase, idle.endedAt, idle.lastEventAt], ['done', T0 + 600e3, T0 + 3 * 3600e3]);

  // a turn that runs has no such moment
  feed({ type: 'user', uuid: 'u-2', origin: { kind: 'human' }, message: { content: 'again' }, timestamp: at(4 * 3600) });
  feed({ type: 'api-request', timestamp: at(4 * 3600 + 1) });
  assert.equal(toFact(state, IDENTITY).endedAt, null);
  // (the message that ends it is written as several lines, each saying that the turn is over: it is over with the last of them)
  feed({ type: 'assistant', uuid: 'a-2', message: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '…' }] }, timestamp: at(4 * 3600 + 50) });
  feed({ type: 'assistant', uuid: 'a-3', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }, timestamp: at(4 * 3600 + 58) });
  assert.equal(toFact(state, IDENTITY).endedAt, T0 + (4 * 3600 + 58) * 1000);
});

test('an idle session that compacts its context has not finished a turn: no message, no cheer', () => {
  const { feed, sheet } = sessionAfterOneTurn();
  const notifier = inWords(createNotifier(town));
  const unwatched = { watched: false };
  const idle = sheet()!;
  assert.deepEqual(notifier.review('u', idle, T0 + 601e3, unwatched), []);
  const memo = events.memoOf(idle[0]);

  // three hours later the person runs /compact
  const later = 3 * 3600;
  feed({ type: 'api-request', timestamp: at(later) });
  const compacting = sheet()!;
  assert.equal(compacting[0].phase, 'thinking');
  assert.deepEqual(notifier.review('u', compacting, T0 + (later + 5) * 1000, unwatched), []);
  const midMemo = events.memoOf(compacting[0], memo);

  feed({ type: 'system', subtype: 'compact_boundary', timestamp: at(later + 40) });
  const after = sheet()!;
  assert.equal(after[0].phase, 'done');
  assert.equal(after[0].endId, idle[0].endId, 'the sheet names the end it named before');
  assert.equal(after[0].endedAt, idle[0].endedAt, 'and the moment of it: a compaction is the end of no turn');
  assert.deepEqual(notifier.review('u', after, T0 + (later + 41) * 1000, unwatched), []);
  assert.deepEqual(events.eventsSince(midMemo, after[0]), []);

  // a real turn after that is reported as usual
  feed({ type: 'user', uuid: 'u-2', origin: { kind: 'human' }, message: { content: 'next' }, timestamp: at(later + 100) });
  feed({ type: 'api-request', timestamp: at(later + 101) });
  const running = sheet()!;
  notifier.review('u', running, T0 + (later + 102) * 1000, unwatched);
  const runningMemo = events.memoOf(running[0], events.memoOf(after[0], midMemo));
  feed({ type: 'assistant', uuid: 'a-2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }, timestamp: at(later + 200) });
  const finished = sheet()!;
  const messages = notifier.review('u', finished, T0 + (later + 201) * 1000, unwatched);
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /^✅ shop: ход закончен за 1 мин/);
  assert.deepEqual(events.eventsSince(runningMemo, finished[0]).map(event => event.type), ['turnDone']);
});

// ---------------------------------------------------------------------------------------------

test('/status describes the call that is running even when the sheet carries no latest activity', () => {
  const statusOf = createStatusLine(town);
  const pending: Activity = { id: 'c1', kind: 'code', tool: 'Edit', detail: 'app.js', detailType: 'file', at: T0, failed: false };
  const sheet = { ...IDENTITY, project: 'shop', phase: 'tool', ended: null, error: null, activity: null, pending: [pending], apiRetry: null, lastEventAt: T0, turnStartedAt: T0, recent: [] as Activity[] } as Fact;
  assert.equal(statusOf(sheet, [], T0 + 1000), 'правит файл: app.js');
});

test('the bot and the Mini App show the same commands for connecting a computer', () => {
  const commands = pairingCommands('https://agents.example.com', 'ag1.x.1.sig');
  assert.deepEqual(commands, {
    code: 'ag1.x.1.sig',
    windows: 'irm https://agents.example.com/collector.js | node - --code ag1.x.1.sig',
    unix: 'curl -fsSL https://agents.example.com/collector.js | node - --code ag1.x.1.sig',
  });
});
