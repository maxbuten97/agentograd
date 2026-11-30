/**
 * Letters to the agents, on the relay: the post that carries them to people's computers
 * (relay/post.ts), what the bot remembers its messages to be about (relay/threads.ts), where an
 * agent is (relay/hub.ts), what a collector may say of letters (relay/sanitize.ts), the news an
 * answer makes (relay/notifier.ts), and the bot that takes the letters (relay/bot.ts), driven
 * through a stand-in for the Bot API: no network involved.
 */

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPost } from '../relay/post.ts';
import { Threads } from '../relay/threads.ts';
import { Hub } from '../relay/hub.ts';
import { Store } from '../relay/store.ts';
import { createCodes } from '../relay/codes.ts';
import { createBot, partsOf } from '../relay/bot.ts';
import { createNotifier } from '../relay/notifier.ts';
import { loadTown } from '../relay/town.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import type { Letter } from '../relay/post.ts';
import type { News } from '../relay/notifier.ts';
import type { Fact } from '../types/facts.ts';

// What the stand-in for the Bot API is handed and what it keeps, as far as these tests read it.
type Markup = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>>; force_reply?: boolean };
type Params = { chat_id?: string; text?: string; reply_markup?: Markup; callback_query_id?: string; commands?: Array<{ command: string }> };
/** a message Telegram took: the id it gave, and what the bot sent */
type Taken = { id: number; text: string; chat_id?: string; reply_markup?: Markup };
// What a person does, as Telegram brings it: a message, or a press of a button.
type Chat = { id: number; type: string };
type Message = { message_id: number; from?: { id: number }; chat: Chat; text?: string; reply_to_message?: { message_id: number }; photo?: object[] };
type Update = { update_id: number; message?: Message; callback_query?: { id: string; from: { id: number }; data: string; message: { message_id: number; chat: Chat } } };

