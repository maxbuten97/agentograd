// A limit of the Claude account, from the transcript to the town and to the bot:
//   server/limit.ts              which limit an entry of the transcript tells of
//   server/sessionState.ts       which turn it broke off (`limit` of the fact sheet)
//   relay/sanitize.ts            what a relay accepts as one (see also test/sanitize.test.ts)
//   public/js/sim/presence.ts    whether it still holds, and which limits hold the town up
//   public/js/ui/text.ts         what the town calls it
//   public/js/sim/director.ts    the news on the roof sign, the word over the head
//   public/js/world/liveprops.ts what the roof sign shows in turn
//   public/js/ui/hud.ts          the line at the top of the screen
//   relay/notifier.ts            the two messages of the bot
//
// Nothing leaves this computer here: the page is a stand-in, the relay runs in its --dev mode.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { limitOf } from '../server/limit.ts';
import { createState, applyEntry, toFact } from '../server/sessionState.ts';
import { redactFacts, LEVELS } from '../server/redact.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import { createNotifier } from '../relay/notifier.ts';
import { createStatusLine } from '../relay/status.ts';
import { loadTown } from '../relay/town.ts';
import { standInPage, START } from '../testkit/page.ts';
import { devRelay, botRelay } from '../testkit/programs.ts';
import { NOON, SHOP, MODEL, prompt, request, lineOf, call, says, result, compacted, LIMIT_REFUSALS, OTHER_REFUSALS } from '../testkit/transcript.ts';
import { wire } from '../testkit/wire.ts';
import type { Fact, Identity, Limit, Sheet, Weather } from '../types/facts.ts';
import type { Entry } from '../server/jsonl.ts';
import type { Presence } from '../public/js/sim/presence.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEKDAYS = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];
const two = (n: number) => String(n).padStart(2, '0');

/** The moment the limit of these tests is lifted at: two hours after noon. The API gives it in seconds. */
const RESET = NOON + 2 * HOUR;
const seconds = (ms: number) => Math.round(ms / 1000);
/** How far this computer's clock is ahead of UTC at noon of the day of the tests, in minutes. */
const HERE = -new Date(NOON).getTimezoneOffset();
/** A city three hours ahead of this computer, wherever the tests are run: at noon here it is 15:00 there. */
const CITY = { offsetMin: HERE + 180 } as Weather;

// ---------------------------------------------------------------------------------------------
// The entry of the transcript
// ---------------------------------------------------------------------------------------------

