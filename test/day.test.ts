// The score of a turn and the totals of a day: counted from the transcript (server/sessionState.ts),
// read from where the day begins (server/jsonl.ts, server/watcher.ts), checked on arrival
// (relay/sanitize.ts, relay/hub.ts) and summed up for showing (public/js/sim/daybook.ts).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createState, applyEntry, toFact, toDayFact } from '../server/sessionState.ts';
import { readForward, offsetAtTime } from '../server/jsonl.ts';
import { SessionWatcher } from '../server/watcher.ts';
import serverConfig from '../server/config.ts';
import { localDate, startOfDay, noWork, addWork } from '../server/day.ts';
import { redactDay } from '../server/redact.ts';
import { cleanFacts, cleanDay } from '../relay/sanitize.ts';
import { Hub } from '../relay/hub.ts';
import { createNotifier } from '../relay/notifier.ts';
import { createDayLines } from '../relay/status.ts';
import { loadTown } from '../relay/town.ts';
import { wire } from '../testkit/wire.ts';
import type { Activity, DayReport, Fact, Identity, Sheet } from '../types/facts.ts';
import type { Entry } from '../server/jsonl.ts';

/** The town's reading and wording, as the relay loads them. */
let town: Awaited<ReturnType<typeof loadTown>>;
let daybook: typeof import('../public/js/sim/daybook.ts');
let text: typeof import('../public/js/ui/text.ts');
let presence: typeof import('../public/js/sim/presence.ts');
let tiers: Awaited<ReturnType<typeof loadTown>>['tiers'];

before(async () => {
  town = await loadTown();
  ({ daybook, text, presence, tiers } = town);
});

/** Noon of a fixed day on this computer's clock, whatever its time zone is. */
const NOON = new Date(2026, 10, 22, 12, 0, 0).getTime();
const SEC = 1000;
const MIN = 60e3;
const at = (ms: number) => new Date(ms).toISOString();
const IDENTITY: Identity = { id: 's1', role: 'main', parentId: null, title: null, agentType: null, finished: false };
const NO_REST = { sessions: 0, ...noWork() };

// ---- transcript entries --------------------------------------------------------------------------

let serial = 0;
const prompt = (time: number, kind = 'human') => ({ type: 'user', uuid: `u${++serial}`, origin: { kind }, message: { content: 'go' }, timestamp: at(time), cwd: 'C:/work/shop' });
/** A user entry that is no prompt and no result: what the harness itself feeds back to the model. */
const fedBack = (time: number) => ({ type: 'user', uuid: `u${++serial}`, message: { content: 'Stop hook feedback' }, timestamp: at(time) });
const interrupt = (time: number) => ({ type: 'user', uuid: `u${++serial}`, message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] }, timestamp: at(time) });
const request = (time: number) => ({ type: 'api-request', timestamp: at(time) });
const call = (time: number, name: string, input: { file_path: string; } | { command: string; }, id = `toolu_${++serial}`) => ({
  type: 'assistant', uuid: `a${++serial}`, timestamp: at(time), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] },
});
const result = (time: number, id: string, failed = false) => ({
  type: 'user', uuid: `r${++serial}`, timestamp: at(time), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] },
});
const lastWords = (time: number, stop = 'end_turn') => ({ type: 'assistant', uuid: `a${++serial}`, timestamp: at(time), message: { stop_reason: stop, content: [{ type: 'text', text: 'done' }] } });
const apiError = (time: number) => ({ type: 'assistant', uuid: `a${++serial}`, timestamp: at(time), isApiErrorMessage: true, error: 'server_error', message: { content: [{ type: 'text', text: 'API Error' }] } });
const retry = (time: number) => ({ type: 'system', subtype: 'api_error', retryAttempt: 1, maxRetries: 10, timestamp: at(time) });
const boundary = (time: number) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at(time) });
/** The boundary as 2.1.3xx writes it: with who asked for the compaction, the harness itself ('auto') or the person ('manual'). */
const boundaryOf = (time: number, trigger: string) => ({ ...boundary(time), compactMetadata: { trigger, preTokens: 900000 } });
/** What follows a boundary: the summary the context was compacted to, with no word of where it came from, stamped with the moment it was made. */
const summary = (time: number) => ({ type: 'user', uuid: `u${++serial}`, isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation.' }, timestamp: at(time) });
/** One call that goes through: an edit of `file`, its result half a second later. */
const edit = (time: number, file = 'app.js') => {
  const id = `toolu_${++serial}`;
  return [call(time, 'Edit', { file_path: `C:/work/shop/${file}` }, id), result(time + 500, id)];
};

/** A turn from `start`: `calls` edits of files a0.js, a1.js, a0.js, … a minute apart, then the end. */
function turn(start: number, calls: number, { failEvery = 0 } = {}) {
  const entries = [prompt(start), request(start + SEC)];
  for (let i = 0; i < calls; i++) {
    const id = `toolu_${++serial}`;
    entries.push(call(start + (i + 1) * MIN, 'Edit', { file_path: `C:/work/shop/a${i % 2}.js` }, id));
    entries.push(result(start + (i + 1) * MIN + 500, id, failEvery > 0 && (i + 1) % failEvery === 0));
  }
  entries.push(lastWords(start + (calls + 1) * MIN));
  return entries;
}

const feed = (entries: Entry[], state = createState()) => {
  for (const entry of entries) applyEntry(state, entry);
  return state;
};
/** The numbers of the day a state has counted. */
const dayOf = (state: ReturnType<typeof createState>) => {
  const { turns, workMs, calls, failed, files } = toDayFact(state)!;
  return { turns, workMs, calls, failed, files };
};

// ---------------------------------------------------------------------------------------------
// Counting: the reducer
// ---------------------------------------------------------------------------------------------

test('the score of a turn: calls, calls that failed, and the files changed by calls that went through', () => {
  const state = feed([
    prompt(NOON),
    request(NOON + 1000),
    call(NOON + 2000, 'Edit', { file_path: 'C:/work/shop/app.js' }, 't1'),
    result(NOON + 3000, 't1'),
    call(NOON + 4000, 'Edit', { file_path: 'C:/work/shop/app.js' }, 't2'),
    result(NOON + 5000, 't2', true),
    call(NOON + 6000, 'Write', { file_path: 'C:/work/shop/lib/app.js' }, 't3'),
    result(NOON + 6500, 't3'),
    call(NOON + 7000, 'Edit', { file_path: 'C:/work/shop/broken.js' }, 't4'),
    result(NOON + 7500, 't4', true),
    call(NOON + 8000, 'Write', { file_path: 'C:/work/shop/pending.js' }, 't5'),
    call(NOON + 9000, 'Bash', { command: 'npm test' }, 't6'),
  ]);
  // two files of one name in different folders are two files; an edit that failed and a write
  // that has no result yet have changed nothing
  assert.deepEqual(toFact(state, IDENTITY).turn, { calls: 6, failed: 2, files: 2 });
  assert.deepEqual(dayOf(state), { turns: 0, workMs: 9000, calls: 6, failed: 2, files: 2 });
  assert.deepEqual(toFact(state, IDENTITY).pending.map(pending => pending.tool), ['Write', 'Bash'], 'what is on the sheet is the call, as before');
  assert.deepEqual(Object.keys(toFact(state, IDENTITY).pending[0]).sort(), ['at', 'detail', 'detailType', 'failed', 'id', 'kind', 'tool']);
});

test('a new prompt starts the score afresh; the day keeps counting', () => {
  const state = feed([...turn(NOON, 3, { failEvery: 3 }), ...turn(NOON + 10 * MIN, 1)]);
  assert.deepEqual(toFact(state, IDENTITY).turn, { calls: 1, failed: 0, files: 1 });
  assert.equal(toFact(state, IDENTITY).turnStartedAt, NOON + 10 * MIN);
  const day = toDayFact(state)!;
  assert.deepEqual({ ...day, kinds: undefined }, { date: localDate(NOON), project: 'shop', turns: 2, workMs: 6 * MIN, calls: 4, failed: 1, files: 2, kinds: undefined });
  assert.deepEqual(day.kinds, { code: 4 });
});

test('the time of a turn is the day\'s as the turn goes on: up to its latest entry, not only once it is over', () => {
  const state = feed([prompt(NOON), request(NOON + SEC), ...edit(NOON + 3 * MIN), ...edit(NOON + 7 * MIN)]);
  assert.deepEqual(dayOf(state), { turns: 0, workMs: 7 * MIN + 500, calls: 2, failed: 0, files: 1 });
  feed([lastWords(NOON + 9 * MIN)], state);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 9 * MIN, calls: 2, failed: 0, files: 1 });
});