const LIMITS = { offlineMs: 45e3, keepMs: 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 };
const PACE = { gapMs: 1, retryMs: [2, 4], keepMs: 60e3, pollRetryMs: 2, pollRetryMaxMs: 8 };
const SHOP = '0a1b2c3d-1111-4222-8333-444455556666';
const BLOG = 'ffffffff-1111-4222-8333-444455556666';

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(happened: () => boolean, what: string, ms = 5000) {
  for (const deadline = Date.now() + ms; !happened();) {
    assert.ok(Date.now() < deadline, `it did not happen in ${ms} ms: ${what}`);
    await settle(5);
  }
}
const tempDir = (t: test.TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-post-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

describe('the post of the relay', () => {
  function post(options = {}) {
    const outcomes: string[][] = [];
    let now = 1e12;
    const office = createPost({ outcome: (userId, letter, outcome) => outcomes.push([userId, letter.text, outcome]), clock: () => now, holdMs: 60, keepMs: 1000, ...options });
    return { office, outcomes, pass: (ms: number) => { now += ms; } };
  }
  const written = (text: string) => ({ agent: SHOP, name: 'shop', text });

  test('a letter is named to its computer until that computer has told what became of it, and to no other', async () => {
    const { office, outcomes } = post();
    const letter = office.send('1', 'pc-1', written('Привет'))!;
    assert.match(letter.id, /^[A-Za-z0-9_-]{12}$/);
    assert.deepEqual(await office.ask('1', 'pc-1'), [{ id: letter.id, agent: SHOP, text: 'Привет' }]);
    assert.deepEqual(await office.ask('1', 'pc-1'), [{ id: letter.id, agent: SHOP, text: 'Привет' }], 'again: the computer has not said that it has it');
    assert.deepEqual(await office.ask('1', 'pc-1', { have: [letter.id] }), [], 'it has it');
    assert.deepEqual(await office.ask('1', 'pc-2'), [], "another computer of the same person");
    assert.deepEqual(await office.ask('2', 'pc-1'), [], "the same name of a computer, of another person");
    assert.deepEqual(outcomes, []);

    assert.deepEqual(await office.ask('1', 'pc-1', { done: [{ id: letter.id, outcome: 'taken' }] }), []);
    assert.deepEqual(outcomes, [['1', 'Привет', 'taken']]);
    assert.deepEqual(await office.ask('1', 'pc-1', { done: [{ id: letter.id, outcome: 'taken' }] }), [], 'told twice: heard once');
    assert.deepEqual(outcomes, [['1', 'Привет', 'taken']]);
  });

  test('that it waits is said once and is not the last word; every other outcome is', async () => {
    const { office, outcomes } = post();
    const letter = office.send('1', 'pc-1', written('Подождёт'))!;
    await office.ask('1', 'pc-1', { done: [{ id: letter.id, outcome: 'waiting' }] });
    await office.ask('1', 'pc-1', { done: [{ id: letter.id, outcome: 'waiting' }] });
    assert.deepEqual(outcomes, [['1', 'Подождёт', 'waiting']]);
    assert.deepEqual(await office.ask('1', 'pc-1'), [{ id: letter.id, agent: SHOP, text: 'Подождёт' }], 'still on its way');
    for (const last of ['nobody', 'expired']) {
      const other = office.send('1', 'pc-1', written(last))!;
      await office.ask('1', 'pc-1', { done: [{ id: other.id, outcome: last }] });
    }
    assert.deepEqual(outcomes.slice(1), [['1', 'nobody', 'nobody'], ['1', 'expired', 'expired']]);
  });

  test("a computer's word on letters is taken for what it is worth: junk changes nothing, and nobody settles another person's letter", async () => {
    const { office, outcomes } = post();
    const letter = office.send('1', 'pc-1', written('Цело'))!;
    for (const done of [null, 'taken', 7, {}, [null], ['x'], [{ id: letter.id }], [{ id: letter.id, outcome: 'lost' }], [{ id: letter.id, outcome: 'constructor' }], [{ id: 'no-such', outcome: 'taken' }], [{ id: 5, outcome: 'taken' }]]) {
      await office.ask('1', 'pc-1', { done, have: done });
    }
    await office.ask('2', 'pc-1', { done: [{ id: letter.id, outcome: 'taken' }] });
    assert.deepEqual(outcomes, []);
    assert.equal((await office.ask('1', 'pc-1')).length, 1);
  });

  test('a request that waits is answered the moment a letter comes, or with nothing when its time is up', async () => {
    const { office } = post();
    const began = Date.now();
    assert.deepEqual(await office.ask('1', 'pc-1', { wait: true }), []);
    assert.ok(Date.now() - began >= 50, 'it was held');

    const waiting = office.ask('1', 'pc-1', { wait: true });
    const letter = office.send('1', 'pc-1', written('Сразу'))!;
    assert.deepEqual(await waiting, [{ id: letter.id, agent: SHOP, text: 'Сразу' }]);

    // with a letter it does not have, it is not held at all; with one it has, it is
    assert.equal((await office.ask('1', 'pc-1', { wait: true })).length, 1);
    const held = office.ask('1', 'pc-1', { wait: true, have: [letter.id] });
    const other = office.send('1', 'pc-2', written('Другому компьютеру'));
    assert.equal(await Promise.race([held, settle(30).then(() => 'held')]), 'held', 'a letter for another computer does not answer it');
    assert.deepEqual(await held, []);
    assert.equal((await office.ask('1', 'pc-2')).length, 1);
    assert.ok(other);
  });

  test('one request waits for a computer: an older one is answered with nothing, and stopping answers them all', async () => {
    const { office } = post({ holdMs: 60e3 });
    const older = office.ask('1', 'pc-1', { wait: true });
    const newer = office.ask('1', 'pc-1', { wait: true });
    assert.deepEqual(await older, []);
    const letter = office.send('1', 'pc-1', written('Новому'))!;
    assert.deepEqual((await newer).map(one => one.id), [letter.id]);
    const last = office.ask('1', 'pc-1', { wait: true, have: [letter.id] });
    office.stop();
    assert.deepEqual(await last, []);
  });

  test('a letter whose computer says nothing of it for too long is lost, and its writer is told', () => {
    const { office, outcomes, pass } = post();
    office.send('1', 'pc-1', written('Первое'));
    pass(600);
    office.send('1', 'pc-1', written('Второе'));
    office.sweep(1e12 + 999);
    assert.deepEqual(outcomes, []);
    office.sweep(1e12 + 1000);
    assert.deepEqual(outcomes, [['1', 'Первое', 'lost']]);
    office.sweep(1e12 + 1600);
    assert.deepEqual(outcomes, [['1', 'Первое', 'lost'], ['1', 'Второе', 'lost']]);
    office.sweep(1e12 + 9000);
    assert.equal(outcomes.length, 2, 'said once');
  });

  test('so many letters of one person may be on their way; a person who is gone has none, and nobody is told', async () => {
    const { office, outcomes } = post();
    const sent = Array.from({ length: 13 }, (_, index) => office.send('1', 'pc-1', written(`№${index}`)));
    assert.equal(sent.filter(Boolean).length, 12);
    assert.equal(sent[12], null);
    assert.ok(office.send('2', 'pc-1', written('Чужое')), "another person's letters are counted apart");
    await office.ask('1', 'pc-1', { done: [{ id: sent[0]!.id, outcome: 'taken' }] });
    assert.ok(office.send('1', 'pc-1', written('Теперь можно')));
    office.forget('1');
    assert.deepEqual(await office.ask('1', 'pc-1'), []);
    office.sweep(1e13);
    assert.deepEqual(outcomes.map(([userId]) => userId).filter(userId => userId === '1').length, 1, 'only the one that was taken');
  });
});

describe('what the bot remembers its messages to be about', () => {
  test('the newest messages of every person, each of them their own', t => {
    const threads = new Threads(tempDir(t), { perPerson: 3 });
    threads.note('1', 10, SHOP);
    threads.note('1', 11, BLOG);
    threads.note('2', 10, BLOG);
    assert.deepEqual([threads.agentOf('1', 10), threads.agentOf('1', 11), threads.agentOf('2', 10), threads.agentOf('2', 11), threads.agentOf('3', 10)], [SHOP, BLOG, BLOG, null, null]);
    threads.note('1', 12, SHOP);
    threads.note('1', 13, SHOP);
    assert.equal(threads.agentOf('1', 10), null, 'the oldest goes when there are too many');
    assert.equal(threads.agentOf('1', 11), BLOG);
    for (const [messageId, agentId] of [[1.5, SHOP], ['12', SHOP], [null, SHOP], [14, ''], [14, null], [14, 5]]) threads.note('1', messageId as never, agentId as never);
    assert.equal(threads.agentOf('1', 14), null, 'what is no message, or no agent, is not remembered');
    threads.forget('1');
    assert.equal(threads.agentOf('1', 13), null);
    assert.equal(threads.agentOf('2', 10), BLOG);
  });

  test('it is kept over a restart of the relay, and a file that cannot be read is no reason to stop', t => {
    const dir = tempDir(t);
    const threads = new Threads(dir);
    threads.note('1', 10, SHOP);
    threads.note('1', 11, BLOG);
    threads.flush();
    const again = new Threads(dir);
    assert.deepEqual([again.agentOf('1', 10), again.agentOf('1', 11)], [SHOP, BLOG]);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'threads.json'), 'utf8'), /shop|Привет/, 'names of messages and sessions, nothing of what they said');

    for (const junk of ['{ broken', '[]', 'null', '{"1":"x"}', '{"x":[[1,"a"]]}', `{"1":[[1.5,"a"],["2","a"],[3,""],[4,5],"x",[5,"${'y'.repeat(200)}"],[6,"${SHOP}"]]}`]) {
      fs.writeFileSync(path.join(dir, 'threads.json'), junk);
      const read = new Threads(dir);
      assert.equal(read.agentOf('1', 10), null, junk);
      assert.equal(read.agentOf('1', 6), junk.includes(SHOP) ? SHOP : null, 'what of it is whole is kept');
      for (const id of [1.5, 3, 4, 5]) assert.equal(read.agentOf('1', id), null, junk);
    }
  });
});