describe('server/limit.ts: which limit a refused request tells of', () => {
  const at = seconds(RESET);

  test('every sort of refusal met in real transcripts is read by its fields', () => {
    assert.deepEqual(limitOf(LIMIT_REFUSALS.hours(0, at)), { kind: 'hours', resetsAt: RESET });
    assert.deepEqual(limitOf(LIMIT_REFUSALS.week(0, at)), { kind: 'week', resetsAt: RESET });
    assert.deepEqual(limitOf(LIMIT_REFUSALS.modelWithFallback(0, at)), { kind: 'model', resetsAt: RESET });
    assert.deepEqual(limitOf(LIMIT_REFUSALS.modelNeedsCredits(0, at)), { kind: 'model', resetsAt: RESET });
    assert.deepEqual(limitOf(LIMIT_REFUSALS.modelUntimed(0)), { kind: 'model', resetsAt: null });
  });

  test('a refusal that is of no allowance of the account is no limit', () => {
    for (const [name, entry] of Object.entries(OTHER_REFUSALS)) assert.equal(limitOf(entry(0)), null, name);
    for (const none of [undefined, null, 5, 'rate_limit', true, [], [LIMIT_REFUSALS.hours(0, at)], {}, { error: 'rate_limit' }]) {
      assert.equal(limitOf(none), null, JSON.stringify(none));
    }
    // (the error is what makes an entry a refusal for a limit: the same fields beside another error tell of none)
    for (const error of ['server_error', 'RATE_LIMIT', '', null, undefined, ['rate_limit']]) {
      assert.equal(limitOf({ ...LIMIT_REFUSALS.hours(0, at), error }), null, JSON.stringify(error));
    }
  });

  test('the words of the message are never looked at', () => {
    const entry = LIMIT_REFUSALS.hours(0, at);
    for (const text of ['', 'Что-то пошло не так', "You've hit your weekly limit · resets Oct 26", "You've reached your Fable limit. Switch to another model to continue."]) {
      const reworded = { ...entry, message: { ...entry.message, content: [{ type: 'text', text }] } };
      assert.deepEqual(limitOf(reworded), { kind: 'hours', resetsAt: RESET }, text);
    }
    assert.deepEqual(limitOf({ ...entry, message: undefined }), { kind: 'hours', resetsAt: RESET });
    // and words alone make no limit
    const worded: { message: { content: unknown } } = OTHER_REFUSALS.connection(0);
    worded.message.content = [{ type: 'text', text: "You've hit your 5-hour limit · resets 10:10pm (Asia/Tomsk)" }];
    assert.equal(limitOf(worded), null);
  });

  test('the allowance is known by what the API calls it; one that is not known here is a limit all the same', () => {
    const typed = (type: string | number | string[] | null | undefined) => {
      const entry = LIMIT_REFUSALS.hours(0, at);
      entry.quotaLimits.rateLimitType = type as never;
      entry.apiErrorParams.rate_limit_info.rateLimitType = type as never;
      return limitOf(entry);
    };
    assert.deepEqual(typed('five_hour'), { kind: 'hours', resetsAt: RESET });
    assert.deepEqual(typed('seven_day'), { kind: 'week', resetsAt: RESET });
    for (const type of ['seven_day_overage_included', 'monthly', 'FIVE_HOUR', '', 5, null, undefined, ['five_hour'], 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      assert.deepEqual(typed(type), { kind: 'other', resetsAt: RESET }, JSON.stringify(type));
    }
  });

  test('what stands beside the message is taken before what is among the parameters of the error; either is enough', () => {
    const both = LIMIT_REFUSALS.week(0, at);
    both.apiErrorParams.rate_limit_info = { ...both.apiErrorParams.rate_limit_info, rateLimitType: 'five_hour', resetsAt: at + 60 };
    assert.deepEqual(limitOf(both), { kind: 'week', resetsAt: RESET });
    const { quotaLimits: _quota, ...paramsOnly } = LIMIT_REFUSALS.week(0, at);
    assert.deepEqual(limitOf(paramsOnly), { kind: 'week', resetsAt: RESET });
    const { apiErrorParams: _params, ...quotaOnly } = LIMIT_REFUSALS.week(0, at);
    assert.deepEqual(limitOf(quotaOnly), { kind: 'week', resetsAt: RESET });
    // neither: the API said that an allowance is used up, and no more
    assert.deepEqual(limitOf({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', apiError: 'usage_limit_reached' }), { kind: 'other', resetsAt: null });
    // what is no record tells nothing
    for (const junk of ['five_hour', 5, true, [], [{ rateLimitType: 'five_hour', resetsAt: at }]]) {
      const entry = { ...LIMIT_REFUSALS.week(0, at), quotaLimits: junk };
      assert.deepEqual(limitOf(entry), { kind: 'week', resetsAt: RESET }, `${JSON.stringify(junk)} beside the message: the parameters are read`);
      assert.deepEqual(limitOf({ ...quotaOnly, quotaLimits: junk }), { kind: 'other', resetsAt: null }, JSON.stringify(junk));
      assert.deepEqual(limitOf({ ...paramsOnly, apiErrorParams: { rate_limit_info: junk } }), { kind: 'other', resetsAt: null }, JSON.stringify(junk));
      assert.deepEqual(limitOf({ ...paramsOnly, apiErrorParams: junk }), { kind: 'other', resetsAt: null }, JSON.stringify(junk));
    }
  });

  test('a limit of one model is known by the error, or by another model being offered', () => {
    const offered = (value: unknown) => {
      const entry = LIMIT_REFUSALS.hours(0, at);
      entry.quotaLimits.unifiedRateLimitFallbackAvailable = value as never;
      return limitOf(entry)!.kind;
    };
    assert.equal(offered(true), 'model');
    for (const not of [false, undefined, null, 'true', 1, {}, []]) assert.equal(offered(not), 'hours', JSON.stringify(not));
    assert.equal(limitOf({ ...LIMIT_REFUSALS.hours(0, at), apiError: 'model_requires_usage_credits' })!.kind, 'model');
    for (const other of ['usage_limit_reached', 'MODEL_REQUIRES_USAGE_CREDITS', '', null, 5]) {
      assert.equal(limitOf({ ...LIMIT_REFUSALS.hours(0, at), apiError: other })!.kind, 'hours', JSON.stringify(other));
    }
  });

  test('the moment it is lifted at is given in seconds; what is no such moment is not known, and the limit stays', () => {
    const lifted = (resetsAt: number | string | boolean | number[] | { seconds: number; } | null | undefined) => {
      const entry = LIMIT_REFUSALS.hours(0, resetsAt);
      return limitOf(JSON.parse(JSON.stringify(entry)));
    };
    assert.deepEqual(lifted(1795360200), { kind: 'hours', resetsAt: 1795360200000 });
    assert.deepEqual(lifted(1795360200.4), { kind: 'hours', resetsAt: 1795360200400 });
    assert.deepEqual(lifted(1), { kind: 'hours', resetsAt: 1000 });
    for (const odd of [undefined, null, 0, -1795360200, '1795360200', [1795360200], { seconds: 1795360200 }, true, 1e11, 1795360200000]) {
      assert.deepEqual(lifted(odd), { kind: 'hours', resetsAt: null }, JSON.stringify(odd));
    }
    for (const beyond of [NaN, Infinity, -Infinity]) {
      const entry = LIMIT_REFUSALS.hours(0, beyond);
      assert.deepEqual(limitOf(entry), { kind: 'hours', resetsAt: null }, String(beyond));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The turn it broke off
// ---------------------------------------------------------------------------------------------

const AGENT: Identity = { id: 'session-1', role: 'main', parentId: null, title: null, agentType: null, finished: false };
const HELPER: Identity = { id: 'session-1/agent-1', role: 'sub', parentId: 'session-1', title: 'Find every call', agentType: 'Explore', finished: false };

function stateOf(entries: Entry[]) {
  const state = createState();
  for (const entry of entries) applyEntry(state, entry);
  return state;
}
const sheetOf = (entries: Entry[], identity: Identity = AGENT) => toFact(stateOf(entries), identity);

/** A turn that edits a file and asks the model again. */
const WORKED = [prompt(0), request(100), call(1000, 'm1', 't1', 'Edit', { file_path: `${SHOP}\\login.js` }), result(2000, 't1'), request(2100)];
/** The same turn, refused for the five-hour limit. */
const BROKEN = [...WORKED, LIMIT_REFUSALS.hours(3000, seconds(RESET))];
/** How a sheet says that its turn is over: all of it. */
const endOf = (sheet: Sheet) => ({ phase: sheet.phase, ended: sheet.ended, error: sheet.error, endId: sheet.endId, limit: sheet.limit });
const NO_END = { phase: 'thinking', ended: null, error: null, endId: null, limit: null };

describe('server/sessionState.ts: the turn a limit broke off', () => {
  test('its sheet says that it broke off, and on which limit', () => {
    const sheet = sheetOf(BROKEN);
    assert.deepEqual({ ...endOf(sheet), endId: null }, { phase: 'done', ended: 'error', error: 'rate_limit', endId: null, limit: { kind: 'hours', resetsAt: RESET } });
    assert.match(sheet.endId!, /^[\w-]{12}$/);
    assert.equal(sheet.report, null, 'what the harness wrote in its name is no report of the agent');
    assert.equal(sheet.model, MODEL, 'the model that ran into the limit: the message of the harness is of no model');
    assert.deepEqual(sheet.turn, { calls: 1, failed: 0, files: 1 }, 'what the turn did before is counted');
    assert.equal(sheet.lastEventAt, NOON + 3000);
    assert.deepEqual(sheet.pending, []);
  });

  test('every sort of limit is carried as it was read; a failure of another sort carries none', () => {
    for (const [name, refused] of Object.entries(LIMIT_REFUSALS)) {
      const entry = refused(3000, seconds(RESET));
      const sheet = sheetOf([...WORKED, entry]);
      assert.deepEqual(sheet.limit, limitOf(entry), name);
      assert.notEqual(sheet.limit, null, name);
      assert.deepEqual([sheet.phase, sheet.ended, sheet.error], ['done', 'error', 'rate_limit'], name);
    }
    for (const [name, refused] of Object.entries(OTHER_REFUSALS)) {
      const sheet = sheetOf([...WORKED, refused(3000)]);
      assert.equal(sheet.limit, null, name);
      assert.deepEqual([sheet.phase, sheet.ended], ['done', 'error'], name);
    }
  });

  test('a turn that ends in any other way has run into no limit', () => {
    const done = sheetOf([...WORKED, says(3000, 'm2', 'Готово.')]);
    assert.deepEqual([done.ended, done.limit], ['completed', null]);
    const stopped = sheetOf([...WORKED, { type: 'user', timestamp: new Date(NOON + 3000).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } }]);
    assert.deepEqual([stopped.ended, stopped.limit], ['interrupted', null]);
    assert.equal(sheetOf(WORKED).limit, null, 'a turn that runs');
    assert.equal(sheetOf([]).limit, null, 'a session nothing is known of');
    // an answer that carried the fields of a refusal would be an answer all the same: a limit is what broke a turn off
    const odd = { ...says(3000, 'm2', 'Готово.'), error: 'rate_limit', apiError: 'usage_limit_reached', quotaLimits: { rateLimitType: 'five_hour', resetsAt: seconds(RESET) } };
    assert.notEqual(limitOf(odd), null);
    const answered = sheetOf([...WORKED, odd]);
    assert.deepEqual([answered.ended, answered.limit], ['completed', null]);
  });

  test('a helper runs into the limits of the same account', () => {
    const sheet = sheetOf(BROKEN, HELPER);
    assert.deepEqual(sheet.limit, { kind: 'hours', resetsAt: RESET });
    assert.equal(sheet.report, null);
  });

  test('the model of the session is the one it asks: a request that is refused has no answer to name it', () => {
    const OPUS = 'claude-opus-5-5';
    // the person changes the model, and the first request to the new one is refused
    const switched = sheetOf([...WORKED, says(3000, 'm2', 'Готово.'), prompt(60e3), request(61e3, OPUS), LIMIT_REFUSALS.modelUntimed(62e3)]);
    assert.deepEqual([switched.model, switched.limit], [OPUS, { kind: 'model', resetsAt: null }], 'the limit is of the model that was asked, not of the one that answered last');
    // a session refused before any answer
    const fresh = sheetOf([prompt(0), request(100, OPUS), LIMIT_REFUSALS.modelUntimed(200)]);
    assert.equal(fresh.model, OPUS);
    // the model is known as soon as it is asked, and an answer of another model (there is none in real transcripts) would say so
    assert.equal(sheetOf([prompt(0), request(100, OPUS)]).model, OPUS);
    assert.equal(sheetOf([prompt(0), request(100, OPUS), says(200, 'm1', 'Готово.')]).model, MODEL);
    // a transcript of a harness that wrote no requests: the model that answered last
    const older = sheetOf([prompt(0), call(1000, 'm1', 't1', 'Read', {}), result(2000, 't1'), LIMIT_REFUSALS.modelUntimed(3000)]);
    assert.equal(older.model, MODEL);
    // a request that names no model, or names junk, changes nothing
    for (const params of [undefined, null, {}, { model: '' }, { model: 5 }, { model: null }, 'claude-opus-5-5', ['claude-opus-5-5']]) {
      const sheet = sheetOf([...WORKED, { type: 'api-request', timestamp: new Date(NOON + 5000).toISOString(), params }]);
      assert.equal(sheet.model, MODEL, JSON.stringify(params));
    }
  });

  test('the limit is of the last turn: the next turn leaves it behind', () => {
    const state = stateOf(BROKEN);
    const broken = endOf(toFact(state, AGENT));
    applyEntry(state, prompt(60e3, 'Продолжай'));
    assert.deepEqual(endOf(toFact(state, AGENT)), broken, 'a prompt the model has not taken up begins nothing');
    applyEntry(state, request(61e3));
    assert.deepEqual(endOf(toFact(state, AGENT)), NO_END);
    applyEntry(state, says(62e3, 'm9', 'Готово.'));
    const after = toFact(state, AGENT);
    assert.deepEqual([after.phase, after.ended, after.error, after.limit], ['done', 'completed', null, null]);
  });

  test('running into the same limit again is another end of a turn, and the same limit', () => {
    const first = sheetOf(BROKEN);
    const again = sheetOf([...BROKEN, prompt(60e3, 'Продолжай'), request(61e3), LIMIT_REFUSALS.hours(62e3, seconds(RESET))]);
    assert.deepEqual(again.limit, first.limit);
    assert.notEqual(again.endId, first.endId);
    assert.deepEqual(again.turn, { calls: 0, failed: 0, files: 0 }, 'the turn that was refused at once did nothing');
  });

  test('an idle session that compacts its context keeps the end of its last turn, limit and all', () => {
    const before = endOf(sheetOf(BROKEN));
    const state = stateOf([...BROKEN, request(600e3)]);
    assert.deepEqual(endOf(toFact(state, AGENT)), NO_END, 'while the request runs nobody knows what it will be');
    applyEntry(state, compacted(601e3));
    assert.deepEqual(endOf(toFact(state, AGENT)), before);
  });

  test('a turn that goes on after its end has no end any more: neither how it ended nor a limit is told of it', () => {
    // (the harness fed something back and the model answers; the answer's first line is of a message that will call a tool)
    const state = stateOf(BROKEN);
    applyEntry(state, lineOf(70e3, 'm5', { type: 'text', text: 'Продолжаю.' }, 'tool_use'));
    assert.deepEqual(endOf(toFact(state, AGENT)), NO_END);
    // and the same after a turn that ran to its end
    const done = stateOf([...WORKED, says(3000, 'm2', 'Готово.')]);
    applyEntry(done, lineOf(70e3, 'm5', { type: 'thinking', thinking: '…' }, 'tool_use'));
    const sheet = toFact(done, AGENT);
    assert.deepEqual(endOf(sheet), NO_END);
    assert.equal(sheet.report, null, 'a turn that runs has no report');
  });

  test('a limit is told to a relay at every level of detail: it says nothing of the work', () => {
    const facts = [sheetOf(BROKEN), sheetOf(BROKEN, HELPER)];
    for (const level of LEVELS) {
      for (const digest of [false, true]) {
        const sent = cleanFacts(wire(redactFacts(facts, level, { digest })), 0)!;
        assert.deepEqual(sent.map(fact => fact.limit), [{ kind: 'hours', resetsAt: RESET }, { kind: 'hours', resetsAt: RESET }], `${level}, digest ${digest}`);
        assert.deepEqual(sent.map(fact => fact.model), [MODEL, MODEL], 'and the model whose limit it may be');
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The reading of the town
// ---------------------------------------------------------------------------------------------

describe('the town: whether a limit still holds, and what it is called', () => {
  let presence: typeof import('../public/js/sim/presence.ts');
  let text: typeof import('../public/js/ui/text.ts');
  let weather: typeof import('../public/js/sim/weather.ts');
  let tiers: Awaited<ReturnType<typeof loadTown>>['tiers'];

  before(async () => {
    ({ presence, text, weather, tiers } = await loadTown());
  });

  /** The sheet of an agent whose turn broke off at noon on the given limit (null: on a failure of another sort). */
  const broken = (limit: Limit | null, more: Partial<Sheet> = {}): Sheet => ({ ...sheetOf(BROKEN), lastEventAt: NOON, limit, ...more });
  const HOURS: Limit = { kind: 'hours', resetsAt: RESET };
  const until = { kind: 'hours', model: null, resetsAt: RESET, lifted: false };

  test('a limit holds until the moment it is lifted at', () => {
    assert.deepEqual(presence.limitAt(broken(HOURS), NOON), { ...until, leftMs: 2 * HOUR });
    assert.deepEqual(presence.limitAt(broken(HOURS), RESET - 1), { ...until, leftMs: 1 });
    assert.deepEqual(presence.limitAt(broken(HOURS), RESET), { ...until, leftMs: 0, lifted: true });
    assert.deepEqual(presence.limitAt(broken(HOURS), RESET + DAY), { ...until, leftMs: 0, lifted: true });
    assert.deepEqual(presence.limitAt(broken(HOURS), NOON - HOUR), { ...until, leftMs: 3 * HOUR }, 'a clock that is behind');
  });

  test('one that names no moment holds for as long as its turn is the last; a limit of a model is of the model of the session', () => {
    const untimed = broken({ kind: 'model', resetsAt: null });
    for (const now of [NOON, NOON + 30 * DAY]) {
      assert.deepEqual(presence.limitAt(untimed, now), { kind: 'model', model: MODEL, resetsAt: null, leftMs: null, lifted: false });
    }
    assert.equal(presence.limitAt(broken({ kind: 'model', resetsAt: RESET }, { model: null }), NOON)!.model, null, 'a session whose model is not known');
    assert.equal(presence.limitAt(broken({ kind: 'week', resetsAt: RESET }), NOON)!.model, null, 'a limit of the whole account is of no model');
  });

  test('a sheet without a limit has none: a failure of another sort, a turn that runs, a server that tells of no limits', () => {
    assert.equal(presence.limitAt(broken(null), NOON), null);
    assert.equal(presence.limitAt(sheetOf(WORKED), NOON), null);
    const { limit: _limit, ...older } = broken(HOURS);
    assert.equal(presence.limitAt(older as Sheet, NOON), null);
  });

  test('a session a limit holds up lives its day like any other; awake, it shows that it waits for the limit', () => {
    const at = (idleMs: number) => NOON + idleMs;
    // (what rests: the modes that carry the limit)
    type Resting = Extract<Presence, { limit: unknown }>;
    const stages: Array<[string, number, string]> = [['break', 1 * MIN, 'warn'], ['leisure', 10 * MIN, 'note'], ['home', 60 * MIN, 'home'], ['sleep', 3 * HOUR, 'zzz']];
    for (const [mode, idleMs, otherwise] of stages) {
      const far: Limit = { kind: 'week', resetsAt: NOON + 3 * DAY };
      const held = presence.derivePresence(broken(far), [], at(idleMs), tiers) as Resting;
      const failed = presence.derivePresence(broken(null), [], at(idleMs), tiers) as Resting;
      assert.deepEqual([held.mode, failed.mode], [mode, mode], 'the limit does not change where the agent is');
      assert.equal(held.icon, mode === 'sleep' ? 'zzz' : 'wait', mode);
      assert.equal(failed.icon, otherwise, mode);
      assert.deepEqual(held.limit, presence.limitAt(broken(far), at(idleMs)), 'what is read of the limit goes with the presence');
      assert.equal(failed.limit, null);
    }
    // once it is lifted nothing is waited for: the session is one whose turn broke off
    const lifted = presence.derivePresence(broken({ kind: 'hours', resetsAt: NOON + 30 * SEC }), [], at(1 * MIN), tiers) as Resting;
    assert.deepEqual([lifted.mode, lifted.icon, lifted.limit!.lifted], ['break', 'warn', true]);
    // a turn that runs, or waits for its helpers, is read as before
    assert.equal((presence.derivePresence(sheetOf(WORKED), [], NOON + 3000, tiers) as Presence & { limit?: unknown }).limit, undefined);
    const withHelper = presence.derivePresence(broken(HOURS), [{ ...sheetOf(WORKED, HELPER) }], at(1 * MIN), tiers);
    assert.equal(withHelper.mode, 'supervise');
  });

  test('the limits that hold the town up: each once, the one to wait for first', () => {
    const fable: Limit = { kind: 'model', resetsAt: NOON + 3 * DAY };
    const week: Limit = { kind: 'week', resetsAt: NOON + 2 * DAY };
    const facts = [
      broken(fable, { id: 'a' }),
      broken(HOURS, { id: 'b' }),
      broken(HOURS, { id: 'b/agent-1', role: 'sub', parentId: 'b' }),
      broken(week, { id: 'c' }),
      broken(HOURS, { id: 'd' }),
      broken({ kind: 'model', resetsAt: null }, { id: 'e' }),
      broken({ kind: 'model', resetsAt: null }, { id: 'f', model: 'claude-opus-5-5' }),
      broken({ kind: 'other', resetsAt: null }, { id: 'g' }),
      broken(null, { id: 'h' }),
      { ...sheetOf(WORKED), id: 'i' },
      broken({ kind: 'hours', resetsAt: NOON - HOUR }, { id: 'j' }),
    ];
    const listed = (limits: ReturnType<typeof presence.limitsAt>) => limits.map(limit => [limit.kind, limit.model, limit.resetsAt, limit.leftMs]);
    const expected = [
      // limits of the whole account first: the one lifted last, then the one lifted sooner, then the one that names no moment
      ['week', null, NOON + 2 * DAY, 2 * DAY],
      ['hours', null, RESET, 2 * HOUR],
      ['other', null, null, null],
      // then those of one model: the one whose moment is known, then the others (always in the same order)
      ['model', MODEL, NOON + 3 * DAY, 3 * DAY],
      ['model', MODEL, null, null],
      ['model', 'claude-opus-5-5', null, null],
    ];
    assert.deepEqual(listed(presence.limitsAt(facts, NOON)), expected);
    // whoever reports first, the order is the same
    assert.deepEqual(listed(presence.limitsAt([...facts].reverse(), NOON)), expected);
    assert.deepEqual(listed(presence.limitsAt([facts[6], facts[5], facts[0], facts[3]], NOON)), [expected[0], expected[3], expected[4], expected[5]]);
    assert.deepEqual(listed(presence.limitsAt([facts[5], facts[6]], NOON)), listed(presence.limitsAt([facts[6], facts[5]], NOON)));
    // as their moments come, they are lifted one by one
    assert.deepEqual(listed(presence.limitsAt(facts, RESET)).map(([kind]) => kind), ['week', 'other', 'model', 'model', 'model']);
    assert.deepEqual(listed(presence.limitsAt(facts, NOON + 10 * DAY)).map(([kind]) => kind), ['other', 'model', 'model']);
    assert.deepEqual(presence.limitsAt([], NOON), []);
    assert.deepEqual(presence.limitsAt([facts[8], facts[9], facts[10]], NOON), []);
  });

  test('two limits are one when they are of the same allowance and lifted at the same moment', () => {
    const key = presence.limitKey;
    const one = { kind: 'model', model: MODEL, resetsAt: RESET };
    assert.equal(key(one), key({ ...one, leftMs: 5, lifted: false } as typeof one));
    for (const other of [{ ...one, kind: 'hours' }, { ...one, model: 'claude-opus-5-5' }, { ...one, model: null }, { ...one, resetsAt: RESET + 1000 }, { ...one, resetsAt: null }]) {
      assert.notEqual(key(other), key(one), JSON.stringify(other));
    }
  });

  test('how long is left, to the minute', () => {
    const cases: Array<[number, string | null]> = [
      [-5, null], [0, null], [59999, null], [MIN, '1 МИН'], [59 * MIN + 59 * SEC, '59 МИН'], [HOUR, '1 Ч'], [HOUR + MIN, '1 Ч 1 МИН'],
      [23 * HOUR + 59 * MIN, '23 Ч 59 МИН'], [DAY, '1 ДН'], [DAY + 59 * MIN, '1 ДН'], [DAY + HOUR, '1 ДН 1 Ч'], [2 * DAY + 5 * HOUR + 30 * MIN, '2 ДН 5 Ч'], [7 * DAY, '7 ДН'],
    ];
    for (const [ms, wording] of cases) assert.equal(text.timeLeft(ms), wording, `${ms} ms`);
    assert.equal(text.timeLeft(null), null, 'not known');
  });

  test('a limit by its name', () => {
    assert.equal(text.limitName({ kind: 'hours', model: null }), '5-ЧАСОВОЙ ЛИМИТ');
    assert.equal(text.limitName({ kind: 'week', model: null }), 'НЕДЕЛЬНЫЙ ЛИМИТ');
    assert.equal(text.limitName({ kind: 'model', model: MODEL }), 'ЛИМИТ FABLE 5.2');
    assert.equal(text.limitName({ kind: 'model', model: null }), 'ЛИМИТ МОДЕЛИ');
    assert.equal(text.limitName({ kind: 'other', model: null }), 'ЛИМИТ');
    assert.equal(text.limitName({ kind: 'hours', model: MODEL }), '5-ЧАСОВОЙ ЛИМИТ', 'a limit of the whole account is of no model');
    for (const kind of ['monthly', '', 'constructor', '__proto__', 'toString']) assert.equal(text.limitName({ kind, model: null }), 'ЛИМИТ', kind);
  });

  test('a model by its name: as running text has it, and as the town writes it', () => {
    assert.equal(text.modelTitle('claude-fable-5-2'), 'Fable 5.2');
    assert.equal(text.modelTitle('claude-opus-5-5'), 'Opus 5.5');
    assert.equal(text.modelTitle('claude-haiku-5-5-20261001'), 'Haiku 5.5');
    assert.equal(text.modelTitle('some-other-model'), 'Some Other Model');
    assert.equal(text.modelTitle(null), '');
    for (const model of ['claude-fable-5-2', 'claude-opus-5-5', 'some-other-model', null, '']) assert.equal(text.modelName(model), text.modelTitle(model).toUpperCase());
    assert.equal(text.modelName('claude-fable-5-2'), 'FABLE 5.2');
  });

  test('what stands in the way of a session: how long still, or that the way is free again', () => {
    const line = (limit: Limit, now: number) => text.limitLine(presence.limitAt(broken(limit), now)!);
    assert.equal(line(HOURS, NOON), '5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 2 Ч');
    assert.equal(line(HOURS, NOON + 4 * SEC), '5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 1 Ч 59 МИН');
    assert.equal(line(HOURS, RESET - 30 * SEC), '5-ЧАСОВОЙ ЛИМИТ: ВОТ-ВОТ СНИМУТ');
    assert.equal(line(HOURS, RESET), '5-ЧАСОВОЙ ЛИМИТ СНЯТ: МОЖНО ПРОДОЛЖАТЬ');
    assert.equal(line({ kind: 'week', resetsAt: NOON + 2 * DAY + 5 * HOUR }, NOON), 'НЕДЕЛЬНЫЙ ЛИМИТ: ЕЩЁ 2 ДН 5 Ч');
    assert.equal(line({ kind: 'model', resetsAt: null }, NOON), 'ЛИМИТ FABLE 5.2 ИСЧЕРПАН');
    assert.equal(line({ kind: 'model', resetsAt: RESET }, RESET + 1), 'ЛИМИТ FABLE 5.2 СНЯТ: МОЖНО ПРОДОЛЖАТЬ');
  });

  test('the status of an agent a limit holds up says the limit; of any other failure, the failure', () => {
    const status = (fact: ReturnType<typeof broken>, now: number) => text.statusLine(fact, presence.derivePresence(fact, [], now, tiers));
    assert.equal(status(broken(HOURS), NOON + 4 * SEC), '5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 1 Ч 59 МИН');
    assert.equal(status(broken(HOURS), NOON + 90 * MIN), '5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 30 МИН', 'at home too');
    assert.equal(status(broken(HOURS), RESET + MIN), '5-ЧАСОВОЙ ЛИМИТ СНЯТ: МОЖНО ПРОДОЛЖАТЬ');
    assert.equal(status(broken({ kind: 'model', resetsAt: null }), NOON + 5 * HOUR), 'ЛИМИТ FABLE 5.2 ИСЧЕРПАН', 'asleep too');
    assert.equal(status(broken(null), NOON + 4 * SEC), 'ОШИБКА API: ЛИМИТ ЗАПРОСОВ', 'a refusal that named no allowance');
    assert.equal(status(broken(null, { error: 'server_error' }), NOON + 4 * SEC), 'ОШИБКА API: СБОЙ СЕРВЕРА');
    // the bot's /status says the same, the way a chat message is written
    const statusOf = createStatusLine({ presence, text, tiers });
    assert.equal(statusOf(broken(HOURS) as Fact, [], NOON + 4 * MIN), '5-часовой лимит: ещё 1 ч 56 мин, 4 мин назад');
    assert.equal(statusOf(broken(HOURS) as Fact, [], RESET + MIN), '5-часовой лимит снят: можно продолжать, 2 ч 1 мин назад');
  });

  test('a moment to come, as the clock will show it: the time while that is today, the day too when it is not', () => {
    const tuesday = (hour: number) => ({ weekday: 2, hour, minute: 5 });
    assert.equal(text.timeText({ hour: 9, minute: 5 }), '09:05');
    assert.equal(text.timeText({ hour: 0, minute: 0 }), '00:00');
    assert.equal(text.untilText(tuesday(21), tuesday(12), 9 * HOUR), '21:05');
    assert.equal(text.untilText({ weekday: 3, hour: 1, minute: 0 }, tuesday(23), 2 * HOUR), 'СР 01:00', 'after midnight it is another day');
    assert.equal(text.untilText({ weekday: 4, hour: 9, minute: 0 }, tuesday(12), 2 * DAY), 'ЧТ 09:00');
    assert.equal(text.untilText(tuesday(14), tuesday(12), 7 * DAY + 2 * HOUR), 'ВТ 14:05', 'the same day of another week');
    assert.equal(text.untilText(tuesday(11), tuesday(12), DAY - HOUR), '11:05', 'less than a day ahead');
    assert.equal(text.untilText(tuesday(12), tuesday(12), DAY), 'ВТ 12:05', 'a day ahead to the minute: not today');
    // (the clocks of the town are those of sim/weather.ts)
    const then = weather.townClock(CITY, RESET, new Date(RESET));
    const today = weather.townClock(CITY, NOON, new Date(NOON));
    assert.deepEqual([then.hour, then.minute, today.hour, then.weekday === today.weekday], [17, 0, 15, true]);
    assert.equal(text.untilText(then, today, 2 * HOUR), '17:00');
  });

  test('the limit that holds the town up, from the fullest wording to the shortest; for the roof sign, in two lines', () => {
    const holding = (limit: Limit, now: number) => presence.limitsAt([broken(limit)], now)[0];
    const hours = holding(HOURS, NOON + 4 * SEC);
    assert.equal(text.limitUntil(hours, '14:00'), '5-ЧАСОВОЙ ЛИМИТ ДО 14:00');
    assert.deepEqual(text.limitNote(hours, '14:00'), ['5-ЧАСОВОЙ ЛИМИТ ДО 14:00 · ЕЩЁ 1 Ч 59 МИН', '5-ЧАСОВОЙ ЛИМИТ ДО 14:00', 'ЛИМИТ ДО 14:00']);
    assert.deepEqual(text.limitNote(holding(HOURS, RESET - 20 * SEC), '14:00'), ['5-ЧАСОВОЙ ЛИМИТ ДО 14:00', 'ЛИМИТ ДО 14:00'], 'under a minute there is nothing to count');
    const fable = holding({ kind: 'model', resetsAt: NOON + 2 * DAY }, NOON);
    assert.deepEqual(text.limitNote(fable, 'ЧТ 12:00'), ['ЛИМИТ FABLE 5.2 ДО ЧТ 12:00 · ЕЩЁ 2 ДН', 'ЛИМИТ FABLE 5.2 ДО ЧТ 12:00', 'ЛИМИТ ДО ЧТ 12:00']);
    const untimed = holding({ kind: 'model', resetsAt: null }, NOON);
    assert.equal(text.limitUntil(untimed, null), 'ЛИМИТ FABLE 5.2 ИСЧЕРПАН');
    assert.deepEqual(text.limitNote(untimed, null), ['ЛИМИТ FABLE 5.2 ИСЧЕРПАН', 'ЛИМИТ ИСЧЕРПАН']);
    assert.deepEqual(text.limitNote(holding({ kind: 'other', resetsAt: null }, NOON), null), ['ЛИМИТ ИСЧЕРПАН']);
    assert.deepEqual(text.limitNote(holding({ kind: 'other', resetsAt: RESET }, NOON), '14:00'), ['ЛИМИТ ДО 14:00 · ЕЩЁ 2 Ч', 'ЛИМИТ ДО 14:00']);
    for (const wordings of [text.limitNote(hours, '14:00'), text.limitNote(fable, 'ЧТ 12:00'), text.limitNote(untimed, null)]) {
      wordings.slice(1).forEach((wording, i) => assert.ok(wording.length < wordings[i].length, `${wording} is shorter than ${wordings[i]}`));
    }
    assert.deepEqual(text.limitSign('14:00'), ['ЛИМИТ', 'ДО 14:00']);
    assert.deepEqual(text.limitSign('ЧТ 12:00'), ['ЛИМИТ', 'ДО ЧТ 12:00']);
    assert.deepEqual(text.limitSign(null), ['ЛИМИТ', 'ИСЧЕРПАН']);
  });
});

// ---------------------------------------------------------------------------------------------
// The stage: the roof sign, the word over the head
// ---------------------------------------------------------------------------------------------

describe('the town: the roof sign tells when a limit begins to hold it up and when its time is up', () => {
  let Director: typeof import('../public/js/sim/director.ts').Director;
  let signAt: typeof import('../public/js/sim/roofsign.ts').signAt;
  let font: typeof import('../public/js/gfx/font.ts');
  let events: typeof import('../public/js/sim/events.ts');
  let townClock: typeof import('../public/js/sim/weather.ts').townClock;
  let tiers: import('../public/js/config.ts').Tiers;

  before(async () => {
    const [directorModule, roofsign, fontModule, eventsModule, weatherModule, config] = await Promise.all([
      import('../public/js/sim/director.ts'), import('../public/js/sim/roofsign.ts'), import('../public/js/gfx/font.ts'), import('../public/js/sim/events.ts'), import('../public/js/sim/weather.ts'), import('../public/js/config.ts'),
    ]);
    ({ Director } = directorModule);
    ({ signAt } = roofsign);
    font = fontModule;
    events = eventsModule;
    ({ townClock } = weatherModule);
    tiers = config.TIERS.live;
  });

  const inCity = (moment: number) => townClock(CITY, moment, new Date(moment));
  const directorOf = () => new Director(tiers, { clockAt: inCity });
  const running = () => sheetOf(WORKED);
  const broken = (limit: Limit | null = { kind: 'hours', resetsAt: RESET }, more: Partial<Sheet> = {}): Sheet => ({ ...sheetOf(BROKEN), limit, ...more });
  /** What the roof sign has to say once the director has had `seconds` to itself. */
  function signAfter(director: InstanceType<typeof Director>, seconds: number) {
    director.update(seconds);
    const { headline, weatherSign, limitSign } = director.scene;
    return { headline, weatherSign, limitSign };
  }

  test('a turn that breaks off on a limit: the news on the sign, the limit on it from then on, the word over the head', () => {
    const director = directorOf();
    director.cast([running()], NOON + 2500);
    assert.deepEqual([director.limit, director.limits], [null, []]);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: null });

    director.cast([broken()], NOON + 4000);
    assert.deepEqual(director.limit, { kind: 'hours', model: null, resetsAt: RESET, leftMs: 2 * HOUR - 4000, until: '17:00' });
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ ВЫШЕЛ', weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] });
    assert.deepEqual(director.effects.words.map(word => [word.text, word.final]), [['ЛИМИТ', true]]);
    assert.ok(director.takeCues().some(cue => cue.name === 'crash'), 'a broken turn is heard as before');

    // the news goes, the limit stays; looking again is no news
    assert.equal(signAfter(director, 5).headline, 'ЛИМИТ ВЫШЕЛ', 'news of a limit stays longer than other news');
    assert.deepEqual(signAfter(director, 2), { headline: null, weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] });
    director.cast([broken()], NOON + 20 * MIN);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] });
    assert.equal(director.limit!.leftMs, 100 * MIN);

    // its time is up: the sign says so, and the town hears it
    director.takeCues();
    director.cast([broken()], RESET + 1000);
    assert.deepEqual([director.limit, director.limits], [null, []]);
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ СНЯТ', weatherSign: null, limitSign: null });
    assert.deepEqual(director.takeCues(), [{ name: 'ok', x: null }]);
    director.cast([broken()], RESET + 2000);
    assert.deepEqual(director.takeCues(), [], 'said once');
    assert.equal(signAfter(director, 7).headline, null);
  });

  test('a failure of another sort is a failure: no limit on the sign, the old word over the head', () => {
    const director = directorOf();
    director.cast([running()], NOON + 2500);
    director.cast([broken((null)!)], NOON + 4000);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: null });
    assert.deepEqual(director.effects.words.map(word => word.text), ['СБОЙ']);
    // (what broke a turn is said by the event itself)
    const memo = events.memoOf(running());
    assert.deepEqual(events.eventsSince(memo, broken()), [{ type: 'turnBroken', limit: true }]);
    assert.deepEqual(events.eventsSince(memo, broken((null)!)), [{ type: 'turnBroken', limit: false }]);
    const { limit: _limit, ...older } = broken();
    assert.deepEqual(events.eventsSince(memo, older as Sheet), [{ type: 'turnBroken', limit: false }], 'a sheet of a server that tells of no limits');
  });

  test('what the town opens with is not news; neither is a limit that is gone before its time', () => {
    const director = directorOf();
    director.cast([broken()], NOON + 4000);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] });
    assert.deepEqual(director.effects.words, []);
    // the person went on in that session (on another model, say): the limit is no longer in anybody's way
    director.cast([running()], NOON + 10 * MIN);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: null });
    assert.deepEqual(director.takeCues().filter(cue => cue.name === 'ok'), []);
    // a town that opens after the limit was lifted says nothing of it
    const later = directorOf();
    later.cast([broken()], RESET + HOUR);
    assert.deepEqual(signAfter(later, 0.1), { headline: null, weatherSign: null, limitSign: null });
  });

  test('of several limits the sign shows the one to wait for; each is news when it comes, and when its time is up', () => {
    const director = directorOf();
    const fable = broken({ kind: 'model', resetsAt: NOON + 2 * DAY }, { id: 'a' });
    director.cast([fable, { ...running(), id: 'b' }], NOON + 1000);
    assert.deepEqual(signAfter(director, 10).limitSign, ['ЛИМИТ', 'ДО ЧТ 15:00']);
    assert.equal(director.limit!.model, MODEL);

    // another session runs into the five-hour limit: that one holds everything up, so it is shown
    director.cast([fable, broken(undefined, { id: 'b' })], NOON + 4000);
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ ВЫШЕЛ', weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] });
    assert.equal(director.limits.length, 2);
    director.update(10);

    // its time is up; the limit of the model still holds
    director.cast([fable, broken(undefined, { id: 'b' })], RESET);
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ СНЯТ', weatherSign: null, limitSign: ['ЛИМИТ', 'ДО ЧТ 15:00'] });
    director.update(10);
    director.cast([fable, broken(undefined, { id: 'b' })], NOON + 2 * DAY);
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ СНЯТ', weatherSign: null, limitSign: null });
  });

  test('a limit that names no moment is "used up", and is never said to be lifted', () => {
    const director = directorOf();
    director.cast([running()], NOON + 2500);
    director.cast([broken({ kind: 'model', resetsAt: null })], NOON + 4000);
    assert.deepEqual(director.limit, { kind: 'model', model: MODEL, resetsAt: null, leftMs: null, until: null });
    assert.deepEqual(signAfter(director, 0.1), { headline: 'ЛИМИТ ВЫШЕЛ', weatherSign: null, limitSign: ['ЛИМИТ', 'ИСЧЕРПАН'] });
    director.update(10);
    director.cast([running()], NOON + 30 * DAY);
    assert.deepEqual(signAfter(director, 0.1), { headline: null, weatherSign: null, limitSign: null });
  });

  test('a director that is told of no clock tells the moment by the clock of this device', () => {
    const director = new Director(tiers);
    director.cast([broken()], NOON + 4000);
    assert.equal(director.limit!.until, '14:00', 'two hours after noon here');
    const week = new Director(tiers);
    week.cast([broken({ kind: 'week', resetsAt: NOON + 2 * DAY + 90 * MIN })], NOON);
    assert.equal(week.limit!.until, 'ЧТ 13:30');
  });

  test('the sign takes turns: the name of the town, the weather when it is known, the two lines of the limit', () => {
    const turns = (scene: Parameters<typeof signAt>[1], seconds: number) => Array.from({ length: seconds }, (_, t) => signAt(t + 0.5, scene)).map(turn => turn.text || turn.kind);
    const runs = (list: ReturnType<typeof turns>) => list.reduce((found, item) => {
      if (found.length && found.at(-1)![0] === item) found.at(-1)![1]++;
      else found.push([item, 1]);
      return found;
    }, [] as Array<[string, number]>);
    assert.deepEqual(runs(turns({ weatherSign: null, limitSign: null }, 30)), [['name', 30]]);
    assert.deepEqual(runs(turns({ weatherSign: '+3° ПАСМУРНО', limitSign: null }, 24)), [['name', 8], ['+3° ПАСМУРНО', 4], ['name', 8], ['+3° ПАСМУРНО', 4]], 'as it was before there were limits');
    assert.deepEqual(runs(turns({ weatherSign: '+3° ПАСМУРНО', limitSign: ['ЛИМИТ', 'ДО 17:00'] }, 36)), [
      ['name', 8], ['+3° ПАСМУРНО', 4], ['ЛИМИТ', 3], ['ДО 17:00', 3], ['name', 8], ['+3° ПАСМУРНО', 4], ['ЛИМИТ', 3], ['ДО 17:00', 3],
    ]);
    assert.deepEqual(runs(turns({ weatherSign: null, limitSign: ['ЛИМИТ', 'ИСЧЕРПАН'] }, 14)), [['name', 8], ['ЛИМИТ', 3], ['ИСЧЕРПАН', 3]]);
    assert.equal(signAt(0, { weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] }).kind, 'name');
    assert.equal(signAt(8, { weatherSign: null, limitSign: ['ЛИМИТ', 'ДО 17:00'] }).kind, 'limit');
    // whatever the sign may have to show fits on it: it is 74 pixels wide
    const widest = ['ЛИМИТ', 'ИСЧЕРПАН', 'ДО 23:59', 'ДО ЧТ 23:59', 'ДО СБ 00:00', 'ЛИМИТ ВЫШЕЛ', 'ЛИМИТ СНЯТ'];
    for (const line of widest) assert.ok(font.textWidth(line) <= 72, `${line} is ${font.textWidth(line)} pixels wide`);
  });
});