test('a last message written as several lines ends the turn once', () => {
  const state = feed([prompt(NOON), request(NOON + 1000), lastWords(NOON + 2 * MIN), lastWords(NOON + 2 * MIN), lastWords(NOON + 2 * MIN)]);
  assert.equal(toDayFact(state)!.turns, 1);
  assert.equal(toDayFact(state)!.workMs, 2 * MIN);
});

test('a turn that goes on after its end without a new prompt is the same turn: counted once, and only the time it worked', () => {
  // the harness feeds something back and the model answers
  const answered = feed([...turn(NOON, 2), fedBack(NOON + 5 * MIN), request(NOON + 5 * MIN), lastWords(NOON + 8 * MIN)]);
  assert.deepEqual(dayOf(answered), { turns: 1, workMs: 3 * MIN + 3 * MIN, calls: 2, failed: 0, files: 2 });
  assert.equal(toFact(answered, IDENTITY).turnStartedAt, NOON);

  // the answer was cut at the limit of tokens and went on
  const cut = feed([prompt(NOON), request(NOON + SEC), ...edit(NOON + MIN), lastWords(NOON + 20 * MIN, 'max_tokens'), request(NOON + 20 * MIN + SEC), ...edit(NOON + 25 * MIN), lastWords(NOON + 30 * MIN)]);
  assert.deepEqual(dayOf(cut), { turns: 1, workMs: 30 * MIN - SEC, calls: 2, failed: 0, files: 1 });

  // hours later a request that the service refuses: nothing was worked in between
  const refused = feed([...turn(NOON, 2), request(NOON + 190 * MIN), apiError(NOON + 190 * MIN + 5 * SEC)]);
  assert.deepEqual(dayOf(refused), { turns: 1, workMs: 3 * MIN + 5 * SEC, calls: 2, failed: 0, files: 2 });
  assert.deepEqual([toFact(refused, IDENTITY).phase, toFact(refused, IDENTITY).ended], ['done', 'error']);
});

test('a compaction is no turn and its time is nobody\'s work, however it is logged', () => {
  const later = NOON + 190 * MIN;
  const logged: Array<[string, Entry[]]> = [
    ['a request and the boundary', [request(later), boundary(later + MIN)]],
    ['a request that is retried', [request(later), retry(later + 10 * SEC), request(later + 20 * SEC), boundary(later + MIN)]],
    ['a command of the person, then the boundary', [prompt(later), boundary(later + MIN)]],
    ['a command of the person, a request, then the boundary', [prompt(later), request(later + SEC), retry(later + 10 * SEC), boundary(later + MIN)]],
    // (as 2.1.3xx writes a boundary: it says who asked for the compaction)
    ['a command of the person, then a boundary that says the person asked', [prompt(later), boundaryOf(later + MIN, 'manual')]],
    ['a command of the person, a request, then a boundary that says the person asked', [prompt(later), request(later + SEC), boundaryOf(later + MIN, 'manual')]],
  ];
  for (const [how, entries] of logged) {
    const state = feed(turn(NOON, 3));
    const before = toFact(state, IDENTITY);
    feed(entries, state);
    const sheet = toFact(state, IDENTITY);
    assert.deepEqual(dayOf(state), { turns: 1, workMs: 4 * MIN, calls: 3, failed: 0, files: 2 }, how);
    assert.deepEqual([sheet.phase, sheet.ended, sheet.endId, sheet.turnStartedAt, sheet.turn], [before.phase, before.ended, before.endId, before.turnStartedAt, before.turn], how);
    // and the session goes on as if nothing had been: the next prompt begins the next turn
    feed([prompt(later + 10 * MIN), request(later + 10 * MIN + SEC), lastWords(later + 12 * MIN)], state);
    assert.deepEqual(dayOf(state), { turns: 2, workMs: 6 * MIN, calls: 3, failed: 0, files: 2 }, how);
    assert.equal(toFact(state, IDENTITY).turnStartedAt, later + 10 * MIN, how);
  }
});

