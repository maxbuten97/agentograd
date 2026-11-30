/**
 * What a person missed while the relay's bot could not reach Telegram, through a real relay: a turn
 * ends in the break, the relay is started anew (as it is with every change of a temporary address),
 * and the one started then tells the person once it gets through. The pieces are tested where they
 * are (test/notifier.test.ts, test/bot.test.ts, test/store.test.ts); here they are one program.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createState, applyEntry, toFact } from '../server/sessionState.ts';
import { redactFacts } from '../server/redact.ts';
import { botRelay, pause, removeFolder } from '../testkit/programs.ts';
import { SHOP, prompt, request, call, result, says } from '../testkit/transcript.ts';
import type { Fact, Identity } from '../types/facts.ts';
import type { Entry } from '../server/jsonl.ts';

const MIN = 60e3;
const AGENT: Identity = { id: 'session-1', role: 'main', parentId: null, title: null, agentType: null, finished: false };

/** A turn at work, and the same turn run to its end: what the transcript of the session holds at the two moments. */
const WORKING = [prompt(0), request(100), call(1000, 'm1', 't1', 'Edit', { file_path: `${SHOP}\\login.ts` }), result(2000, 't1'), request(2100)];
const DONE = [...WORKING, says(5 * MIN, 'm2', 'Починил форму входа.')];

/**
 * The sheet of the session as its collector sends it at the usual level of detail, its moments
 * brought to the present: the transcript's own clock stands at noon of a day long gone, and `lastAt`
 * is when, by the clock of this computer, its last entry was written.
 */
function sheetOf(entries: Entry[], lastAt: number): Fact {
  const state = createState();
  for (const entry of entries) applyEntry(state, entry);
  const sheet = toFact(state, AGENT);
  const shift = lastAt - sheet.lastEventAt;
  const moved = (at: number|null) => (at === null ? null : at + shift);
  return redactFacts([{ ...sheet, lastEventAt: lastAt, turnStartedAt: moved(sheet.turnStartedAt), endedAt: moved(sheet.endedAt) }], 'names')[0] as Fact;
}

/** What the relay remembers of its people between its starts. */
const usersOf = (data: string) => JSON.parse(fs.readFileSync(path.join(data, 'users.json'), 'utf8')) as Record<string, { silentSince?: number }>;

/** Waits for something the relay does in its own time. */
async function until(happened: () => boolean, what: string, ms = 15000) {
  for (const deadline = Date.now() + ms; !happened();) {
    assert.ok(Date.now() < deadline, `it did not happen in ${ms} ms: ${what}`);
    await pause(50);
  }
}

describe('a relay that could not reach Telegram tells the person what they missed', () => {
  let sandbox: string;
  const relays: Array<Awaited<ReturnType<typeof botRelay>>> = [];

  before(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-missed-'));
  });

  after(async () => {
    for (const relay of relays) await relay.end();
    await removeFolder(sandbox);
  });

  test('a turn ends while Telegram cannot be reached, the relay is started anew, and the one started then tells of it: once', async () => {
    const first = await botRelay(sandbox);
    relays.push(first);
    const person = String(first.person.id);

    // The turn began five minutes ago and ends about now: the moments its sheet names are the same
    // ones, whichever relay is told of them.
    const startedAt = Date.now() - 5 * MIN;
    const endedAt = startedAt + 5 * MIN;
    await first.push({ agents: [sheetOf(WORKING, startedAt + 2100)] });
    assert.deepEqual(first.messages(), [], 'a turn that runs is no news');

    first.outage(true);
    await first.push({ agents: [sheetOf(DONE, endedAt)] });
    // (the bot tries to say that the turn has ended, and remembers since when it does not get through)
    await until(() => usersOf(first.data)[person].silentSince !== undefined, 'the break written down');
    assert.deepEqual(first.messages(), [], 'nothing reached the person');
    await first.end();

    // The relay is started anew, on what the first one wrote down. Telegram answers again.
    const second = await botRelay(sandbox, { data: first.data });
    relays.push(second);
    assert.equal(second.person.code, first.person.code, 'the same person, by the same code');
    await second.push({ agents: [sheetOf(DONE, endedAt)] });

    const told = await second.told(/Не было связи с Telegram/);
    assert.ok(told, `the person was not told what they missed:\n${second.printed()}`);
    assert.match(told, /^🔌 Не было связи с Telegram \d+ (с|мин)\. Что было за это время:\n\n✅ shop: ход закончен \d+ (с|мин) назад, шёл 5 мин\nДействий: 1 · файлов: 1$/, told);

    // (told once: neither the next report nor the look the relay takes by its own clock says it again)
    await until(() => usersOf(second.data)[person].silentSince === undefined, 'the break over, in what the relay remembers too');
    await second.push({ agents: [sheetOf(DONE, endedAt)] });
    await pause(6000);
    assert.deepEqual(second.messages(), [told], second.messages().join('\n---\n'));
  });
});