// ---------------------------------------------------------------------------------------------
// The bot
// ---------------------------------------------------------------------------------------------

describe('the bot: one message when a limit is run into, one when its time is up', () => {
  let town: Awaited<ReturnType<typeof loadTown>>;

  before(async () => {
    town = await loadTown();
  });

  const unwatched = { watched: false };
  const notifierOf = () => inWords(createNotifier({ ...town, minTurnMs: 30 * SEC }));
  /** Fact sheets as a relay has them: sent by a collector, and cleaned. */
  const arrived = (...facts: Sheet[]) => cleanFacts(wire(facts), 0)!;
  const running = (identity: Identity = AGENT) => sheetOf(WORKED, identity);
  const broken = (refusal: Entry = LIMIT_REFUSALS.hours(3000, seconds(RESET)), identity: Identity = AGENT) => sheetOf([...WORKED, refusal], identity);
  /** A notifier that has seen the session of these tests at work. */
  function watching(identity: Identity = AGENT) {
    const notifier = notifierOf();
    assert.deepEqual(notifier.review('u', arrived(running(identity)), NOON + 2500, unwatched), []);
    return notifier;
  }
  const REACHED = '⏳ shop: ход остановлен — исчерпан пятичасовой лимит\nСброс через 1 ч 59 мин.';
  /** The same news where another session of the project is in the town: the one it is about is told apart (relay/names.ts). */
  const REACHED_OF_TWO = REACHED.replace('shop:', 'shop · session-1:');
  const LIFTED = '🟢 Пятичасовой лимит сброшен: можно продолжать';

  test('the turn breaks off: what limit it is and when it will be lifted; at that moment, that it is', () => {
    const notifier = watching();
    assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 4000, unwatched), [REACHED]);
    assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 9000, unwatched), [], 'said once');
    assert.deepEqual(notifier.due(NOON + HOUR), []);
    assert.deepEqual(notifier.due(RESET - 1), []);
    assert.deepEqual(notifier.due(RESET), [['u', [LIFTED]]]);
    assert.deepEqual(notifier.due(RESET + 5000), [], 'said once');
    assert.deepEqual(notifier.review('u', arrived(broken()), RESET + 6000, unwatched), [], 'a limit that is lifted is not run into again');
    assert.deepEqual(notifier.due(RESET + DAY), []);
  });

  test('it is told whether or not the person is looking at the town, and whatever the computer does afterwards', () => {
    const notifier = watching();
    assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 4000, { watched: true }), [REACHED]);
    // the computer is switched off: no report ever comes again
    assert.deepEqual(notifier.due(RESET + 3000), [['u', [LIFTED]]]);
  });

  test('the time of day is told where the clock of the person\'s city is known, and the day when it is another', () => {
    const notifier = watching();
    const [message] = notifier.review('u', arrived(broken()), NOON + 4000, { watched: false, weather: CITY });
    assert.equal(message, '⏳ shop: ход остановлен — исчерпан пятичасовой лимит\nСброс в 17:00 (через 1 ч 59 мин).');

    const week = watching();
    const refusal = LIMIT_REFUSALS.week(3000, seconds(NOON + 2 * DAY + 2 * HOUR));
    const [later] = week.review('u', arrived(broken(refusal)), NOON + 4000, { watched: false, weather: CITY });
    assert.equal(later, '⏳ shop: ход остановлен — исчерпан недельный лимит\nСброс в чт 17:00 (через 2 дн 1 ч).');
    assert.deepEqual(week.due(NOON + 2 * DAY + 2 * HOUR), [['u', ['🟢 Недельный лимит сброшен: можно продолжать']]]);

    // a report that does not say how the clock of its place stands is as good as none for this
    const nowhere = watching();
    assert.deepEqual(nowhere.review('u', arrived(broken()), NOON + 4000, { watched: false, weather: { offsetMin: null } as Weather }), [REACHED]);
    // and a limit lifted within the minute has no time worth telling
    const soon = watching();
    const [any] = soon.review('u', arrived(broken(LIMIT_REFUSALS.hours(3000, seconds(NOON + 40 * SEC)))), NOON + 4000, { watched: false, weather: CITY });
    assert.equal(any, '⏳ shop: ход остановлен — исчерпан пятичасовой лимит\nСброс с минуты на минуту.');
  });

  test('a limit of one model: which model, that another still answers, and that it is back', () => {
    const notifier = watching();
    const refusal = LIMIT_REFUSALS.modelWithFallback(3000, seconds(NOON + 26 * HOUR));
    assert.deepEqual(notifier.review('u', arrived(broken(refusal)), NOON + 4000, unwatched), [
      '⏳ shop: ход остановлен — исчерпан лимит модели Fable 5.2\nНа другой модели работать можно.\nСброс через 1 дн 1 ч.',
    ]);
    // the person goes on in that session on another model: the limit of the first is lifted at its moment all the same
    const OPUS = 'claude-opus-5-5';
    const answer = says(120e3, 'm9', 'Готово.');
    const onOpus = sheetOf([...WORKED, refusal, prompt(60e3), request(61e3, OPUS), { ...answer, message: { ...answer.message, model: OPUS } }]);
    assert.deepEqual([onOpus.limit, onOpus.model, onOpus.ended], [null, OPUS, 'completed']);
    notifier.review('u', arrived(onOpus), NOON + 121e3, unwatched);
    assert.deepEqual(notifier.due(NOON + 26 * HOUR), [['u', ['🟢 Лимит модели Fable 5.2 сброшен: модель снова доступна']]]);
  });

  test('a limit that is over before its time is not said to be lifted hours later: the model answering again is the end of it', () => {
    // refused; then (the person has paid for more, or the limit was lifted) the same session is answered again
    const again = [...BROKEN, prompt(20 * MIN), request(20 * MIN + 100)];
    for (const [what, answered] of [
      ['its turn ran to its end', [...again, says(21 * MIN, 'm9', 'Готово.')]],
      ['it has called a tool', [...again, call(21 * MIN, 'm9', 't9', 'Read', {})]],
      ['a tool has answered it', [...again, call(21 * MIN, 'm9', 't9', 'Read', {}), result(21 * MIN + 500, 't9')]],
    ] as Array<[string, Entry[]]>) {
      const notifier = watching();
      assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 4000, unwatched), [REACHED]);
      notifier.review('u', arrived(sheetOf(again)), NOON + 20 * MIN + 500, unwatched);
      notifier.review('u', arrived(sheetOf(answered)), NOON + 21 * MIN + 1000, unwatched);
      assert.deepEqual(notifier.due(RESET + MIN), [], what);
    }
    // what is no answer of the model ends nothing: a turn that only runs, one the person stopped, one that broke off on something else
    const stopped = { type: 'user', timestamp: new Date(NOON + 21 * MIN).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } };
    for (const [what, unanswered] of [
      ['a request that runs', again],
      ['a turn that was stopped', [...again, stopped]],
      ['a turn that broke off on something else', [...again, OTHER_REFUSALS.connection(21 * MIN)]],
      ['a turn that ran into the limit again', [...again, LIMIT_REFUSALS.hours(21 * MIN, seconds(RESET))]],
    ] as Array<[string, Entry[]]>) {
      const notifier = watching();
      assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 4000, unwatched), [REACHED]);
      notifier.review('u', arrived(sheetOf(again)), NOON + 20 * MIN + 500, unwatched);
      notifier.review('u', arrived(sheetOf(unanswered)), NOON + 21 * MIN + 1000, unwatched);
      assert.deepEqual(notifier.due(RESET + MIN), [['u', [LIFTED]]], what);
    }
    // another session of the same account that is answered says nothing of this one's limit either
    // way; the one that ran into it does
    const notifier = watching();
    const other = { ...AGENT, id: 'session-2' };
    notifier.review('u', arrived(running(), running(other)), NOON + 2600, unwatched);
    assert.deepEqual(notifier.review('u', arrived(broken(), running(other)), NOON + 4000, unwatched), [REACHED_OF_TWO]);
    notifier.review('u', arrived(broken(), sheetOf([...WORKED, says(5000, 'm2', 'Готово.')], other)), NOON + 6000, unwatched);
    assert.deepEqual(notifier.due(RESET + MIN), [['u', [LIFTED]]]);
  });

  test('a session that goes on with another model is no longer held by the limit of the first: run into again, that is news', () => {
    const notifier = watching();
    const OPUS = 'claude-opus-5-5';
    const told = '⏳ shop: ход остановлен — исчерпан лимит модели Fable 5.2\nНа другой модели работать можно.';
    const untimed = [...WORKED, LIMIT_REFUSALS.modelUntimed(3000)];
    assert.deepEqual(notifier.review('u', arrived(sheetOf(untimed)), NOON + 4000, unwatched), [told]);
    const answer = says(120e3, 'm9', 'Готово.');
    const onOpus = [...untimed, prompt(60e3), request(61e3, OPUS), { ...answer, message: { ...answer.message, model: OPUS } }];
    notifier.review('u', arrived(sheetOf([...untimed, prompt(60e3), request(61e3, OPUS)])), NOON + 62e3, unwatched);
    notifier.review('u', arrived(sheetOf(onOpus)), NOON + 121e3, unwatched);
    // a week later, back on the first model, and refused again
    const back = [...onOpus, prompt(7 * DAY), request(7 * DAY + 100)];
    assert.deepEqual(notifier.review('u', arrived(sheetOf(back)), NOON + 7 * DAY + 500, unwatched), []);
    assert.deepEqual(notifier.review('u', arrived(sheetOf([...back, LIMIT_REFUSALS.modelUntimed(7 * DAY + 1000)])), NOON + 7 * DAY + 2000, unwatched), [told]);
  });

  test('a limit that names no moment is told when it is run into, and held for as long as a session is held by it', () => {
    const notifier = watching();
    const untimed = LIMIT_REFUSALS.modelUntimed(3000);
    const told = '⏳ shop: ход остановлен — исчерпан лимит модели Fable 5.2\nНа другой модели работать можно.';
    assert.deepEqual(notifier.review('u', arrived(broken(untimed)), NOON + 4000, unwatched), [told]);
    assert.deepEqual(notifier.due(NOON + 30 * DAY), [], 'nobody knows when it is lifted');
    // tried again, refused again: the same limit (while the request ran its sheet said nothing of it)
    const again = [...WORKED, untimed, prompt(60e3), request(61e3)];
    assert.equal(sheetOf(again).limit, null);
    assert.deepEqual(notifier.review('u', arrived(sheetOf(again)), NOON + 62e3, unwatched), []);
    assert.deepEqual(notifier.review('u', arrived(sheetOf([...again, LIMIT_REFUSALS.modelUntimed(63e3)])), NOON + 64e3, unwatched), [], 'said once');
    // the session goes on and ends a turn in another way: nothing holds it any more
    const went = [...again, LIMIT_REFUSALS.modelUntimed(63e3), prompt(120e3), request(121e3)];
    assert.deepEqual(notifier.review('u', arrived(sheetOf(went)), NOON + 122e3, unwatched), []);
    const [done] = notifier.review('u', arrived(sheetOf([...went, says(160e3, 'm9', 'Готово.')])), NOON + 161e3, unwatched);
    assert.match(done!, /^✅ shop: ход закончен/);
    // so when the limit is run into another day, that is news again
    const nextDay = [...went, says(160e3, 'm9', 'Готово.'), prompt(DAY), request(DAY + 100)];
    assert.deepEqual(notifier.review('u', arrived(sheetOf(nextDay)), NOON + DAY + 500, unwatched), []);
    assert.deepEqual(notifier.review('u', arrived(sheetOf([...nextDay, LIMIT_REFUSALS.modelUntimed(DAY + 1000)])), NOON + DAY + 2000, unwatched), [told]);
    // a session that is gone holds nothing either: another one that runs into the limit later is news
    assert.deepEqual(notifier.review('u', [], NOON + DAY + 3000, unwatched), []);
    const other = { ...AGENT, id: 'session-2' };
    const turn = [prompt(DAY + 3000), request(DAY + 3100)];
    assert.deepEqual(notifier.review('u', arrived(sheetOf(turn, other)), NOON + DAY + 3500, unwatched), []);
    assert.deepEqual(notifier.review('u', arrived(sheetOf([...turn, LIMIT_REFUSALS.modelUntimed(DAY + 4000)], other)), NOON + DAY + 5000, unwatched), [told]);
  });

  test('one limit is one piece of news, however many sessions run into it; their helpers run into it first', () => {
    const notifier = notifierOf();
    const other = { ...AGENT, id: 'session-2' };
    const helper = { ...HELPER, finished: false };
    const all = (...facts: Sheet[]) => arrived(...facts);
    assert.deepEqual(notifier.review('u', all(running(), running(helper), running(other)), NOON + 2500, unwatched), []);
    // the helper is refused first: nothing is said of a helper, and its agent is still waiting for it
    assert.deepEqual(notifier.review('u', all(running(), broken(undefined, helper), running(other)), NOON + 4000, unwatched), []);
    // then the agent itself, a moment later
    const [message, ...rest] = notifier.review('u', all(broken(LIMIT_REFUSALS.hours(5000, seconds(RESET))), broken(undefined, { ...helper, finished: true }), running(other)), NOON + 6000, unwatched);
    assert.equal(message, REACHED_OF_TWO);
    assert.deepEqual(rest, []);
    // and the other session, in the same window: no second message
    assert.deepEqual(notifier.review('u', all(broken(LIMIT_REFUSALS.hours(5000, seconds(RESET))), broken(LIMIT_REFUSALS.hours(8000, seconds(RESET)), other)), NOON + 9000, unwatched), []);
    assert.deepEqual(notifier.due(RESET), [['u', [LIFTED]]], 'and it is lifted once');
  });

  test('a limit nobody was told of (only helpers ran into it, or the relay began anew) is still said to be lifted', () => {
    const notifier = notifierOf();
    // a relay that has just started sees a session whose turn broke off before: that is not news to tell now
    assert.deepEqual(notifier.review('u', arrived(broken()), NOON + 10 * MIN, unwatched), []);
    assert.deepEqual(notifier.due(RESET), [['u', [LIFTED]]]);

    // the person tries again after such a start and is refused again: now they are told
    const restarted = notifierOf();
    const retried = [...BROKEN, prompt(20 * MIN), request(20 * MIN + 100)];
    assert.deepEqual(restarted.review('u', arrived(broken()), NOON + 10 * MIN, unwatched), []);
    assert.deepEqual(restarted.review('u', arrived(sheetOf(retried)), NOON + 20 * MIN + 500, unwatched), []);
    const [message] = restarted.review('u', arrived(sheetOf([...retried, LIMIT_REFUSALS.hours(20 * MIN + 1000, seconds(RESET))])), NOON + 20 * MIN + 2000, unwatched);
    assert.equal(message, '⏳ shop: ход остановлен — исчерпан пятичасовой лимит\nСброс через 1 ч 39 мин.');
    assert.deepEqual(restarted.due(RESET), [['u', [LIFTED]]]);
  });

  test('a turn whose limit is lifted by the time it is seen broke off, and that is all there is to tell', () => {
    const notifier = watching();
    assert.deepEqual(notifier.review('u', arrived(broken()), RESET + MIN, unwatched), ['⚠️ shop: ход прерван ошибкой API\nЛимит запросов']);
    assert.deepEqual(notifier.due(RESET + 2 * MIN), []);
  });

  test('failures of another sort are told as before', () => {
    const notifier = watching();
    assert.deepEqual(notifier.review('u', arrived(sheetOf([...WORKED, OTHER_REFUSALS.connection(3000)])), NOON + 4000, unwatched), ['⚠️ shop: ход прерван ошибкой API\nСбой сервера']);
    const fast = watching();
    assert.deepEqual(fast.review('u', arrived(sheetOf([...WORKED, OTHER_REFUSALS.tooFast(3000)])), NOON + 4000, unwatched), ['⚠️ shop: ход прерван ошибкой API\nЛимит запросов']);
    assert.deepEqual(fast.due(NOON + 30 * DAY), []);
  });

  test('everybody has their own limits; a person who leaves takes theirs along', () => {
    const notifier = notifierOf();
    for (const user of ['anna', 'boris']) notifier.review(user, arrived(running()), NOON + 2500, unwatched);
    assert.deepEqual(notifier.review('anna', arrived(broken()), NOON + 4000, unwatched), [REACHED]);
    assert.deepEqual(notifier.review('boris', arrived(broken(LIMIT_REFUSALS.week(3000, seconds(NOON + 3 * DAY)))), NOON + 4000, unwatched).length, 1);
    assert.deepEqual(notifier.due(RESET), [['anna', [LIFTED]]]);
    notifier.forget('boris');
    assert.deepEqual(notifier.due(NOON + 30 * DAY), []);
  });

  test('what is remembered has a measure: a few limits a person, and none that is lifted beyond any allowance', () => {
    const notifier = notifierOf();
    // a collector that makes limits up: a new one in every report
    for (let i = 0; i < 40; i++) {
      const fact: Sheet = { ...broken(), limit: { kind: 'hours', resetsAt: RESET + i * MIN } };
      notifier.review('u', arrived(fact), NOON + 4000 + i, unwatched);
    }
    const lifted = notifier.due(RESET + DAY);
    assert.deepEqual(lifted.map(([user]) => user), ['u']);
    assert.equal(lifted[0][1].length, 8);

    const far = notifierOf();
    far.review('u', arrived({ ...broken(), limit: { kind: 'week', resetsAt: NOON + 33 * DAY } }), NOON + 4000, unwatched);
    far.review('u', arrived({ ...broken(), limit: { kind: 'week', resetsAt: 8.64e15 } }), NOON + 5000, unwatched);
    assert.deepEqual(far.due(8.64e15), []);
    const near = notifierOf();
    near.review('u', arrived({ ...broken(), limit: { kind: 'week', resetsAt: NOON + 31 * DAY } }), NOON + 4000, unwatched);
    assert.equal(near.due(NOON + 31 * DAY).length, 1);
    // (a turn seen to break off on such a limit is told of, and nothing is kept)
    const seen = watching();
    const [message] = seen.review('u', arrived({ ...broken(), limit: { kind: 'week', resetsAt: NOON + 40 * DAY } }), NOON + 4000, unwatched);
    assert.equal(message, '⏳ shop: ход остановлен — исчерпан недельный лимит\nСброс через 39 дн 23 ч.');
    assert.deepEqual(seen.due(NOON + 41 * DAY), []);
  });

  test('a sheet of a collector that tells of no limits is read as before', () => {
    const notifier = watching();
    const { limit: _limit, ...older } = broken();
    assert.deepEqual(notifier.review('u', arrived(older as Sheet), NOON + 4000, unwatched), ['⚠️ shop: ход прерван ошибкой API\nЛимит запросов']);
    assert.deepEqual(notifier.due(RESET), []);
  });
});

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------