test('a prompt that finds the context full begins a turn of its own: the compaction the harness makes first is not that turn, and takes nothing from it', () => {
  const later = NOON + 190 * MIN;
  const logged: Array<[string, Entry[]]> = [
    // as 2.1.326–2.1.332 write it: the summary was made beforehand, and the boundary comes at once
    ['the boundary at once, then the summary made beforehand', [prompt(later), boundaryOf(later + SEC, 'auto'), summary(later - 60 * MIN)]],
    ['a request that compacts, then the boundary', [prompt(later), request(later + SEC), boundaryOf(later + MIN, 'auto'), summary(later + MIN)]],
    ['a request that compacts and is retried', [prompt(later), request(later + SEC), retry(later + 10 * SEC), request(later + 20 * SEC), boundaryOf(later + MIN, 'auto')]],
  ];
  for (const [how, entries] of logged) {
    const state = feed(turn(NOON, 3));
    feed(entries, state);
    // the turn before is where it was, and the prompt waits for the model
    const waiting = toFact(state, IDENTITY);
    assert.deepEqual([waiting.phase, waiting.turnStartedAt, waiting.turn], ['done', NOON, { calls: 3, failed: 0, files: 2 }], how);
    assert.deepEqual(dayOf(state), { turns: 1, workMs: 4 * MIN, calls: 3, failed: 0, files: 2 }, how);

    feed([request(later + 2 * MIN), ...edit(later + 3 * MIN, 'new.js')], state);
    const running = toFact(state, IDENTITY);
    assert.deepEqual([running.phase, running.turnStartedAt, running.turn], ['thinking', later, { calls: 1, failed: 0, files: 1 }], `${how}: the turn began where its prompt was given, and counts its own work`);
    feed([lastWords(later + 5 * MIN)], state);
    assert.deepEqual(dayOf(state), { turns: 2, workMs: 9 * MIN, calls: 4, failed: 0, files: 3 }, `${how}: from the prompt to the last words, the wait for the compaction with it`);
  }
});

test('a compaction in the middle of a turn belongs to the turn', () => {
  const state = feed([prompt(NOON), request(NOON + SEC), ...edit(NOON + MIN), request(NOON + 2 * MIN), boundary(NOON + 3 * MIN), request(NOON + 3 * MIN), ...edit(NOON + 4 * MIN), lastWords(NOON + 5 * MIN)]);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 5 * MIN, calls: 2, failed: 0, files: 1 });
  assert.equal(toFact(state, IDENTITY).turn.calls, 2);
});

test('a prompt that nothing follows begins nothing', () => {
  // a notification recorded while the session stays idle
  const state = feed([...turn(NOON, 3), prompt(NOON + 120 * MIN, 'task-notification')]);
  const sheet = toFact(state, IDENTITY);
  assert.deepEqual([sheet.phase, sheet.turnStartedAt, sheet.turn], ['done', NOON, { calls: 3, failed: 0, files: 2 }]);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 4 * MIN, calls: 3, failed: 0, files: 2 });
  // the next prompt is the one the model takes up
  feed([prompt(NOON + 130 * MIN), request(NOON + 130 * MIN + SEC), ...edit(NOON + 131 * MIN), lastWords(NOON + 132 * MIN)], state);
  assert.equal(toFact(state, IDENTITY).turnStartedAt, NOON + 130 * MIN);
  assert.deepEqual(dayOf(state), { turns: 2, workMs: 6 * MIN, calls: 4, failed: 0, files: 3 });
});

test('a prompt in the middle of a turn ends that turn and begins another: nothing is counted twice, nothing is lost', () => {
  const state = feed([
    prompt(NOON), request(NOON + SEC), ...edit(NOON + MIN, 'one.js'), ...edit(NOON + 2 * MIN, 'two.js'),
    prompt(NOON + 3 * MIN), request(NOON + 3 * MIN + SEC), ...edit(NOON + 5 * MIN, 'three.js'), lastWords(NOON + 8 * MIN),
  ]);
  assert.deepEqual(toFact(state, IDENTITY).turn, { calls: 1, failed: 0, files: 1 });
  assert.equal(toFact(state, IDENTITY).turnStartedAt, NOON + 3 * MIN);
  // the first turn worked up to the prompt that cut it short, the second from that prompt to its end
  assert.deepEqual(dayOf(state), { turns: 2, workMs: 8 * MIN, calls: 3, failed: 0, files: 3 });
});

test('a session killed in the middle of a turn and taken up hours later has not worked in between', () => {
  const state = feed([
    prompt(NOON), request(NOON + SEC), call(NOON + MIN, 'Bash', { command: 'npm test' }, 'k1'),
    prompt(NOON + 300 * MIN), request(NOON + 300 * MIN + SEC), lastWords(NOON + 305 * MIN),
  ]);
  assert.deepEqual(dayOf(state), { turns: 2, workMs: MIN + 5 * MIN, calls: 1, failed: 0, files: 0 });
});

test('a silence longer than a running turn can have is not time worked', () => {
  // the lid was closed while a command ran; its result came an hour later
  const state = feed([prompt(NOON), request(NOON + SEC), call(NOON + MIN, 'Bash', { command: 'npm test' }, 's1'), result(NOON + 61 * MIN, 's1'), lastWords(NOON + 62 * MIN)]);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 2 * MIN, calls: 1, failed: 0, files: 0 });
  // a long command that is within what the town still takes for running is work
  const long = feed([prompt(NOON), request(NOON + SEC), call(NOON + MIN, 'Bash', { command: 'npm run build' }, 's2'), result(NOON + 20 * MIN, 's2'), lastWords(NOON + 21 * MIN)]);
  assert.equal(dayOf(long).workMs, 21 * MIN);
  assert.equal(serverConfig.staleTurnMs, tiers.staleTurnMs, 'the server and the town agree on how long a silent turn is a running one');
});

test('a turn the reading began inside is counted from the first entry that shows it running', () => {
  const state = feed([...edit(NOON + 5 * MIN), ...edit(NOON + 6 * MIN, 'other.js'), lastWords(NOON + 20 * MIN)]);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 15 * MIN, calls: 2, failed: 0, files: 2 });
  assert.equal(toFact(state, IDENTITY).turnStartedAt, null, 'its beginning is not known');
  // only its last words: it ended today, and that is all that is known of it
  const tail = feed([lastWords(NOON), lastWords(NOON)]);
  assert.deepEqual(dayOf(tail), { turns: 1, workMs: 0, calls: 0, failed: 0, files: 0 });
});

test('results that trail in after a turn was stopped do not set it going again', () => {
  const state = feed([prompt(NOON), request(NOON + SEC), call(NOON + MIN, 'Bash', { command: 'sleep 600' }, 'i1'), interrupt(NOON + 2 * MIN), result(NOON + 3 * MIN, 'i1', true)]);
  assert.deepEqual([toFact(state, IDENTITY).phase, toFact(state, IDENTITY).ended], ['done', 'interrupted']);
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 2 * MIN, calls: 1, failed: 1, files: 0 });
  // had it been set going, the minutes up to this entry would be counted
  feed([retry(NOON + 10 * MIN)], state);
  assert.equal(dayOf(state).workMs, 2 * MIN);
});