describe('where an agent is', () => {
  // (less than a whole sheet: the five things these tests are about)
  const fact = (id: string, more: Partial<Fact> = {}) => ({ id, role: 'main', project: 'shop', takesLetters: true, ...more } as Fact);

  test('the computer whose report shows it, whether that computer reports now, and whether it takes letters', () => {
    const hub = new Hub(LIMITS);
    const now = 1e12;
    hub.accept('1', 'pc-1', [fact(SHOP)], now, { letters: true });
    hub.accept('1', 'pc-2', [fact(BLOG)], now, {});
    hub.accept('2', 'pc-9', [fact(SHOP)], now, { letters: true });
    assert.deepEqual(hub.computerOf('1', SHOP, now), { machine: 'pc-1', online: true, letters: true, fact: fact(SHOP) });
    assert.deepEqual(hub.computerOf('1', BLOG, now), { machine: 'pc-2', online: true, letters: false, fact: fact(BLOG) });
    assert.equal(hub.computerOf('1', 'no-such', now), null);
    assert.equal(hub.computerOf('3', SHOP, now), null);
    assert.equal(hub.computerOf('1', SHOP, now + LIMITS.offlineMs + 1)!.online, false);
    assert.equal(hub.takesLetters('1', now), true);
    assert.equal(hub.takesLetters('1', now + LIMITS.offlineMs + 1), false, 'a computer that has fallen silent takes none');
    assert.equal(hub.takesLetters('3', now), false);
    for (const said of ['yes', 1, null, undefined, {}]) {
      hub.accept('4', 'pc-1', [fact(SHOP)], now, { letters: said as never });
      assert.equal(hub.takesLetters('4', now), false, `only a plain yes is a yes: ${JSON.stringify(said)}`);
    }
  });

  test('a computer that came back under a new name: the agent is where the newest report shows it', () => {
    const hub = new Hub(LIMITS);
    hub.accept('1', 'old-name', [fact(SHOP)], 1e12, { letters: false });
    hub.accept('1', 'new-name', [fact(SHOP)], 1e12 + 1000, { letters: true });
    assert.equal(hub.computerOf('1', SHOP, 1e12 + 2000)!.machine, 'new-name');
    hub.accept('1', 'old-name', [], 1e12 + 3000, {});
    assert.equal(hub.computerOf('1', SHOP, 1e12 + 4000)!.machine, 'new-name');
  });
});

describe('what a collector may say of letters', () => {
  // (what a collector sends: whatever it likes, so the fixture is no sheet)
  const sheet = (more: Record<string, unknown>) => ({ id: SHOP, role: 'main', phase: 'done', ended: 'completed', lastEventAt: 1e12, ...more });
  const clean = (more: Record<string, unknown>) => cleanFacts([sheet(more)], 0)![0];

  test('that an agent takes letters is a plain yes or it is no; of a helper it is no', () => {
    assert.equal(clean({ takesLetters: true }).takesLetters, true);
    for (const said of [undefined, null, 'yes', 1, {}, []]) assert.equal(clean({ takesLetters: said }).takesLetters, false, JSON.stringify(said));
    assert.equal(clean({ role: 'sub', parentId: SHOP, takesLetters: true }).takesLetters, false);
  });

  test('an answer is the answer to a letter, of an agent whose turn ran to its end: on any other sheet it is dropped', () => {
    assert.deepEqual([clean({ letter: 'letter-77', answer: 'Готово.' }).letter, clean({ letter: 'letter-77', answer: 'Готово.' }).answer], ['letter-77', 'Готово.']);
    assert.equal(clean({ answer: 'Готово.' }).answer, null, 'no letter, no answer');
    assert.equal(clean({ letter: 'letter-77', answer: 'Готово.', ended: 'interrupted' }).answer, null);
    assert.equal(clean({ letter: 'letter-77', answer: 'Готово.', phase: 'thinking', ended: null }).answer, null);
    assert.equal(clean({ letter: 'letter-77', answer: 'Готово.', phase: 'thinking', ended: null }).letter, 'letter-77', 'a turn that runs still began with it');
    const helper = clean({ role: 'sub', parentId: SHOP, letter: 'letter-77', answer: 'Готово.' });
    assert.deepEqual([helper.letter, helper.answer], [null, null]);
    for (const name of [5, null, '', 'abc', 'a b c d', '../x', 'x'.repeat(41), { id: 'letter-77' }]) assert.equal(clean({ letter: name, answer: 'Готово.' }).letter, null, JSON.stringify(name));
    for (const none of [undefined, null, '', '   \n ', 5, ['Готово'], { text: 'Готово' }]) assert.equal(clean({ letter: 'letter-77', answer: none }).answer, null, JSON.stringify(none));
  });

  test('an answer keeps its paragraphs and the indents of its code; what is not there to be read is taken out', () => {
    const turned = String.fromCharCode(0x202e);
    const bell = String.fromCharCode(7);
    const answer = clean({ letter: 'letter-77', answer: `  Готово.  \r\n\r\n\r\n\r\n\tif (x) {\r\n\t\treturn${bell}1;\n\t}\n\n${turned}конец   ` }).answer;
    assert.equal(answer, 'Готово.\n\n\tif (x) {\n\t\treturn 1;\n\t}\n\nконец');
    assert.equal(clean({ letter: 'letter-77', answer: 'я'.repeat(9000) }).answer!.length, 6000);
    assert.equal(clean({ letter: 'letter-77', answer: `${'я'.repeat(5999)}😀` }).answer!.length, 5999, 'not in the middle of a character');
  });
});