describe('the page: a limit that holds the town up is told at the top of the screen', () => {
  const { open, read, clock, AHEAD, agent, overcast } = standInPage();

  const TOP = 5;
  const ROW = 12;
  /** The colour the page writes of a limit in (c3('752')). */
  const AMBER = '#ffb649';
  const limited = (id: string, limit: Limit): Sheet => ({ ...agent(id), ended: 'error', error: 'rate_limit', limit });
  /** A moment as a clock `offsetMin` ahead of UTC shows it, told the way the town tells a moment to come. */
  function untilThere(moment: number, offsetMin: number) {
    const at = (ms: number) => new Date(ms + offsetMin * 60e3);
    const [then, today] = [at(moment), at(clock.now)];
    const time = `${two(then.getUTCHours())}:${two(then.getUTCMinutes())}`;
    return then.getUTCDay() === today.getUTCDay() ? time : `${WEEKDAYS[then.getUTCDay()]} ${time}`;
  }
  /** Every text of the limit's colour that was on the screen at some moment of the next `seconds`. */
  function amberOver(page: Awaited<ReturnType<typeof open>>, seconds: number) {
    const seen = new Set();
    for (let i = 0; i < seconds * 2; i++) {
      page.run(0.5);
      for (const entry of page.texts()) if (entry.color === AMBER) seen.add(entry.text);
    }
    return seen;
  }

  test('under the clock: which limit, until when by the clock of the town, how long still; and on the roof sign in turn', async () => {
    // (a window wide enough for the clock, the city and the degrees to stand beside the buttons: the line is in the row under them)
    const page = await open({ window: [900, 564, 1] });
    const resetsAt = START + 2 * HOUR + 15 * MIN + 30 * SEC;
    await page.tell({ agents: [limited('s1', { kind: 'hours', resetsAt })], day: null, weather: overcast(AHEAD), place: 'Томск' });
    const until = untilThere(resetsAt, AHEAD);
    assert.notEqual(until, untilThere(resetsAt, -new Date(START).getTimezoneOffset()), 'the test would prove nothing if the two clocks agreed');

    assert.deepEqual(page.row(TOP + ROW), [read(`5-ЧАСОВОЙ ЛИМИТ ДО ${until} · ЕЩЁ 2 Ч 15 МИН`)]);
    assert.ok(page.lines().includes(`5-часовой лимит до ${until.toLowerCase()}`), page.lines().join(' | '));
    assert.ok(page.lines().some(line => line.includes('(shop): 5-часовой лимит: ещё 2 ч 15 мин')), page.lines().join(' | '));
    page.run(2);
    assert.ok(page.has('5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 2 Ч 15 МИН'), 'the panel says it of the agent it shows');

    const amber = amberOver(page, 20);
    assert.ok(amber.has(read('ЛИМИТ')) && amber.has(read(`ДО ${until}`)), `the roof sign showed: ${[...amber].join(' | ')}`);

    // nothing of it without a limit
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place: 'Томск' });
    assert.deepEqual(page.row(TOP + ROW), []);
    assert.deepEqual([...amberOver(page, 20)], []);
    assert.deepEqual(page.lines().filter(line => line.includes('лимит')), []);
  });

  test('when its time is up the line goes, the roof sign says so, and the agent is free to go on', async () => {
    const page = await open();
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD) });
    // (the turn is seen to break off: the page has seen it idle, now sees it run — the agent has the
    // time to get to its desk — and then refused)
    await page.tell({ agents: [{ ...agent('s1'), phase: 'thinking', ended: null, endId: null, lastEventAt: clock.now }], day: null, weather: overcast(AHEAD) });
    page.run(30);
    const resetsAt = clock.now + 8 * SEC;
    await page.tell({ agents: [{ ...limited('s1', { kind: 'hours', resetsAt }), endId: 'end-2', lastEventAt: clock.now }], day: null, weather: overcast(AHEAD) });
    assert.deepEqual(page.row(TOP + ROW), [read(`5-ЧАСОВОЙ ЛИМИТ ДО ${untilThere(resetsAt, AHEAD)}`)]);
    assert.ok(page.has('ЛИМИТ ВЫШЕЛ'), 'the news is on the roof sign');
    assert.ok(page.has('ЛИМИТ'), 'and the word over the head of the agent');

    page.run(9);
    assert.deepEqual(page.row(TOP + ROW), []);
    assert.ok(page.has('ЛИМИТ СНЯТ'));
    page.run(1);
    assert.ok(page.has('5-ЧАСОВОЙ ЛИМИТ СНЯТ: МОЖНО ПРОДОЛЖАТЬ'));
    assert.deepEqual(page.lines().filter(line => line.startsWith('5-часовой лимит до')), []);
  });

  test('on a phone the line stands under the clock of the town, in the wording that fits', async () => {
    const page = await open({ telegram: true, touch: true, window: [375, 812, 2] });
    const resetsAt = START + 2 * DAY + 30 * SEC;
    const also = { collector: { online: true, seenAt: START }, settings: { notify: false, botCanWrite: false } };
    await page.tell({ agents: [limited('s1', { kind: 'model', resetsAt })], day: null, weather: overcast(AHEAD), place: 'Томск', ...also });
    assert.ok(page.width < 200, `the view is ${page.width} game pixels wide`);
    const until = untilThere(resetsAt, AHEAD);
    assert.match(until, /^[А-Я]{2} \d\d:\d\d$/, 'two days ahead: the day is told with the time');
    assert.deepEqual(page.row(TOP + 2 * ROW), [read(`ЛИМИТ FABLE 5.2 ДО ${until}`)]);
    for (const entry of page.texts().filter(text => text.y === TOP + 2 * ROW)) assert.ok(entry.right < page.width, `${entry.text} runs off the screen`);
    // the help names the hourglass, whole
    page.press('KeyH');
    assert.ok(page.has('ЖДЁТ ЛИМИТ'));
  });

  test('a limit that names no moment is "used up"; without any weather the moment is told by the clock of the device', async () => {
    const page = await open();
    await page.tell({ agents: [limited('s1', { kind: 'model', resetsAt: null })], day: null, weather: null });
    assert.deepEqual(page.row(TOP + ROW), [read('ЛИМИТ FABLE 5.2 ИСЧЕРПАН')]);
    const amber = amberOver(page, 16);
    assert.ok(amber.has(read('ЛИМИТ')) && amber.has(read('ИСЧЕРПАН')), [...amber].join(' | '));

    const resetsAt = clock.now + 3 * HOUR + 30 * SEC;
    await page.tell({ agents: [limited('s1', { kind: 'week', resetsAt })], day: null, weather: null });
    const here = untilThere(resetsAt, -new Date(resetsAt).getTimezoneOffset());
    assert.deepEqual(page.row(TOP + ROW), [read(`НЕДЕЛЬНЫЙ ЛИМИТ ДО ${here} · ЕЩЁ 3 Ч`)]);
  });
});