test('the day turns at midnight: its totals start from nothing, and a turn across midnight counts from midnight', () => {
  const midnight = startOfDay(NOON);
  const state = feed([
    ...turn(midnight - 3 * 60 * MIN, 5), // yesterday evening
    prompt(midnight - 10 * MIN),
    request(midnight - 10 * MIN + 1000),
    call(midnight - 5 * MIN, 'Edit', { file_path: 'C:/work/shop/late.js' }, 'y1'),
    result(midnight - 4 * MIN, 'y1'),
    call(midnight + 5 * MIN, 'Edit', { file_path: 'C:/work/shop/early.js' }, 'd1'),
    result(midnight + 6 * MIN, 'd1'),
    lastWords(midnight + 20 * MIN),
  ]);
  assert.equal(toDayFact(state)!.date, localDate(NOON));
  assert.deepEqual(dayOf(state), { turns: 1, workMs: 20 * MIN, calls: 1, failed: 0, files: 1 });
});

test('the day only moves forward: an entry stamped with an earlier day takes nothing away and adds nothing', () => {
  const midnight = startOfDay(NOON);
  const state = feed(turn(NOON, 4));
  const today = dayOf(state);
  feed([...edit(midnight - 5 * SEC, 'late.js'), result(midnight - 3 * SEC, 'unknown', true)], state);
  assert.equal(toDayFact(state)!.date, localDate(NOON));
  assert.deepEqual(dayOf(state), today);
  feed(turn(NOON + 30 * MIN, 1), state);
  assert.deepEqual(dayOf(state), { ...today, turns: today.turns + 1, workMs: today.workMs + 2 * MIN, calls: today.calls + 1 });
});

test('a session that did nothing has no day', () => {
  assert.equal(toDayFact(createState()), null);
  assert.equal(toDayFact(feed([{ type: 'api-request' }, { type: 'assistant', message: { content: [] } }])), null, 'entries without a time are on no day');
});

// ---- reading from where the day begins -----------------------------------------------------------

