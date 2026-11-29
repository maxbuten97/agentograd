// public/js/sim/events.ts: what happened to an agent between two looks at its fact sheet.
// Pure, so it is checked here without a browser.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Activity, Kind, Phase, Sheet } from '../types/facts.ts';
import type { SheetEvent } from '../public/js/sim/events.ts';

let memoOf: typeof import('../public/js/sim/events.ts').memoOf;
let eventsSince: typeof import('../public/js/sim/events.ts').eventsSince;

before(async () => {
  ({ memoOf, eventsSince } = await import('../public/js/sim/events.ts'));
});

const call = (id: string, kind: Kind = 'code', extra: Partial<Activity> = {}): Activity => ({ id, kind, tool: 'Edit', detail: 'app.js', detailType: 'file', at: 1, failed: false, ...extra });

/** A fact sheet reduced to what events are read from. */
const sheet = (phase: Phase, pending: Activity[] = [], recent = pending, extra: Partial<Sheet> = {}) => ({ phase, ended: phase === 'done' ? 'completed' : null, finished: false, pending, recent, ...extra } as Sheet);

const types = (events: Array<{ type: string, call?: Activity }>) => events.map(event => (event.call ? `${event.type}:${event.call.id}` : event.type));

test('nothing happened between two identical looks', () => {
  for (const fact of [sheet('thinking'), sheet('tool', [call('a')]), sheet('done', [], [call('a')])]) {
    assert.deepEqual(eventsSince(memoOf(fact), fact), []);
  }
});

test('a call that appears has started; when it stops being pending it has finished', () => {
  const idle = sheet('thinking');
  const running = sheet('tool', [call('a')]);
  const after = sheet('thinking', [], [call('a')]);
  assert.deepEqual(types(eventsSince(memoOf(idle), running)), ['started:a']);
  assert.deepEqual(types(eventsSince(memoOf(running), after)), ['finished:a']);
});

test('a call that came and went between two looks both started and finished', () => {
  const events = eventsSince(memoOf(sheet('thinking')), sheet('thinking', [], [call('a')]));
  assert.deepEqual(types(events), ['started:a', 'finished:a']);
});

test('the finished call is handed over as the newer sheet has it, with its failure', () => {
  const running = sheet('tool', [call('a', 'terminal')]);
  const failed = sheet('thinking', [], [call('a', 'terminal', { failed: true })]);
  const [event] = eventsSince(memoOf(running), failed) as Array<Extract<SheetEvent, { call: Activity }>>;
  assert.equal(event.type, 'finished');
  assert.equal(event.call.failed, true);
});

test('of calls running together, only those whose result came are finished', () => {
  const both = sheet('tool', [call('a'), call('b')]);
  const one = sheet('tool', [call('b')], [call('a'), call('b')]);
  assert.deepEqual(types(eventsSince(memoOf(both), one)), ['finished:a']);
});

test('a sheet that its source changes in place is compared with what it was', () => {
  const fact = sheet('tool', [call('a')]);
  const memo = memoOf(fact);
  fact.pending = [];
  fact.phase = 'thinking';
  assert.deepEqual(types(eventsSince(memo, fact)), ['finished:a']);
});

test('the end of a turn is told by how it ended', () => {
  const running = sheet('thinking');
  assert.deepEqual(types(eventsSince(memoOf(running), sheet('done'))), ['turnDone']);
  assert.deepEqual(types(eventsSince(memoOf(running), sheet('done', [], [], { ended: 'error' }))), ['turnBroken']);
  assert.deepEqual(types(eventsSince(memoOf(running), sheet('done', [], [], { ended: 'interrupted' }))), ['turnStopped']);
  assert.deepEqual(eventsSince(memoOf(sheet('done')), sheet('done')), [], 'a turn that was over before is not over again');
});

test('a turn that was cut short takes its pending calls along: they did not finish', () => {
  const running = sheet('tool', [call('a')]);
  for (const ended of ['interrupted', 'error'] as const) {
    const cut = sheet('done', [], [call('a')], { ended });
    assert.deepEqual(types(eventsSince(memoOf(running), cut)), [ended === 'error' ? 'turnBroken' : 'turnStopped']);
  }
  assert.deepEqual(types(eventsSince(memoOf(running), sheet('done', [], [call('a')]))), ['finished:a', 'turnDone']);
});

test('the entry without an id (a context compaction) is not a call', () => {
  const compaction: Activity = { id: null, kind: 'compact', tool: null, detail: null, detailType: null, at: 2, failed: false };
  const events = eventsSince(memoOf(sheet('thinking')), sheet('thinking', [], [compaction]));
  assert.deepEqual(events, []);
});

test('a helper that hands in its work has reported, once', () => {
  const busy = sheet('thinking');
  const done = sheet('done', [], [], { finished: true });
  assert.deepEqual(types(eventsSince(memoOf(busy), done)), ['turnDone', 'reported']);
  assert.deepEqual(eventsSince(memoOf(done), done), []);
});