describe('the news an agent makes', () => {
  let town: Awaited<ReturnType<typeof loadTown>>;
  before(async () => { town = await loadTown(); });
  const T0 = 1800000000000;
  const sheet = (more?: Partial<Fact>) => ({
    id: SHOP, role: 'main', parentId: null, title: null, agentType: null, finished: false, project: 'shop', branch: 'main', model: 'claude-fable-5-2', entrypoint: 'cli',
    phase: 'thinking', ended: null, endId: null, error: null, limit: null, activity: null, pending: [], apiRetry: null, lastEventAt: T0, turnStartedAt: T0, recent: [],
    turn: { calls: 0, failed: 0, files: 0 }, report: null, takesLetters: false, letter: null, answer: null, ...more,
  } as Fact);
  const done = (at: number, more?: Partial<Fact>) => sheet({ phase: 'done', ended: 'completed', endId: `end-${at}`, lastEventAt: at, ...more });
  const notifier = () => createNotifier({ ...town, minTurnMs: 30e3 });

  test('an answer to a letter is told whole, however short the turn was and whoever is watching: it was asked for', () => {
    for (const watched of [false, true]) {
      const news = notifier();
      assert.deepEqual(news.review('1', [sheet({ letter: 'letter-77', takesLetters: true })], T0 + 500, { watched }), []);
      const told = news.review('1', [done(T0 + 2000, { letter: 'letter-77', answer: 'Все тесты зелёные.\n\nПодробности ниже.', takesLetters: true })], T0 + 2500, { watched });
      assert.deepEqual(told, [{ text: '💬 shop:\nВсе тесты зелёные.\n\nПодробности ниже.', agent: SHOP, reply: true, direct: true }], `watched: ${watched}`);
      assert.deepEqual(news.review('1', [done(T0 + 2000, { letter: 'letter-77', answer: 'Все тесты зелёные.\n\nПодробности ниже.', takesLetters: true })], T0 + 9000, { watched }), [], 'said once');
    }
  });

  test('a turn that answered a letter with no words says that much', () => {
    const news = notifier();
    news.review('1', [sheet({ letter: 'letter-77' })], T0 + 500, { watched: false });
    assert.deepEqual(news.review('1', [done(T0 + 2000, { letter: 'letter-77' })], T0 + 2500, { watched: false }).map(one => one.text), ['💬 shop:\nХод закончен, текста в ответе нет.']);
  });

  test('a turn the person began at the computer is news as before, and says which agent it is about', () => {
    const news = notifier();
    news.review('1', [sheet()], T0 + 500, { watched: false });
    assert.deepEqual(news.review('1', [done(T0 + 2000)], T0 + 2500, { watched: false }), [], 'a short turn ends without a message');
    news.review('1', [sheet({ turnStartedAt: T0 + 60e3, lastEventAt: T0 + 60e3 })], T0 + 61e3, { watched: false });
    const told = news.review('1', [done(T0 + 200e3, { turnStartedAt: T0 + 60e3, takesLetters: true })], T0 + 201e3, { watched: false });
    assert.equal(told.length, 1);
    assert.match(told[0].text!, /^✅ shop: ход закончен/);
    assert.deepEqual([told[0].agent, told[0].reply, told[0].direct], [SHOP, true, false]);
  });

  test('a letter whose turn broke off: the person is told of the error, as of any other', () => {
    const news = notifier();
    news.review('1', [sheet({ letter: 'letter-77' })], T0 + 500, { watched: false });
    const told = news.review('1', [sheet({ phase: 'done', ended: 'error', endId: 'end-x', error: 'api_error', lastEventAt: T0 + 2000, letter: 'letter-77' })], T0 + 2500, { watched: false });
    assert.equal(told.length, 1);
    assert.match(told[0].text!, /^⚠️ shop: ход прерван ошибкой API/);
    assert.deepEqual([told[0].agent, told[0].direct], [SHOP, false]);
  });
});

describe('a long text as messages', () => {
  test('it is cut between paragraphs where it can be, and nothing of it is lost', () => {
    const text = Array.from({ length: 30 }, (_, index) => `Абзац ${index}: ${'слово '.repeat(40).trim()}.`).join('\n\n');
    const parts = partsOf(text, 1000);
    assert.ok(parts.length > 5);
    assert.ok(parts.every(part => part.length <= 1000 && /^Абзац \d+:/.test(part) && part.endsWith('.')), 'every part is whole paragraphs');
    assert.equal(parts.join('\n\n'), text);
    assert.deepEqual(partsOf('Коротко.'), ['Коротко.']);
    assert.deepEqual(partsOf(''), ['']);
    assert.deepEqual(partsOf('раз два три четыре', 8), ['раз два', 'три', 'четыре']);
    assert.deepEqual(partsOf('x'.repeat(25), 10), ['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx'], 'a word longer than a message is cut where it must be');
    assert.deepEqual(partsOf(`${'x'.repeat(9)}😀y`, 10), ['xxxxxxxxx', '😀y'], 'never between the two halves of one character');
    assert.ok(partsOf('я'.repeat(9000)).every(part => part.length <= 3800));
  });
});