/** A transcript file made of entries, with lines that carry no state strewn in. @returns its path */
function writeTranscript(t: test.TestContext, entries: { type: string; timestamp: string; }[], name = 'session.jsonl'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-day-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = path.join(dir, name);
  const lines: string[] = [];
  entries.forEach((entry, i) => {
    lines.push(JSON.stringify(entry));
    // a megabyte of request body now and then, and an entry without a time
    if (i % 7 === 3) lines.push(`{"type":"api-request-blob","body":"${'x'.repeat(i % 14 === 3 ? 1200000 : 300)}"}`);
    if (i % 5 === 2) lines.push('{"type":"queue-operation"}');
  });
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

test('offsetAtTime finds the first line of a moment in a long file, wherever it is asked to look', t => {
  const entries = [];
  for (let i = 0; i < 400; i++) entries.push(request(NOON + i * MIN));
  const file = writeTranscript(t, entries);
  const size = fs.statSync(file).size;
  for (const index of [0, 1, 57, 199, 200, 311, 399]) {
    const offset = offsetAtTime(file, size, NOON + index * MIN);
    const found: Entry[] = [];
    readForward(file, offset, size, entry => found.push(entry));
    const dated = found.filter(entry => entry.timestamp);
    assert.equal(dated[0].timestamp, at(NOON + index * MIN), `asked for entry ${index}`);
    assert.equal(dated.length, 400 - index);
  }
  assert.equal(offsetAtTime(file, size, NOON - MIN), 0, 'a moment before the file begins');
  assert.equal(offsetAtTime(file, size, NOON + 1000 * MIN), size, 'a moment after it ends');
  // between two entries: the later one
  const between: Entry[] = [];
  readForward(file, offsetAtTime(file, size, NOON + 10 * MIN + 1), size, entry => between.push(entry));
  assert.equal(between.filter(entry => entry.timestamp)[0].timestamp, at(NOON + 11 * MIN));
});

test('readForward hands over every entry once and stops at the last complete line', t => {
  const entries = Array.from({ length: 50 }, (_, i) => request(NOON + i * MIN));
  const file = writeTranscript(t, entries);
  fs.appendFileSync(file, '{"type":"api-request","timestamp":"2026-11-22T'); // a line that is still being written
  const size = fs.statSync(file).size;
  const seen: Entry[] = [];
  const read = readForward(file, 0, size, entry => seen.push(entry));
  assert.equal(seen.filter(entry => entry.type === 'api-request').length, 50);
  assert.ok(read.offset < size, 'the unfinished line is left for the next reading');
  assert.equal(read.badLines, 0);
});

// ---------------------------------------------------------------------------------------------
// The book of the day: the watcher
// ---------------------------------------------------------------------------------------------

/**
 * A folder of transcripts and a watcher over it. `sessions` maps a file name (inside the project
 * folder) to its entries, or to { entries, modified } when the file was last written before `now`.
 */
type Sessions = Record<string, Entry[] | { entries: Entry[]; modified: number }>;
function watcherOver(t: test.TestContext, sessions: Sessions, now: number, config: { tail?: Partial<typeof serverConfig.tail> } = {}) {
  const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-projects-'));
  t.after(() => fs.rmSync(projectsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [name, given] of Object.entries(sessions)) {
    const { entries, modified } = Array.isArray(given) ? { entries: given, modified: now } : given;
    const file = path.join(projectsDir, 'C--work-shop', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    fs.utimesSync(file, new Date(modified), new Date(modified));
  }
  const watcher = new SessionWatcher({ ...serverConfig, projectsDir, ...config, tail: { ...serverConfig.tail, ...config.tail } });
  const look = (at: number) => {
    watcher.discover(at);
    watcher.poll(at);
  };
  look(now);
  return { watcher, projectsDir, look };
}

const helperOf = (session: string, name: string) => path.join(session, 'subagents', `agent-${name}.jsonl`);
const rowsById = (report: DayReport) => Object.fromEntries(report.sessions.map(row => [row.id, row]));

test('the day is read from its beginning, however short the tail of the transcript is', t => {
  // forty calls today; the tail alone would hold a handful of them
  const today = [...turn(NOON - 300 * MIN, 25, { failEvery: 5 }), ...turn(NOON - 120 * MIN, 15)];
  const yesterday = turn(startOfDay(NOON) - 500 * MIN, 9);
  const now = NOON;
  const { watcher } = watcherOver(t, { 'session-1.jsonl': [...yesterday, ...today] }, now, { tail: { initialBytes: 2048, maxBytes: 2048, wantEntries: 4 } });
  const report = watcher.dayReport(now);
  assert.equal(report.date, localDate(now));
  assert.deepEqual(report.sessions.map(({ kinds, ...row }) => row), [
    { id: 'session-1', project: 'shop', turns: 2, workMs: (26 + 16) * MIN, calls: 40, failed: 5, files: 2, helperCalls: 0 },
  ]);
  assert.deepEqual(report.rest, NO_REST);
  // and the turn that is over is known from its beginning
  const [sheet] = watcher.snapshot(now);
  assert.equal(sheet.turnStartedAt, NOON - 120 * MIN);
  assert.deepEqual(sheet.turn, { calls: 15, failed: 0, files: 2 });
});

test('a turn that began before midnight and is read from midnight works today from its first entry of today', t => {
  const midnight = startOfDay(NOON);
  const entries = [prompt(midnight - 10 * MIN), request(midnight - 10 * MIN + SEC), ...edit(midnight - 5 * MIN)];
  for (let i = 0; i < 60; i++) entries.push(...edit(midnight + 30 * SEC + i * 30 * SEC, `f${i % 3}.js`));
  entries.push(lastWords(midnight + 40 * MIN));
  const now = midnight + 2 * 60 * MIN;
  const { watcher } = watcherOver(t, { 'night.jsonl': entries }, now, { tail: { initialBytes: 1024, maxBytes: 1024, wantEntries: 3 } });
  const [row] = watcher.dayReport(now).sessions;
  assert.deepEqual({ turns: row.turns, calls: row.calls, files: row.files, workMs: row.workMs }, { turns: 1, calls: 60, files: 3, workMs: 40 * MIN - 30 * SEC });
});

test('a session that last worked yesterday is not in today\'s report', t => {
  const now = startOfDay(NOON) + 30 * MIN; // half past midnight
  const { watcher } = watcherOver(t, { 'old.jsonl': { entries: turn(startOfDay(NOON) - 60 * MIN, 3), modified: startOfDay(NOON) - 56 * MIN } }, now);
  assert.deepEqual(watcher.dayReport(now), { date: localDate(now), sessions: [], rest: NO_REST });
  assert.equal(watcher.snapshot(now).length, 1, 'though it is still in town');
});

test('helpers\' calls are counted into the row of their session, and a session stays in the report after it has left the town', t => {
  const now = NOON;
  const { watcher, projectsDir, look } = watcherOver(t, {
    'session-1.jsonl': turn(NOON - 60 * MIN, 4),
    [helperOf('session-1', 'x1')]: turn(NOON - 50 * MIN, 7),
    'session-2.jsonl': turn(NOON - 30 * MIN, 2),
  }, now);
  const rows = rowsById(watcher.dayReport(now));
  assert.equal(rows['session-1'].calls, 4);
  assert.equal(rows['session-1'].helperCalls, 7);
  assert.equal(rows['session-2'].helperCalls, 0);

  fs.rmSync(path.join(projectsDir, 'C--work-shop', 'session-2.jsonl'));
  look(now + MIN);
  assert.equal(watcher.snapshot(now + MIN).some(fact => fact.id === 'session-2'), false);
  assert.equal(watcher.dayReport(now + MIN).sessions.some(row => row.id === 'session-2'), true);
  // the next day begins with an empty report
  assert.deepEqual(watcher.dayReport(startOfDay(now) + 25 * 60 * MIN).sessions, []);
});

test('the report is of the whole day whoever asks and whenever: sessions that fell silent hours ago are in it', t => {
  const midnight = startOfDay(NOON);
  const now = midnight + 23 * 60 * MIN; // eleven in the evening: the morning is outside the window of the town
  const morning = midnight + 60 * MIN;
  const { watcher, look } = watcherOver(t, {
    'early.jsonl': { entries: turn(morning, 4), modified: morning + 5 * MIN },
    [helperOf('early', 'm1')]: { entries: turn(morning + 2 * MIN, 6), modified: morning + 9 * MIN },
    'evening.jsonl': turn(now - 30 * MIN, 5),
    // its helper finished hours ago: nobody follows it any more
    [helperOf('evening', 'h1')]: { entries: turn(now - 300 * MIN, 9), modified: now - 290 * MIN },
    // yesterday's sessions are not read at all
    'yesterday.jsonl': { entries: turn(midnight - 120 * MIN, 8), modified: midnight - 110 * MIN },
  }, now);
  assert.equal(watcher.snapshot(now).length, 1, 'only the evening session is in town');

  const rows = rowsById(watcher.dayReport(now));
  assert.deepEqual(Object.keys(rows).sort(), ['early', 'evening']);
  assert.deepEqual([rows.early.calls, rows.early.turns, rows.early.workMs, rows.early.helperCalls], [4, 1, 5 * MIN, 6]);
  assert.deepEqual([rows.evening.calls, rows.evening.helperCalls], [5, 9]);

  // nothing is read twice, and nothing changes while the files do not
  const before = JSON.stringify(watcher.dayReport(now));
  const reads = fs.readSync;
  let opened = 0;
  const open = fs.openSync;
  fs.openSync = (...args) => {
    opened++;
    return open(...args);
  };
  try {
    look(now + 5 * SEC);
  } finally {
    fs.openSync = open;
  }
  assert.equal(reads, fs.readSync);
  assert.equal(opened, 0, 'transcripts that have not changed are not opened again');
  assert.equal(JSON.stringify(watcher.dayReport(now + 5 * SEC)), before);
});

test('the report does not depend on having been asked for while a session was still followed', t => {
  const now = NOON;
  const { watcher, projectsDir, look } = watcherOver(t, { 'session-1.jsonl': turn(NOON - 60 * MIN, 4), 'session-2.jsonl': turn(NOON - 30 * MIN, 2) }, now);
  // nobody has asked for the report yet; one of the sessions leaves
  fs.rmSync(path.join(projectsDir, 'C--work-shop', 'session-2.jsonl'));
  look(now + MIN);
  assert.deepEqual(Object.keys(rowsById(watcher.dayReport(now + MIN))).sort(), ['session-1', 'session-2']);
});

test('transcripts that only the totals need are read a few at a time', t => {
  const midnight = startOfDay(NOON);
  const now = midnight + 23 * 60 * MIN;
  const sessions: Sessions = {};
  for (let i = 0; i < 7; i++) sessions[`past-${i}.jsonl`] = { entries: turn(midnight + (10 + i) * MIN, 1 + i), modified: midnight + 60 * MIN };
  const { watcher, look } = watcherOver(t, sessions, now);
  assert.equal(watcher.dayReport(now).sessions.length, 3);
  look(now + 4 * SEC);
  assert.equal(watcher.dayReport(now + 4 * SEC).sessions.length, 6);
  look(now + 8 * SEC);
  assert.equal(watcher.dayReport(now + 8 * SEC).sessions.length, 7);
  assert.deepEqual(watcher.dayReport(now + 8 * SEC).sessions.map(row => row.calls), [7, 6, 5, 4, 3, 2, 1], 'the busiest first');
});

test('helpers that worked today have a row even when their session did nothing itself today', t => {
  const midnight = startOfDay(NOON);
  const now = midnight + 30 * MIN;
  const { watcher } = watcherOver(t, {
    // the session's turn ended before midnight; today it only received a notification
    'night.jsonl': [...turn(midnight - 20 * MIN, 2), prompt(midnight + 5 * MIN, 'task-notification')],
    [helperOf('night', 'bg')]: [prompt(midnight - 15 * MIN), request(midnight - 15 * MIN + SEC), ...Array.from({ length: 12 }, (_, i) => edit(midnight + (1 + i) * 10 * SEC)).flat()],
  }, now);
  assert.deepEqual(watcher.dayReport(now).sessions.map(({ kinds, ...row }) => row), [
    { id: 'night', project: 'shop', turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, helperCalls: 12 },
  ]);
});

test('the report lists the busiest sessions and sums up the rest: its totals are of all of them', t => {
  const now = NOON;
  const sessions: Sessions = {};
  for (let i = 0; i < 30; i++) sessions[`s${String(i).padStart(2, '0')}.jsonl`] = turn(NOON - 100 * MIN + i * MIN, 1 + (i % 5));
  const { watcher } = watcherOver(t, sessions, now);
  const report = watcher.dayReport(now);
  assert.equal(report.sessions.length, 24);
  assert.equal(report.rest.sessions, 6);
  const all = [...report.sessions, report.rest].reduce(addWork, noWork());
  assert.deepEqual([all.turns, all.calls], [30, 6 * (1 + 2 + 3 + 4 + 5)]);
  assert.ok(report.sessions.every(row => row.calls >= 2), 'the six left out are the least busy');
  assert.deepEqual([report.rest.turns, report.rest.calls, report.rest.kinds], [6, 6, { code: 6 }]);

  // and so says the window, and the bot
  const summary = daybook.summarizeDay(wire(report), new Set())!;
  assert.deepEqual([summary.rows.length, summary.unlisted, summary.total.turns, summary.total.calls], [24, 6, 30, 90]);
  // one more session of quick work does not make the totals smaller
  const one = { ...report.sessions[0], id: 'one-more', turns: 1, calls: 3 };
  const more = daybook.summarizeDay(wire({ ...report, sessions: [...report.sessions.slice(0, 23), one], rest: { ...addWork({ ...report.rest, kinds: { ...report.rest.kinds } }, report.sessions[23]), sessions: 7 } }), new Set())!;
  assert.ok(more.total.calls > summary.total.calls && more.total.turns > summary.total.turns);
});

test('a day too large to be read whole is left out of the totals rather than shown as a part', t => {
  const now = NOON;
  const { watcher } = watcherOver(t, { 'huge.jsonl': [...turn(NOON - 200 * MIN, 30), ...turn(NOON - 100 * MIN, 30)], 'small.jsonl': turn(NOON - 10 * MIN, 2) }, now, {
    tail: { initialBytes: 2048, maxBytes: 2048, wantEntries: 4, maxDayBytes: 8 * 1024 },
  });
  assert.deepEqual(watcher.dayReport(now).sessions.map(row => row.id), ['small']);
  assert.equal(watcher.snapshot(now).length, 2, 'the session itself is in town as usual');
});

// ---------------------------------------------------------------------------------------------
// On the way to the town
// ---------------------------------------------------------------------------------------------

const REPORT = {
  date: '2026-11-22',
  sessions: [
    { id: 'session-1', project: 'shop', turns: 2, workMs: 42 * MIN, calls: 40, failed: 5, files: 2, kinds: { code: 30, terminal: 10 }, helperCalls: 7 },
    { id: 'session-2', project: 'blog', turns: 1, workMs: 5 * MIN, calls: 3, failed: 0, files: 1, kinds: { research: 3 }, helperCalls: 0 },
  ],
  rest: { sessions: 3, turns: 4, workMs: 9 * MIN, calls: 11, failed: 1, files: 2, kinds: { code: 6, web: 5 }, helperCalls: 2 },
};

test('a genuine report passes the relay unchanged; at the level "none" it names no projects', () => {
  assert.deepEqual(cleanDay(wire(REPORT)), REPORT);
  assert.deepEqual(redactDay(REPORT, 'names'), REPORT);
  assert.deepEqual(redactDay(REPORT, 'none').sessions.map(row => row.project), [null, null]);
  assert.equal(redactDay(REPORT, 'none').sessions[0].calls, 40);
  assert.deepEqual(redactDay(REPORT, 'none').rest, REPORT.rest);
  assert.throws(() => redactDay(REPORT, 'everything'));
});

test('a report that is not one is no report; junk inside a report is dropped or counts as nothing', () => {
  for (const junk of [undefined, null, 5, 'day', [], {}, { date: '22.11.2026', sessions: [] }, { date: '2026-11-22' }, { date: '2026-11-22', sessions: 'none' }]) {
    assert.equal(cleanDay(junk), null, JSON.stringify(junk));
  }
  const cleaned = cleanDay(wire({
    date: '2026-11-22',
    sessions: [
      null, 'row', { project: 'no id' },
      { id: 'a', project: 5, turns: -1, workMs: 1e12, calls: 'many', failed: 2.5, files: null, kinds: { code: 3, shopping: 9, constructor: 4, terminal: -2 }, helperCalls: {} },
      { id: 'b', project: 'x'.repeat(500), kinds: 'none', extra: { deep: true } },
    ],
  }))!;
  assert.deepEqual(cleaned.sessions[0], { id: 'a', project: null, turns: 0, workMs: 24 * 60 * MIN, calls: 0, failed: 0, files: 0, kinds: { code: 3 }, helperCalls: 0 });
  assert.equal(cleaned.sessions[1].project!.length, 80);
  assert.deepEqual(Object.keys(cleaned.sessions[1]).sort(), Object.keys(REPORT.sessions[0]).sort());
  assert.equal(cleanDay({ date: '2026-11-22', sessions: Array.from({ length: 500 }, (_, i) => ({ id: `s${i}` })) })!.sessions.length, 40);
});

test('the rest of a report is rebuilt like its rows; a report that has none (an older collector) has the rest of nobody', () => {
  assert.deepEqual(cleanDay({ date: '2026-11-22', sessions: [] })!.rest, NO_REST);
  for (const rest of [null, 'much', 5, [], { sessions: 'many' }, { sessions: -3, calls: 5 }]) {
    const cleaned = cleanDay({ date: '2026-11-22', sessions: [], rest })!.rest;
    assert.equal(cleaned.sessions, 0, JSON.stringify(rest));
    assert.equal(cleaned.workMs, 0);
    assert.deepEqual(Object.keys(cleaned).sort(), Object.keys(NO_REST).sort());
  }
  const odd = cleanDay({ date: '2026-11-22', sessions: [], rest: { sessions: 2, turns: 3.5, workMs: 1e15, calls: 7, failed: '1', files: 2, helperCalls: -1, kinds: { code: 7, __proto__: { web: 1 }, shopping: 2 }, id: 'x', project: 'y' } })!.rest;
  assert.deepEqual(odd, { sessions: 2, turns: 0, workMs: 2 * 24 * 60 * MIN, calls: 7, failed: 0, files: 2, kinds: { code: 7 }, helperCalls: 0 });
  assert.equal(cleanDay({ date: '2026-11-22', sessions: [], rest: { sessions: 1e9 } })!.rest.sessions, 10000);
});

test('the fact sheet carries the score of the turn through the relay; a sheet without one has done nothing', () => {
  const sheet = { ...IDENTITY, phase: 'thinking', lastEventAt: NOON, turn: { calls: 12, failed: 1, files: 3 } };
  assert.deepEqual(cleanFacts(wire([sheet]), 0)![0].turn, { calls: 12, failed: 1, files: 3 });
  for (const turnOf of [undefined, null, 'x', [], { calls: -1, failed: 'no', files: 1.5 }]) {
    assert.deepEqual(cleanFacts(wire([{ ...sheet, turn: turnOf }]), 0)![0].turn, { calls: 0, failed: 0, files: 0 });
  }
});

test('the hub adds up the days of a person\'s computers, each counted once', () => {
  const OFFLINE = 45e3;
  const hub = new Hub({ offlineMs: OFFLINE, keepMs: 12 * 3600e3, maxViewersPerUser: 8, maxMachinesPerUser: 8 });
  const day = (date: string, sessions: { id: string; calls: number; }[], rest: unknown = NO_REST) => ({ day: cleanDay({ date, sessions, rest }) });
  const ids = (view: ReturnType<typeof hub.view>) => view.day!.sessions.map(row => [row.id, row.calls]).sort();
  assert.equal(hub.view('anna', NOON).day, null);

  // a laptop that reported yesterday's day and was switched off long ago
  hub.accept('anna', 'laptop', [], NOON - 10 * MIN, day('2026-11-21', [{ id: 'old', calls: 9 }], { sessions: 5, calls: 50 }));
  // a desktop, which then came back under a new id (its settings were removed): the same sessions
  hub.accept('anna', 'desktop', [], NOON - 2 * MIN, day('2026-11-22', [{ id: 's1', calls: 1 }, { id: 's2', calls: 2 }], { sessions: 2, turns: 2, calls: 4, kinds: { code: 4 } }));
  hub.accept('anna', 'desktop-again', [], NOON, day('2026-11-22', [{ id: 's1', calls: 3 }, { id: 's2', calls: 5 }], { sessions: 2, turns: 2, calls: 6, kinds: { code: 6 } }));
  // a server in another time zone, where it is still yesterday: it reports now, so its day counts
  hub.accept('anna', 'server', [], NOON + 1, day('2026-11-21', [{ id: 'v1', calls: 300 }], { sessions: 1, turns: 1, calls: 7, kinds: { terminal: 7 } }));
  hub.accept('anna', 'silent', [], NOON + 2);
  hub.accept('boris', 'pc', [], NOON + 3, day('2026-11-23', [{ id: 'b1', calls: 100 }]));

  const view = hub.view('anna', NOON + 5);
  assert.equal(view.day!.date, '2026-11-22', 'the latest of their dates');
  assert.deepEqual(ids(view), [['s1', 3], ['s2', 5], ['v1', 300]]);
  assert.deepEqual(view.day!.rest, { ...NO_REST, sessions: 3, turns: 3, calls: 13, kinds: { code: 6, terminal: 7 } }, 'the desktop is counted once, under its new id');
  // what the hub hands out is its own sum: the reports it was given stay as they were
  assert.deepEqual(hub.view('anna', NOON + 6).day!.rest, view.day!.rest);

  // the server falls silent: its yesterday is not today's
  assert.deepEqual(ids(hub.view('anna', NOON + 1 + OFFLINE + 1)), [['s1', 3], ['s2', 5]]);
});

// ---------------------------------------------------------------------------------------------
// For showing
// ---------------------------------------------------------------------------------------------

test('the summary puts the busiest first, marks who is at work, and adds the rest to the totals', () => {
  const summary = daybook.summarizeDay(REPORT, new Set(['session-2', 'somebody-else']))!;
  assert.equal(summary.date, '2026-11-22');
  assert.deepEqual(summary.rows.map(row => [row.id, row.running, row.workMs]), [['session-1', false, 42 * MIN], ['session-2', true, 5 * MIN]]);
  assert.equal(summary.unlisted, 3);
  assert.deepEqual(summary.total, { turns: 7, workMs: 56 * MIN, calls: 54, failed: 6, files: 5, helperCalls: 9, kinds: { code: 36, terminal: 10, research: 3, web: 5 } });
  assert.deepEqual(REPORT.rest.kinds, { code: 6, web: 5 }, 'the report itself is not changed');
  assert.equal(daybook.summarizeDay(null, new Set()), null);
  assert.equal(daybook.shortDate('2026-11-22'), '22.11');
  // the page and the server add work up the same way
  const { kinds, ...counts } = summary.total;
  const { kinds: serverKinds, ...serverCounts } = [...REPORT.sessions, REPORT.rest].reduce(addWork, noWork());
  assert.deepEqual([counts, kinds], [serverCounts, serverKinds]);
});

test('who is at work is asked of the town\'s own reading of the fact sheets', () => {
  const sheet = (id: string, changes?: Partial<Fact>) => ({ ...IDENTITY, id, phase: 'done', ended: 'completed', lastEventAt: NOON, turnStartedAt: NOON - 10 * MIN, pending: [], recent: [], ...changes } as Fact);
  const facts = [
    sheet('working', { phase: 'thinking' }),
    sheet('asking', { phase: 'tool', pending: [{ id: 'q', kind: 'ask', at: NOON } as Activity] }),
    sheet('resting'),
    sheet('with-helpers'),
    sheet('with-helpers/h1', { role: 'sub', parentId: 'with-helpers', phase: 'thinking' }),
    // closed in the middle of a command hours ago: the sheet still says "tool", the town does not take it for running
    sheet('abandoned', { phase: 'tool', lastEventAt: NOON - 5 * 60 * MIN, pending: [{ id: 'c', kind: 'terminal', at: NOON - 5 * 60 * MIN } as Activity] }),
  ];
  assert.deepEqual([...presence.sessionsAtWork(facts, NOON + 1000, tiers)].sort(), ['asking', 'with-helpers', 'working']);
  assert.deepEqual([...presence.sessionsAtWork([], NOON, tiers)], []);

  // the bot's /today reads the same
  const dayLines = createDayLines(town);
  const report = { date: '2026-11-22', sessions: [{ ...REPORT.sessions[0], id: 'abandoned' }, { ...REPORT.sessions[1], id: 'working' }], rest: REPORT.rest };
  const lines = dayLines(report, facts, NOON + 1000)!;
  assert.deepEqual(lines.rows.map(row => [row.project, row.running]), [['shop', false], ['blog', true]]);
  assert.equal(lines.unlisted, 3);
  assert.match(lines.total, /ходов: 7, действий: 54/);
  assert.match(lines.rows[0].line, /в работе: 42 мин/, 'the time of an abandoned turn does not grow with the clock');
  assert.equal(dayLines({ date: '2026-11-22', sessions: [], rest: NO_REST }, facts, NOON), null);
  assert.equal(dayLines(null, facts, NOON), null);
});

test('the score of the panel: from the fullest wording to the shortest; "from" when the beginning of the turn is not known', () => {
  const sheet = { phase: 'tool', lastEventAt: NOON, turnStartedAt: NOON - 12 * MIN, turn: { calls: 34, failed: 1, files: 5 } };
  assert.deepEqual(text.turnScore(sheet, NOON + 30e3), [
    'ХОД: 12 МИН · ДЕЙСТВИЙ: 34 · ФАЙЛОВ: 5 · ОШИБОК: 1',
    '12 МИН · ДЕЙСТВИЙ: 34 · ФАЙЛОВ: 5',
    'ДЕЙСТВИЙ: 34 · ФАЙЛОВ: 5',
    'ДЕЙСТВИЙ: 34',
  ]);
  assert.equal(text.turnScore(sheet, NOON + 60 * MIN)[0], 'ХОД: 1 Ч 12 МИН · ДЕЙСТВИЙ: 34 · ФАЙЛОВ: 5 · ОШИБОК: 1', 'the turn has run up to the moment it is asked about');
  assert.deepEqual(text.turnScore({ ...sheet, turnStartedAt: null, turn: { calls: 7, failed: 0, files: 2 } }, NOON), ['ДЕЙСТВИЙ: ОТ 7 · ФАЙЛОВ: ОТ 2', 'ДЕЙСТВИЙ: ОТ 7']);
  assert.deepEqual(text.turnScore({ ...sheet, turn: { calls: 0, failed: 0, files: 0 } }, NOON), []);
  assert.deepEqual(text.turnScore({ phase: 'done', lastEventAt: NOON, turnStartedAt: null } as Sheet, NOON), [], 'a sheet of a server that does not count');
  for (const wordings of [text.turnScore(sheet, NOON), text.turnScore({ ...sheet, turn: { calls: 7, failed: 0, files: 2 } }, NOON)]) {
    wordings.slice(1).forEach((wording, i) => assert.ok(wording.length < wordings[i].length, `${wording} is shorter than ${wordings[i]}`));
  }
});

test('the message about a finished turn says what the turn did, when the whole turn is known', () => {
  const sheet = (phase: string, lastEventAt: number, extra = {}) => cleanFacts(wire([{
    ...IDENTITY, project: 'shop', phase, ended: phase === 'done' ? 'completed' : null, endId: phase === 'done' ? `end-${lastEventAt}` : null,
    lastEventAt, turnStartedAt: NOON, turn: { calls: 34, failed: 1, files: 5 }, pending: [], recent: [], ...extra,
  }]), 0)!;
  const notifier = inWords(createNotifier(town));
  notifier.review('u', sheet('thinking', NOON + 1000), NOON + 2000, { watched: false });
  const [message] = notifier.review('u', sheet('done', NOON + 12 * MIN), NOON + 12 * MIN + 1000, { watched: false });
  assert.equal(message, '✅ shop: ход закончен за 12 мин\nДействий: 34 · файлов: 5 · ошибок: 1');

  const midway = inWords(createNotifier(town));
  midway.review('u', sheet('thinking', NOON + 1000, { turnStartedAt: null }), NOON + 2000, { watched: false });
  const [partial] = midway.review('u', sheet('done', NOON + 12 * MIN, { turnStartedAt: null }), NOON + 12 * MIN + 1000, { watched: false });
  assert.equal(partial, '✅ shop: ход закончен', 'counts of a part of the turn are not passed off as the turn');

  // the relay saw the turn begin; then the collector started again and read from inside the turn:
  // its sheet knows no beginning, and its counts are of the part it read
  const restarted = inWords(createNotifier(town));
  restarted.review('u', sheet('thinking', NOON + 1000), NOON + 2000, { watched: false });
  const [after] = restarted.review('u', sheet('done', NOON + 35 * MIN, { turnStartedAt: null, turn: { calls: 4, failed: 0, files: 1 } }), NOON + 35 * MIN + 1000, { watched: false });
  assert.equal(after, '✅ shop: ход закончен за 35 мин', 'the length is known, the counts are not');

  // the same turn, its beginning moved onto the relay's clock with a little more delay than before
  const jittered = inWords(createNotifier(town));
  jittered.review('u', sheet('thinking', NOON + 1000), NOON + 2000, { watched: false });
  const [same] = jittered.review('u', sheet('done', NOON + 12 * MIN, { turnStartedAt: NOON + 350 }), NOON + 12 * MIN + 1000, { watched: false });
  assert.equal(same, '✅ shop: ход закончен за 12 мин\nДействий: 34 · файлов: 5 · ошибок: 1');
});