// ---------------------------------------------------------------------------------------------
// Through a real relay
// ---------------------------------------------------------------------------------------------

describe('a relay passes a limit on to the page of its owner alone', () => {
  let sandbox: string;
  let relay: Awaited<ReturnType<typeof devRelay>>;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-limit-'));
    relay = await devRelay(sandbox);
  });

  after(async () => {
    await relay.end();
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('as the collector read it; the moment it is lifted at is not moved onto the relay\'s clock, the rest is', async () => {
    const { anna, boris } = relay;
    const now = Date.now();
    const resetsAt = Math.round(now / 1000) * 1000 + 2 * HOUR;
    const fact: Sheet = { ...sheetOf(BROKEN), lastEventAt: now - 5000, turnStartedAt: now - 60e3, limit: { kind: 'hours', resetsAt } };
    // a collector whose clock is an hour behind
    await relay.push(anna, { agents: redactFacts([fact], 'names') as Fact[], sentAt: now - HOUR });
    const shown = (await relay.view(anna)).agents;
    assert.equal(shown.length, 1);
    assert.deepEqual(shown[0].limit, { kind: 'hours', resetsAt });
    assert.ok(Math.abs(shown[0].lastEventAt - (now + HOUR - 5000)) < 10 * SEC, 'the moments of the collector are moved onto the clock of the relay');
    assert.deepEqual((await relay.view(boris)).agents, [], 'nobody else is told');

    // what a collector makes up is not passed on
    for (const junk of ['hours', { kind: 'session', resetsAt }, { kind: 'hours', resetsAt: 'tomorrow' }, 5, []]) {
      await relay.push(anna, { agents: [{ ...fact, limit: junk }] as never, sentAt: Date.now() });
      const [told] = (await relay.view(anna)).agents;
      const expected = junk && (junk as { kind?: unknown }).kind === 'hours' ? { kind: 'hours', resetsAt: null } : null;
      assert.deepEqual(told.limit, expected, JSON.stringify(junk));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Through a real relay with its bot
// ---------------------------------------------------------------------------------------------

describe('a relay with its bot tells the person of a limit, and of its end by the clock', () => {
  let sandbox: string;
  let relay: Awaited<ReturnType<typeof botRelay>>;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-limit-bot-'));
    relay = await botRelay(sandbox);
  });

  after(async () => {
    await relay.end();
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('two sessions run into two limits: a message for each, with the time of the person\'s city; one is lifted while nothing reports', async () => {
    const start = Date.now();
    const soon = Math.round(start / 1000) * 1000 + 8 * SEC;
    // (half an hour off a whole hour: the message counts whole hours, and a moment told exactly so many of
    // them ahead is read as an hour less or not by the fraction of a second the rounding above adds or the
    // way to the relay takes)
    const far = Math.round(start / 1000) * 1000 + 2 * DAY + HOUR + 30 * MIN;
    // (sheets as a collector sends them at the usual level of detail, their moments at the present)
    const now = () => Date.now();
    const sheet = (entries: Entry[], id: string, more: Partial<Sheet> = {}) => redactFacts([{ ...sheetOf(entries, { ...AGENT, id }), lastEventAt: now() - 500, turnStartedAt: start - 60e3, ...more }], 'names')[0] as Fact;
    const weather: Weather = { sky: 'overcast', force: 0, tempC: 3, windKmh: 4, windFrom: 90, cloud: 100, snowCm: 0, south: false, sun: null, offsetMin: 420, at: start - MIN };

    await relay.push({ agents: [sheet(WORKED, 'session-1'), sheet(WORKED, 'session-2')], weather });
    assert.deepEqual(relay.messages(), [], 'turns that run are no news');
    await relay.push({
      agents: [sheet(BROKEN, 'session-1', { limit: { kind: 'hours', resetsAt: soon } }), sheet(BROKEN, 'session-2', { limit: { kind: 'week', resetsAt: far } })],
      weather,
    });

    const hours = await relay.told(/пятичасовой лимит/);
    // (two sessions of one project, with neither a title nor a branch: the bot tells them apart by their ids)
    assert.equal(hours, '⏳ shop · session-1: ход остановлен — исчерпан пятичасовой лимит\nСброс с минуты на минуту.', relay.printed());
    const week = await relay.told(/недельный лимит/);
    const there = new Date(far + 420 * MIN);
    const at = `${WEEKDAYS[there.getUTCDay()].toLowerCase()} ${two(there.getUTCHours())}:${two(there.getUTCMinutes())}`;
    assert.equal(week, `⏳ shop · session-2: ход остановлен — исчерпан недельный лимит\nСброс в ${at} (через 2 дн 1 ч).`, 'the time is told by the clock of the city the collector reports the weather of');

    // nothing reports any more; the first limit is lifted by the clock of the relay
    const lifted = await relay.told(/сброшен/, 20000);
    assert.equal(lifted, '🟢 Пятичасовой лимит сброшен: можно продолжать', relay.printed());
    assert.ok(Date.now() >= soon, 'not before its time');
    await new Promise(resolve => setTimeout(resolve, 6000));
    assert.deepEqual(relay.messages().filter(text => /сброшен/.test(text)), [lifted], 'said once, and the limit of the week is not lifted yet');
    assert.equal(relay.messages().length, 3, relay.messages().join('\n---\n'));
  });
});