describe('the bot takes letters', () => {
  /**
   * A bot with a post and a memory of its messages; one person (777) has started it. `sent` are
   * the messages it sent, each with the id Telegram gave it.
   */
  function office(t: test.TestContext, { withPost = true, admit = () => 'ok', outcomes = [] }: { withPost?: boolean; admit?: (userId: string) => 'ok' | 'closed' | 'full'; outcomes?: Array<Error | null> } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-post-'));
    const store = new Store(dir);
    const hub = new Hub(LIMITS);
    const threads = new Threads(dir);
    const calls: Array<{ method: string; params: Params }> = [];
    /** the messages Telegram took, each with the id it gave */
    const taken: Taken[] = [];
    /** what the first sendMessage requests end with, in order: an Error, or null for a message that is taken */
    const pending = [...outcomes];
    /** how many messages Telegram has given an id to */
    let numbered = 0;
    const api = async (method: string, params?: object) => {
      if (method === 'getUpdates') {
        await settle(2);
        return [];
      }
      calls.push({ method, params } as { method: string; params: Params });
      if (method === 'sendMessage') {
        const failure = pending.shift();
        if (failure) throw failure;
        const id = 101 + numbered++;
        // A message is among those taken once the bot has heard so: a test that sees it there may
        // go on at once (answer it, say), and the bot has by then noted what the message was about.
        setImmediate(() => taken.push({ id, ...params } as Taken));
        return { message_id: id };
      }
      return method === 'getMe' ? { username: 'test_bot' } : true;
    };
    let bot: ReturnType<typeof createBot> | null = null;
    const post = (withPost ? createPost({ outcome: (userId, letter, outcome) => bot!.settled(userId, letter, outcome) }) : null)!;
    bot = createBot({
      api, config: { publicUrl: 'https://agents.example.com', miniAppReady: true }, store, codes: createCodes(store.secret()), hub, admit,
      forget: () => {}, statusOf: () => 'правит файл', dayLines: () => null, post, threads: withPost ? threads : null, pace: PACE,
    });
    t.after(async () => {
      bot.stop();
      // (what the bot was in the middle of sending is let through first: it notes which message was
      // about which agent, and that note is to be written while its folder is still there)
      await bot.idle();
      if (post) post.stop();
      store.flush();
      threads.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    store.ensure('777', Date.now());
    store.update('777', { started: true });
    const sent = () => [...taken];
    const texts = () => sent().map(message => message.text);
    /** What a person does reaches the bot; resolves when the bot has sent, or given up, all it had to say. */
    const handed = async (update: Update) => {
      await bot.handle(update);
      await bot.idle();
    };
    return {
      bot, store, hub, post, threads, calls, sent, texts, handed,
      /** The person's computer reports its agents. */
      report(agents: Fact[], { machine = 'pc-1', letters = true, at = Date.now(), userId = '777' } = {}) {
        hub.accept(userId, machine, agents, at, { letters });
      },
      say: (text: string, { replyTo, from = 777, chat = { id: from, type: 'private' } }: { replyTo?: number; from?: number; chat?: Chat } = {}) => handed({
        update_id: 1, message: { message_id: 5000, from: { id: from }, chat, text, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) },
      }),
      press: (data: string, { from = 777, chat = { id: from, type: 'private' } }: { from?: number; chat?: Chat } = {}) => handed({ update_id: 1, callback_query: { id: 'q-1', from: { id: from }, data, message: { message_id: 1, chat } } }),
      /** The letters that wait for a computer of the person. */
      letters: (machine = 'pc-1', userId = '777') => post.ask(userId, machine, {}),
      alerts: () => calls.filter(call => call.method === 'answerCallbackQuery').map(call => call.params),
    };
  }
  // (less than a whole sheet: what the bot reads of an agent)
  const agent = (id = SHOP, more: Partial<Fact> = {}) => ({ id, role: 'main', project: 'shop', branch: 'main', takesLetters: true, ...more } as Fact);
  const REPLY = { text: '✍ Ответить', callback_data: `re:${SHOP}` };

  test('an answer to a message about an agent is a letter to that agent: handed to its computer, and its outcome told', async t => {
    const { bot, report, say, sent, texts, letters } = office(t);
    report([agent()]);
    bot.notify('777', { text: '✅ shop: ход закончен', agent: SHOP, reply: true } as News);
    await until(() => sent().length === 1, 'the notification');
    assert.deepEqual(sent()[0].reply_markup!.inline_keyboard[0], [REPLY], 'the button that answers the agent, above the one that opens the town');
    assert.equal(sent()[0].reply_markup!.inline_keyboard.length, 2);

    await say('  А что с тестами?\nИ с <b>вёрсткой</b>?  ', { replyTo: 101 });
    const [letter] = await letters();
    assert.deepEqual({ agent: letter.agent, text: letter.text }, { agent: SHOP, text: 'А что с тестами?\nИ с <b>вёрсткой</b>?' });
    assert.equal(sent().length, 1, 'nothing is said until the computer says what became of the letter');

    bot.settled('777', { name: 'shop', agent: SHOP } as Letter, 'taken');
    await until(() => sent().length === 2, 'the outcome');
    assert.equal(texts()[1], '✉️ shop: сообщение получено.');
    // (an answer to that message is another letter to the same agent)
    await say('И ещё одно', { replyTo: 102 });
    assert.deepEqual((await letters()).map(one => one.text), ['А что с тестами?\nИ с <b>вёрсткой</b>?', 'И ещё одно']);
  });

  test('what became of a letter is told in words, by the outcome', async t => {
    const { bot, sent, texts } = office(t);
    const letter = { name: 'shop & <co>', agent: SHOP } as Letter;
    for (const outcome of ['taken', 'waiting', 'nobody', 'expired', 'lost'] as const) bot.settled('777', letter, outcome);
    await until(() => sent().length === 5, 'five messages');
    assert.deepEqual(texts(), [
      '✉️ shop &amp; &lt;co&gt;: сообщение получено.',
      '⏳ shop &amp; &lt;co&gt; сейчас занят: получит сообщение, как только закончит ход.',
      '⚠️ shop &amp; &lt;co&gt;: сообщение не передано — его сессия закрыта. Откройте её на компьютере и напишите ещё раз.',
      '⚠️ shop &amp; &lt;co&gt;: сообщение не передано — агент не освободился за час.',
      '⚠️ shop &amp; &lt;co&gt;: сообщение не передано — компьютер перестал отвечать.',
    ]);
  });

  test('the button under a message asks for the letter; the answer to that question is it', async t => {
    const { report, press, say, sent, letters, alerts } = office(t);
    report([agent(SHOP, { project: 'shop <b>' })]);
    await press(`re:${SHOP}`);
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].text, 'Напишите сообщение для <b>shop &lt;b&gt;</b> ответом на это.');
    assert.equal(sent()[0].reply_markup!.force_reply, true);
    assert.deepEqual(alerts(), [{ callback_query_id: 'q-1' }], 'the button stops waiting');
    await say('Запусти тесты', { replyTo: 101 });
    assert.deepEqual((await letters()).map(one => [one.agent, one.text]), [[SHOP, 'Запусти тесты']]);

    await press('re:no-such-session');
    assert.equal(sent().length, 2);
    assert.equal(sent()[1].text, 'Этой сессии уже нет в городке.', 'said as a message: what is shown in answer to a press cannot be said again later');
    assert.deepEqual(alerts()[1], { callback_query_id: 'q-1' });
  });

  test('what the bot has to say of a letter reaches the person although Telegram could not be reached when it was said', async t => {
    const noAnswer = () => new Error('sendMessage: UND_ERR_CONNECT_TIMEOUT');
    const { bot, report, say, press, sent, texts, calls, letters } = office(t, { outcomes: [null, noAnswer(), noAnswer(), null, noAnswer(), null, noAnswer(), null] });
    const errors = t.mock.method(console, 'error', () => {});
    report([agent()], { letters: false });
    bot.notify('777', { text: '✅ shop: ход закончен', agent: SHOP } as News);
    await until(() => sent().length === 1, 'the notification');

    // the letters are not turned on: said at the third attempt, and not lost with the first
    await say('А что с тестами?', { replyTo: 101 });
    assert.match(texts().at(-1)!, /^На том компьютере сообщения агентам не включены\. Они включаются на компьютере/);
    assert.equal(calls.filter(call => call.method === 'sendMessage').length, 4);

    // a press: the question it brings, and what there is to say of a session that is gone
    report([agent()]);
    await press(`re:${SHOP}`);
    assert.equal(texts().at(-1), 'Напишите сообщение для <b>shop</b> ответом на это.');
    await press('re:no-such-session');
    assert.equal(texts().at(-1), 'Этой сессии уже нет в городке.');

    // what came late is still a message about its agent: an answer to it is a letter to that agent
    await say('Запусти их', { replyTo: 102 });
    await say('И линтер', { replyTo: 103 });
    assert.deepEqual((await letters()).map(one => [one.agent, one.text]), [[SHOP, 'Запусти их'], [SHOP, 'И линтер']]);
    // (what the bot says when it gives a message up: relay/outbox.ts)
    assert.deepEqual(errors.mock.calls.map(call => call.arguments.join(' ')).filter(line => /сообщение не отправлено/.test(line)), [], 'nothing was given up');
  });

  test('a letter that does not say whom it is for is never guessed: the person is asked, and their choice sends it', async t => {
    const { report, say, press, sent, letters, alerts } = office(t);
    report([agent(SHOP), agent(BLOG, { project: 'blog' })]);
    await say('Сделай красиво');
    assert.deepEqual(await letters(), [], 'not even with one agent to choose from would it be sent by itself');
    assert.equal(sent()[0].text, 'Кому передать это сообщение?');
    assert.deepEqual(sent()[0].reply_markup!.inline_keyboard, [[{ text: 'shop', callback_data: `to:${SHOP}` }], [{ text: 'blog', callback_data: `to:${BLOG}` }]]);

    await press(`to:${BLOG}`);
    assert.deepEqual((await letters()).map(one => [one.agent, one.text]), [[BLOG, 'Сделай красиво']]);
    await press(`to:${SHOP}`);
    assert.deepEqual((await letters()).length, 1, 'a letter is sent once');
    assert.equal(sent().at(-1)!.text, 'Этого сообщения я уже не помню: напишите его ещё раз.');
    assert.deepEqual(alerts().at(-1), { callback_query_id: 'q-1' });

    // an answer to a message the bot no longer remembers is asked about likewise
    await say('А это кому?', { replyTo: 9999 });
    assert.equal(sent().at(-1)!.text, 'Не помню, о каком агенте было то сообщение. Кому передать ваше?');
    await press(`to:${SHOP}`);
    assert.deepEqual((await letters()).map(one => one.text), ['Сделай красиво', 'А это кому?']);
  });

  test('with one agent to write to, the person is still asked', async t => {
    const { report, say, sent, letters } = office(t);
    report([agent()]);
    await say('Привет');
    assert.deepEqual(await letters(), []);
    assert.deepEqual(sent()[0].reply_markup!.inline_keyboard, [[{ text: 'shop', callback_data: `to:${SHOP}` }]]);
  });

  test('sessions of one project are told apart by their branch, or else by the beginning of their id', async t => {
    const { report, say, sent } = office(t);
    report([agent(SHOP, { branch: 'feature/login' }), agent(BLOG, { branch: null }), agent('cccccccc-1', { project: 'solo' }), agent('helper', { role: 'sub' }), agent('deaf', { takesLetters: false })]);
    await say('/agents');
    assert.equal(sent()[0].text, 'Кому написать?');
    assert.deepEqual(sent()[0].reply_markup!.inline_keyboard.map(([button]) => [button.text, button.callback_data]), [
      ['shop · feature/login', `re:${SHOP}`], ['shop · ffff', `re:${BLOG}`], ['solo', 're:cccccccc-1'],
    ], 'helpers and sessions that take no letters are not offered');
  });

  test('two sessions of one project on one branch: each is called by its title wherever the bot names it', async t => {
    const { bot, report, say, press, sent, texts, letters } = office(t);
    const catalog = { title: 'Корзина V3', branch: 'feat/catalog-v2' };
    const handover = { title: 'Проверка оплаты for_backend', branch: 'feat/catalog-v2' };
    report([agent(SHOP, catalog), agent(BLOG, handover)]);

    // whom to write to: the buttons say which session is which
    await say('/agents');
    assert.deepEqual(sent()[0].reply_markup!.inline_keyboard.map(([button]) => [button.text, button.callback_data]), [
      ['shop · Корзина V3', `re:${SHOP}`], ['shop · Проверка оплаты for_backend', `re:${BLOG}`],
    ]);
    // the question a button brings, the line of /status, and what became of the letter: the same name
    await press(`re:${BLOG}`);
    assert.equal(texts().at(-1), 'Напишите сообщение для <b>shop · Проверка оплаты for_backend</b> ответом на это.');
    await say('Что дальше?', { replyTo: sent().at(-1)!.id });
    const [letter] = await letters();
    assert.equal(letter.agent, BLOG);
    bot.settled('777', { name: 'shop · Проверка оплаты for_backend', agent: BLOG } as Letter, 'taken');
    await until(() => texts().at(-1)!.startsWith('✉️'), 'the outcome');
    assert.equal(texts().at(-1), '✉️ shop · Проверка оплаты for_backend: сообщение получено.');
    await say('/status');
    assert.match(texts().at(-1)!, /• <b>shop · Корзина V3<\/b> — /);
    assert.match(texts().at(-1)!, /• <b>shop · Проверка оплаты for_backend<\/b> — /);

    // one of the two is closed and gone from the town: the other is the project again
    report([agent(SHOP, catalog)]);
    await press(`re:${SHOP}`);
    assert.equal(texts().at(-1), 'Напишите сообщение для <b>shop</b> ответом на это.');
  });

  test('a letter that cannot be handed over is refused in words that say why', async t => {
    const { report, say, bot, sent, texts, letters, post } = office(t);
    const now = Date.now();
    const about = async (id: string, text = 'Письмо') => {
      const before = sent().length;
      bot.notify('777', { text: `новость о ${id}`, agent: id } as News);
      await until(() => sent().length === before + 1, 'the notification');
      await say(text, { replyTo: sent().at(-1)!.id });
      return texts().at(-1);
    };
    // (each in a project of its own: how sessions of one project are told apart is another test's matter)
    report([agent(SHOP)], { machine: 'pc-on' });
    report([agent(BLOG, { project: 'blog' })], { machine: 'pc-deaf', letters: false });
    report([agent('silent-1', { project: 'quiet' })], { machine: 'pc-silent', at: now - 60e3 });
    report([agent('closed-1', { project: 'done', takesLetters: false })], { machine: 'pc-on-2' });

    assert.equal(await about('gone-long-ago'), 'Этой сессии уже нет в городке: сообщение не передано.');
    assert.equal(await about('silent-1'), 'Компьютер, на котором работает quiet, не на связи: сообщение не передано.');
    assert.match((await about(BLOG))!,/^На том компьютере сообщения агентам не включены\. Они включаются на компьютере, в настройках городка/);
    assert.equal(await about('closed-1'), 'done сейчас не принимает сообщения: его сессия закрыта или ещё не закончила ни одного хода с тех пор, как сообщения включили. Напишите ей на компьютере или откройте её заново.');
    assert.equal(await about(SHOP, 'я'.repeat(3501)), 'Слишком длинно: агенту можно передать до 3500 знаков за раз.');
    assert.deepEqual(await letters('pc-on'), [], 'none of them went anywhere');
    for (const machine of ['pc-deaf', 'pc-silent', 'pc-on-2']) assert.deepEqual(await letters(machine), [], machine);

    for (let index = 0; index < 12; index++) post!.send('777', 'pc-on', { agent: SHOP, name: 'shop', text: `№${index}` });
    assert.equal(await about(SHOP), 'Подождите: предыдущие сообщения ещё не переданы.');
    assert.equal((await letters('pc-on')).length, 12);
  });

  test('with nobody to write to, the person is told why', async t => {
    const { report, say, texts } = office(t);
    await say('Привет');
    assert.equal(texts().at(-1), 'Компьютер ещё не подключён. Команда для подключения: /code');
    report([agent()], { at: Date.now() - 60e3 });
    await say('Привет');
    assert.equal(texts().at(-1), 'Компьютер сейчас не на связи: написать агентам нельзя.');
    report([agent()], { letters: false });
    await say('/agents');
    assert.match(texts().at(-1)!, /^Сообщения агентам не включены\. Они включаются на компьютере, в настройках городка: шестерёнка → Telegram → «Сообщения агентам»\.$/);
    report([agent(SHOP, { takesLetters: false })]);
    await say('Привет');
    assert.equal(texts().at(-1), 'Сейчас написать некому: нет открытых сессий, которые принимают сообщения. Сессия, открытая до того, как сообщения были включены, начинает принимать их, когда закончит очередной ход.');
  });

  test("a person's letters go to their own agents only", async t => {
    const { bot, report, say, press, sent, letters, store } = office(t);
    store.ensure('888', Date.now());
    store.update('888', { started: true });
    report([agent()]);
    bot.notify('777', { text: 'о shop', agent: SHOP, reply: true } as News);
    await until(() => sent().length === 1, 'the notification');
    // somebody else answers a message with the same number, and presses a button that names the session
    await say('Чужое письмо', { replyTo: 101, from: 888 });
    await press(`re:${SHOP}`, { from: 888 });
    await press(`to:${SHOP}`, { from: 888 });
    assert.deepEqual(await letters(), []);
    assert.deepEqual(await letters('pc-1', '888'), []);
    assert.equal(sent().filter(message => message.chat_id === '888').at(0)!.text,'Компьютер ещё не подключён. Команда для подключения: /code');
  });

  test('only words are letters, only private chats are listened to, and a closed bot takes none', async t => {
    const { bot, report, say, press, sent, letters, handed } = office(t);
    report([agent()]);
    bot.notify('777', { text: 'о shop', agent: SHOP, reply: true } as News);
    await until(() => sent().length === 1, 'the notification');
    const photo = (more: Partial<Message>) => handed({ update_id: 1, message: { message_id: 6000, from: { id: 777 }, chat: { id: 777, type: 'private' }, photo: [{}], ...more } });
    await photo({ reply_to_message: { message_id: 101 } });
    assert.equal(sent().at(-1)!.text, 'Агентам можно писать только текстом.');
    await photo({});
    await photo({ reply_to_message: { message_id: 4040 } });
    assert.equal(sent().length, 2, 'a picture that answers nothing about an agent is not the bot\'s to answer');

    await say('В группе', { replyTo: 101, chat: { id: -5, type: 'group' } });
    await press(`re:${SHOP}`, { chat: { id: -5, type: 'supergroup' } });
    assert.equal(sent().length, 2);
    assert.deepEqual(await letters(), []);

    const closed = office(t, { admit: () => 'closed' });
    closed.report([agent()]);
    await closed.say('Привет');
    await closed.press(`re:${SHOP}`);
    assert.deepEqual(closed.texts(), ['Этот бот закрытый: его владелец пускает только своих.', 'Этот бот закрытый: его владелец пускает только своих.']);
    assert.deepEqual(await closed.letters(), []);
  });

  test('an answer of an agent is for whoever wrote to it, wanted or not; a notification is for those who want them', async t => {
    const { bot, store, sent, texts } = office(t);
    store.update('777', { notify: false });
    bot.notify('777', { text: '✅ shop: ход закончен', agent: SHOP, reply: true, direct: false });
    bot.notify('777', { text: '💬 shop:\nВот ответ.', agent: SHOP, reply: true, direct: true });
    bot.settled('777', { name: 'shop', agent: SHOP } as Letter, 'taken');
    await until(() => sent().length === 2, 'the two that are answers');
    await settle(40);
    assert.deepEqual(texts(), ['💬 shop:\nВот ответ.', '✉️ shop: сообщение получено.']);
    // and answers are not counted as notifications: an hour of talk does not use the notifications up
    for (let index = 0; index < 40; index++) bot.notify('777', { text: `ответ ${index}`, agent: SHOP, direct: true } as News);
    await until(() => sent().length === 42, 'forty answers more');
  });

  test('a long answer goes as several messages: the buttons under the last, and an answer to any of them is a letter', async t => {
    const { bot, report, say, sent, letters } = office(t);
    report([agent()]);
    const text = `💬 shop:\n${Array.from({ length: 12 }, (_, index) => `Абзац ${index}. ${'слово '.repeat(120)}`).join('\n\n')}`;
    bot.notify('777', { text, agent: SHOP, reply: true, direct: true });
    await until(() => sent().length === 3, 'three parts');
    assert.ok(sent().every(message => message.text.length <= 3800));
    assert.deepEqual(sent().map(message => Boolean(message.reply_markup)), [false, false, true]);
    assert.deepEqual(sent()[2].reply_markup!.inline_keyboard[0], [REPLY]);
    await say('На первую часть', { replyTo: 101 });
    await say('На последнюю', { replyTo: 103 });
    assert.deepEqual((await letters()).map(one => one.text), ['На первую часть', 'На последнюю']);
  });

  test('news of an agent that takes no letters has no button to answer it; one too long-named to fit a button has none either', async t => {
    const { bot, sent } = office(t);
    bot.notify('777', { text: 'без кнопки', agent: SHOP, reply: false } as News);
    bot.notify('777', { text: 'длинное имя', agent: 'x'.repeat(80), reply: true } as News);
    bot.notify('777', { text: 'весь город', agent: null, reply: false } as News);
    await until(() => sent().length === 3, 'three messages');
    for (const message of sent()) assert.deepEqual(message.reply_markup!.inline_keyboard.map(([button]) => button.text), ['🏙 Открыть городок'], message.text);
  });

  test('a bot that was given no post takes no letters: it answers as it always did', async t => {
    const { bot, report, say, press, sent, texts } = office(t, { withPost: false });
    report([agent()]);
    await say('Привет');
    assert.match(texts()[0], /^\/code — команда для подключения компьютера/);
    assert.doesNotMatch(texts()[0], /agents|Ответить/);
    await say('/agents');
    assert.equal(texts()[1], texts()[0]);
    bot.notify('777', { text: 'новость', agent: SHOP, reply: true } as News);
    await until(() => sent().length === 3, 'the notification');
    assert.deepEqual(sent()[2].reply_markup!.inline_keyboard.map(([button]) => button.text), ['🏙 Открыть городок']);
    await press(`re:${SHOP}`);
    assert.equal(sent().length, 3);
  });

  test('the help says how to write to an agent, and the bot offers the command', async t => {
    const { bot, say, texts, calls } = office(t);
    await say('/help');
    assert.match(texts()[0], /\/agents — написать агенту/);
    assert.match(texts()[0], /ответьте на моё сообщение о нём или нажмите под ним «Ответить»/);
    await bot.start();
    const commands = calls.find(call => call.method === 'setMyCommands')!.params.commands!.map(one => one.command);
    assert.ok(commands.includes('agents'));
  });
});
