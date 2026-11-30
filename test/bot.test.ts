// The Telegram bot of the relay, driven through a stand-in for the Bot API: no network involved.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createBot } from '../relay/bot.ts';
import { Store } from '../relay/store.ts';
import { Hub } from '../relay/hub.ts';
import { cleanDay } from '../relay/sanitize.ts';
import { createCodes } from '../relay/codes.ts';
import { createLocal } from '../relay/local.ts';
import type { News } from '../relay/notifier.ts';
import type { Activity, DayReport, Fact } from '../types/facts.ts';

// What the stand-in for the Bot API is handed, as far as these tests read it (a sendMessage), and what a poll brings.
type Params = { chat_id: string; text: string; parse_mode?: string; reply_markup?: { inline_keyboard: Array<Array<{ web_app?: { url: string } }>> } };
type Update = { update_id: number; message: { from: { id: number }; chat: { id: number; type: string }; text: string } };
/** console.error once t.mock.method has put a spy in its place */
type Spied = test.Mock<typeof console.error>;

const LIMITS = { offlineMs: 45e3, keepMs: 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 };

/** The waits of the real bot are seconds and minutes; here they are milliseconds. */
const PACE = { gapMs: 1, retryMs: [2, 4], keepMs: 60e3, pollRetryMs: 2, pollRetryMaxMs: 8 };

/** What the Bot API stand-in throws when no answer came (as relay/bot.ts telegramApi does): an error without a code. */
const noAnswer = () => new Error('sendMessage: ECONNRESET');
/** …and when Telegram answered with a refusal. */
const refusal = (code: number, extra = {}) => Object.assign(new Error(`sendMessage: refused with ${code}`), { code, ...extra });

const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Waits for something the bot does in its own time: until `happened` says so, however busy the
 * computer is (a pause of a fixed length is too short on a busy one, and a test fails for no fault).
 */
async function until(happened: () => boolean, what: string, ms = 5000) {
  for (const deadline = Date.now() + ms; !happened();) {
    assert.ok(Date.now() < deadline, `it did not happen in ${ms} ms: ${what}`);
    await settle(5);
  }
}

/**
 * A bot with its own empty data folder; `calls` records every Bot API request it makes.
 * @param options.refuse every sendMessage is refused with this code
 * @param options.outcomes what the first sendMessage requests end with, in order (null: accepted)
 * @param options.polls what the first requests for new messages end with, in order; later ones bring nothing
 * @param options.greetings what the first askings of the bot's own name (getMe) end with, in order; later ones are answered
 * @param options.local the tie to the computer the relay runs on (relay/local.ts), where there is one
 */
function setup(t: test.TestContext, { publicUrl = 'https://agents.example.com', admit = () => 'ok', refuse = null, outcomes = [], polls = [], greetings = [], local = null, pace = PACE }: { publicUrl?: string; admit?: (userId: string) => 'ok' | 'closed' | 'full'; refuse?: number | null; outcomes?: Array<Error | null>; polls?: Array<Update[] | Error>; greetings?: Error[]; local?: ReturnType<typeof createLocal> | null; pace?: typeof PACE } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-bot-'));
  const store = new Store(dir);
  const codes = createCodes(store.secret());
  const hub = new Hub(LIMITS);
  const calls: Array<{ method: string; params: Params }> = [];
  /** texts of the messages Telegram accepted */
  const delivered: string[] = [];
  const pending = [...outcomes];
  const polled = [...polls];
  const greeted = [...greetings];
  const api = async (method: string, params?: object) => {
    if (method === 'getUpdates') {
      await settle(2); // the real request waits for messages; this one must not spin
      const outcome = polled.shift();
      if (outcome instanceof Error) throw outcome;
      return outcome || [];
    }
    calls.push({ method, params } as { method: string; params: Params });
    if (method === 'getMe' && greeted.length) throw greeted.shift();
    if (method === 'sendMessage') {
      if (refuse) throw refusal(refuse);
      const failure = pending.shift();
      if (failure) throw failure;
      delivered.push((params as Params).text);
    }
    return method === 'getMe' ? { username: 'test_bot' } : {};
  };
  const config = { publicUrl, miniAppReady: publicUrl.startsWith('https://') };
  const forget = (userId: string) => {
    store.remove(userId);
    hub.forget(userId);
  };
  const dayLines = (day: DayReport | null) => (day && day.sessions.length
    ? { date: '22.11', total: 'ходов: 3', unlisted: day.rest.sessions, rows: day.sessions.map(row => ({ id: row.id, project: row.project, running: false, line: `ходов: ${row.turns}` })) }
    : null);
  const bot = createBot({ api, config, store, codes, hub, admit, forget, statusOf: () => 'правит файл: app.ts', dayLines, local, pace });
  t.after(() => {
    bot.stop();
    store.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** A person writes to the bot. Resolves when the bot has sent, or given up, all it had to say. */
  const say = async (text: string, from = 777, chat = { id: from, type: 'private' }, who = {}) => {
    await bot.handle({ update_id: 1, message: { from: { id: from, ...who }, chat, text } });
    await bot.idle();
  };
  const lastMessage = () => calls.filter(call => call.method === 'sendMessage').at(-1)!.params;
  /** A person who has started the bot, without the messages /start brings. */
  const started = (userId = '777') => {
    store.ensure(userId, Date.now());
    store.update(userId, { started: true });
  };
  return { bot, store, codes, hub, calls, delivered, say, lastMessage, started };
}

test('/start registers the person and sends a command that carries their own code', async t => {
  const { bot, store, codes, say, lastMessage } = setup(t);
  await say('/start');

  const { generation, ...person } = store.get('777')!;
  assert.deepEqual({ ...person, createdAt: 0 }, { notify: true, started: true, createdAt: 0 });
  const message = lastMessage();
  assert.equal(message.chat_id, '777');
  assert.equal(message.parse_mode, 'HTML');
  assert.deepEqual(message.reply_markup!.inline_keyboard[0][0].web_app, { url: 'https://agents.example.com' });

  const code = bot.pairing('777').code;
  assert.deepEqual(codes.read(code), { userId: '777', generation }, 'the code is of the generation the person is registered with');
  assert.ok(message.text.includes(`irm https://agents.example.com/collector.js | node - --code ${code}`));
  assert.ok(message.text.includes(`curl -fsSL https://agents.example.com/collector.js | node - --code ${code}`));
});

test('Start by the link of the computer the relay runs on: the sender becomes its person, and is told so instead of being handed a command', async t => {
  const local = createLocal({ botToken: '1:token-of-the-bot-tests' });
  const { store, say, lastMessage } = setup(t, { local });
  const word = local.word;

  // another word, or the word in another place of the message: the usual answer, and nobody is tied
  for (const text of ['/start another-word', `/start x ${word}`, `/help ${word}`, word]) {
    await say(text, 555);
    assert.doesNotMatch(lastMessage().text, /Этот компьютер теперь ваш/, text);
  }
  assert.match(lastMessage().text, /^\/code/, 'what is no command gets the list of commands');
  assert.deepEqual([local.word, local.take()], [word, null]);

  await say(`/start ${word}`, 777, { id: 777, type: 'private' }, { first_name: 'Анна', username: 'anna_k' });
  const message = lastMessage();
  assert.equal(message.chat_id, '777');
  assert.match(message.text, /<b>Этот компьютер теперь ваш:<\/b> его сборщик подключается сам/);
  assert.match(message.text, /Городок открывается кнопкой под этим сообщением\./);
  assert.doesNotMatch(message.text, /--code/);
  assert.deepEqual(message.reply_markup!.inline_keyboard[0][0].web_app, { url: 'https://agents.example.com' });
  assert.equal(store.get('777')!.started, true, 'the bot may write to them from now on');
  assert.deepEqual(local.take(), { id: '777', name: 'Анна', username: 'anna_k' });

  // the word is spent: sent again, by them or by anybody, it is a Start like any other
  await say(`/start ${word}`, 888);
  assert.match(lastMessage().text, /Как подключить компьютер/);
  assert.equal(local.take(), null);
});

test('Start by a link, at a relay that is tied to no computer, or closed to the sender: nobody becomes anything', async t => {
  const untied = setup(t);
  await untied.say('/start some-word');
  assert.match(untied.lastMessage().text, /Как подключить компьютер/);

  const local = createLocal({ botToken: '1:token-of-the-bot-tests' });
  const closed = setup(t, { local, admit: () => 'closed' });
  await closed.say(`/start ${local.word}`);
  assert.match(closed.lastMessage().text, /Этот бот закрытый/);
  assert.equal(local.take(), null);
});

test('starting: a Telegram that cannot be reached is asked again until it answers, and that is said once; then the bot receives messages', async t => {
  const logged: string[] = [];
  t.mock.method(console, 'error', (line: unknown) => logged.push(String(line)));
  t.mock.method(console, 'log', (line: unknown) => logged.push(String(line)));
  const { bot, calls } = setup(t, { greetings: [noAnswer(), noAnswer(), refusal(429, { retryAfter: 0.01 })], polls: [[{ update_id: 5, message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/help' } }]] });
  assert.equal(bot.state, 'starting');
  const starting = bot.start();
  await until(() => bot.state === 'retrying', 'the first asking failed');
  assert.equal(bot.username, null);
  const me = await starting;
  assert.deepEqual([me.username, bot.username, bot.state], ['test_bot', 'test_bot', 'polling']);
  assert.equal(calls.filter(call => call.method === 'getMe').length, 4);
  assert.deepEqual(calls.filter(call => call.method !== 'getMe' && call.method !== 'sendMessage').map(call => call.method), ['setMyCommands', 'setChatMenuButton'], 'introduced once, when Telegram answered');
  await until(() => calls.some(call => call.method === 'sendMessage'), 'a message that came is answered');
  assert.equal(logged.filter(line => /не удалось начать работу с Telegram/.test(line)).length, 1, logged.join(' | '));
  assert.equal(logged.filter(line => /Telegram ответил/.test(line)).length, 1);
});

test('starting: a token Telegram does not know is not tried again, and the bot says how it stands', async t => {
  for (const code of [401, 404]) {
    const { bot, calls } = setup(t, { greetings: [refusal(code), refusal(code)] });
    await assert.rejects(bot.start(), (error: Error & { code: number }) => error.code === code);
    assert.equal(bot.state, 'bad-token');
    await settle(40);
    assert.equal(calls.filter(call => call.method === 'getMe').length, 1, 'asked once');
  }
});

test('starting: a bot that is stopped meanwhile gives up', async t => {
  t.mock.method(console, 'error', () => {});
  const { bot, calls } = setup(t, { greetings: Array.from({ length: 50 }, noAnswer), pace: { ...PACE, pollRetryMs: 5, pollRetryMaxMs: 5 } });
  const starting = bot.start();
  await until(() => bot.state === 'retrying', 'the first asking failed');
  bot.stop();
  await assert.rejects(starting);
  const asked = calls.filter(call => call.method === 'getMe').length;
  await settle(60);
  assert.equal(calls.filter(call => call.method === 'getMe').length, asked, 'and asks no more');
});

test('without an https address there is no Mini App button, and the message says so', async t => {
  const { say, lastMessage } = setup(t, { publicUrl: 'http://localhost:4848' });
  await say('/start');
  assert.equal(lastMessage().reply_markup, undefined);
  assert.match(lastMessage().text, /без публичного адреса/);
});

test('/newcode makes the previous code stale', async t => {
  const { bot, store, codes, say } = setup(t);
  await say('/start');
  const before = bot.pairing('777').code;
  const had = store.get('777')!.generation;
  await say('/newcode');
  const after = bot.pairing('777').code;

  assert.notEqual(before, after);
  const has = store.get('777')!.generation;
  assert.ok(has > had, 'the person has moved on to another generation');
  assert.equal(codes.read(before)!.generation, had, 'the old code still names its generation, which no longer matches');
  assert.equal(codes.read(after)!.generation, has);
});

test('/status tells apart "never connected" and a reporting computer, and escapes names', async t => {
  const { hub, say, lastMessage } = setup(t);
  await say('/status');
  assert.match(lastMessage().text, /не подключён/);

  const now = Date.now();
  hub.accept('777', 'm1', [{ id: 's1', role: 'main', project: 'shop <b>&', phase: 'tool', lastEventAt: now, pending: [] as Activity[], recent: [] as Activity[] } as Fact], now);
  await say('/status');
  assert.match(lastMessage().text, /на связи/);
  assert.ok(lastMessage().text.includes('<b>shop &lt;b&gt;&amp;</b> — правит файл: app.ts'));
});

test('/today tells apart no computer, no work yet, and a day with work; project names are escaped', async t => {
  const { hub, say, lastMessage } = setup(t);
  await say('/today');
  assert.match(lastMessage().text, /не подключён/);

  const now = Date.now();
  hub.accept('777', 'm1', [], now);
  await say('/today');
  assert.match(lastMessage().text, /ещё не работали/);

  // (the hub is given what the relay gives it: a report that went through cleanDay)
  hub.accept('777', 'm1', [], now, { day: cleanDay({ date: '2026-11-22', sessions: [] }) });
  await say('/today');
  assert.match(lastMessage().text, /ещё не работали/);

  hub.accept('777', 'm1', [], now, { day: cleanDay({ date: '2026-11-22', sessions: [{ id: 's1', project: 'shop <b>', turns: 2 }] }) });
  await say('/today');
  assert.match(lastMessage().text, /Итоги дня, 22\.11/);
  assert.ok(lastMessage().text.includes('• <b>shop &lt;b&gt;</b> — ходов: 2'), lastMessage().text);
  assert.ok(!lastMessage().text.includes('ещё сессий'), lastMessage().text);

  hub.accept('777', 'm1', [], now, { day: cleanDay({ date: '2026-11-22', sessions: [{ id: 's1', project: 'shop', turns: 2 }], rest: { sessions: 4, turns: 9 } }) });
  await say('/today');
  assert.ok(lastMessage().text.includes('…и ещё сессий: 4'), lastMessage().text);
});

test('/notify toggles notifications, and switched-off notifications are not sent', async t => {
  const { bot, store, calls, say } = setup(t);
  await say('/start');
  await say('/notify');
  assert.equal(store.get('777')!.notify, false);
  const sentBefore = calls.length;
  bot.notify('777', { text: 'агент ждёт' } as News);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, sentBefore);

  await say('/notify');
  assert.equal(store.get('777')!.notify, true);
});

test('notifications go only to people who started the bot, with their text escaped', async t => {
  const { bot, store, calls, say, lastMessage } = setup(t);
  store.ensure('555', Date.now()); // opened the Mini App, never wrote to the bot
  bot.notify('555', { text: 'агент ждёт' } as News);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0);

  await say('/start');
  bot.notify('777', { text: 'shop: ждёт <ответа> & подтверждения' } as News);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(lastMessage().text, 'shop: ждёт &lt;ответа&gt; &amp; подтверждения');
});

test('when Telegram forbids writing to a person, the bot stops trying until they return', async t => {
  const { bot, store, calls } = setup(t, { refuse: 403 });
  store.ensure('777', Date.now());
  store.update('777', { started: true });
  bot.notify('777', { text: 'первое' } as News);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(store.get('777')!.started, false);

  const attempts = calls.length;
  bot.notify('777', { text: 'второе' } as News);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, attempts);
});

test('a notification Telegram could not be reached for is sent again, and the next one waits for it', async t => {
  const { bot, calls, delivered, started } = setup(t, { outcomes: [noAnswer(), noAnswer(), null] });
  started();
  bot.notify('777', { text: 'первое' } as News);
  bot.notify('777', { text: 'второе' } as News);
  await until(() => delivered.length === 2, 'both notifications delivered');
  assert.deepEqual(calls.map(call => call.params.text), ['первое', 'первое', 'первое', 'второе']);
  assert.deepEqual(delivered, ['первое', 'второе']);
});

test('when Telegram asks to slow down, the notification is sent after the time it named', async t => {
  const { bot, delivered, started } = setup(t, { outcomes: [refusal(429, { retryAfter: 0.05 }), null] });
  started();
  const before = Date.now();
  bot.notify('777', { text: 'первое' } as News);
  await settle(10);
  // (looked at only if the look itself came in time)
  if (Date.now() - before < 40) assert.deepEqual(delivered, [], 'not yet: Telegram said fifty milliseconds');
  await until(() => delivered.length === 1, 'the notification delivered');
  assert.deepEqual(delivered, ['первое']);
  assert.ok(Date.now() - before >= 50);
});

test('a notification Telegram rejects as wrong is not repeated, and the next one still goes', async t => {
  const { bot, calls, delivered, started } = setup(t, { outcomes: [refusal(400), null] });
  started();
  t.mock.method(console, 'error', () => {});
  bot.notify('777', { text: 'первое' } as News);
  bot.notify('777', { text: 'второе' } as News);
  await until(() => delivered.length === 1, 'the second notification delivered');
  assert.deepEqual(calls.map(call => call.params.text), ['первое', 'второе']);
  assert.deepEqual(delivered, ['второе']);
  assert.equal((console.error as Spied).mock.callCount(), 1, 'the loss is written to the log');
});

test('a notification that could not be delivered for too long is dropped: it is no longer news', async t => {
  // (it is news for long enough to be tried again and again even when the computer is busy with other tests)
  const offline = Array.from({ length: 2000 }, noAnswer);
  const { bot, calls, delivered, started } = setup(t, { outcomes: offline, pace: { ...PACE, keepMs: 300 } });
  started();
  t.mock.method(console, 'error', () => {});
  bot.notify('777', { text: 'первое' } as News);
  await until(() => (console.error as Spied).mock.callCount() === 1, 'the notification given up');
  const attempts = calls.length;
  assert.ok(attempts >= 2, `tried ${attempts} times`);
  assert.deepEqual(delivered, []);
  await settle(40);
  assert.equal(calls.length, attempts, 'and it is not tried any more');
  assert.equal((console.error as Spied).mock.callCount(), 1);
});

test('a break in the connection to Telegram is logged when it begins and when it ends, and messages sent meanwhile are answered', async t => {
  const lost = () => new Error('getUpdates: ECONNRESET');
  const message = { update_id: 41, message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/help' } };
  const { bot, delivered } = setup(t, { polls: [[], lost(), lost(), lost(), lost(), [message]] });
  const errors = t.mock.method(console, 'error', () => {});
  const notes = t.mock.method(console, 'log', () => {});
  await bot.start();
  await until(() => delivered.length === 1, 'the message sent during the break answered');

  assert.equal(errors.mock.callCount(), 1, 'one line for four failed requests');
  assert.match(errors.mock.calls[0].arguments[0], /нет связи с Telegram \(getUpdates: ECONNRESET\)/);
  assert.equal(notes.mock.callCount(), 1);
  assert.match(notes.mock.calls[0].arguments[0], /снова получаю сообщения из Telegram, перерыв \d+ с/);
  assert.equal(bot.state, 'polling');
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /\/status/);
});

test('an answer to what a person wrote is sent again when Telegram could not be reached: it is not written off after one attempt', async t => {
  const written = { update_id: 51, message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/status' } };
  const { bot, calls, delivered } = setup(t, { outcomes: [noAnswer(), noAnswer(), null], polls: [[written]] });
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  await bot.start();
  await until(() => delivered.length === 1, 'the answer delivered, at the third attempt');
  assert.match(delivered[0], /Компьютер ещё не подключён/);
  assert.equal(calls.filter(call => call.method === 'sendMessage').length, 3);
  assert.equal(errors.mock.callCount(), 0, 'nothing was given up');
});

test('an answer and the news go to a chat through one queue: in the order they were said, whatever Telegram did meanwhile', async t => {
  const { bot, calls, delivered, say, started } = setup(t, { outcomes: [noAnswer(), refusal(429, { retryAfter: 0.01 }), null, noAnswer(), null, null] });
  started();
  t.mock.method(console, 'error', () => {});
  bot.notify('777', { text: 'первое' } as News);
  const answered = say('/status');
  bot.notify('777', { text: 'третье' } as News);
  await answered;
  assert.deepEqual(delivered.map(text => text.slice(0, 20)), ['первое', 'Компьютер ещё не под', 'третье'], 'the answer waited for the news said before it, and the news said after it for the answer');
  assert.equal(calls.filter(call => call.method === 'sendMessage').length, 6);
  assert.equal((console.error as Spied).mock.callCount(), 0,'nothing was given up');
});

test('so many messages wait for one chat and no more: what is said beyond that is dropped, and that is logged once', async t => {
  const { bot, delivered } = setup(t, { outcomes: [noAnswer(), noAnswer(), noAnswer()] });
  const errors = t.mock.method(console, 'error', () => {});
  const written = (index: number) => ({ update_id: index, message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/help' } });
  // (sixty messages come while the answer to the first cannot be sent)
  for (let index = 0; index < 60; index++) await bot.handle(written(index));
  await bot.idle();
  assert.equal(delivered.length, 50);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments[0], /одному чату ждёт отправки уже 50 сообщений/);

  // the queue has gone: the chat is answered again, and a queue that fills again is logged again
  await bot.handle(written(61));
  await bot.idle();
  assert.equal(delivered.length, 51);
});

test('news that waits behind an answer is still dropped when the person switches notifications off', async t => {
  const { bot, store, delivered, say, started } = setup(t, { outcomes: [noAnswer(), noAnswer(), null] });
  started();
  bot.notify('777', { text: 'уже не нужно' } as News);
  await say('/notify');
  assert.equal(store.get('777')!.notify, false);
  assert.deepEqual(delivered, ['Уведомления выключены.']);
});

test('an answer is for whoever asked: also for one who wants no notifications, and for one the relay does not know', async t => {
  const { store, delivered, say } = setup(t, { admit: userId => (userId === '555' ? 'closed' : 'ok') });
  await say('/start');
  await say('/notify');
  assert.equal(store.get('777')!.notify, false);
  await say('/status');
  await say('/start', 555);
  assert.equal(delivered.length, 4);
  assert.match(delivered[2], /Компьютер ещё не подключён/);
  assert.match(delivered[3], /Этот бот закрытый/);
});

test('an answer Telegram rejects as wrong, or could not be reached for too long, is given up and logged; the bot goes on answering', async t => {
  const offline = Array.from({ length: 2000 }, noAnswer);
  const lost = setup(t, { outcomes: offline, pace: { ...PACE, keepMs: 200 } });
  const errors = t.mock.method(console, 'error', () => {});
  await lost.say('/help');
  assert.deepEqual(lost.delivered, []);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments[0], /сообщение не отправлено: sendMessage: ECONNRESET/);

  const wrong = setup(t, { outcomes: [refusal(400), null] });
  await wrong.say('/help');
  await wrong.say('/status');
  assert.equal(errors.mock.callCount(), 2);
  assert.equal(wrong.delivered.length, 1);
  assert.match(wrong.delivered[0], /Компьютер ещё не подключён/);
});

test('what waits in the queue is not sent to somebody who has left meanwhile', async t => {
  const { bot, store, delivered, started } = setup(t, { outcomes: [noAnswer(), noAnswer(), null, null] });
  started();
  bot.notify('777', { text: 'первое' } as News);
  bot.notify('777', { text: 'второе' } as News);
  store.remove('777'); // /stop while Telegram cannot be reached
  await settle();
  assert.deepEqual(delivered, []);
});

test('/stop removes the person and their reports', async t => {
  const { store, hub, say } = setup(t);
  await say('/start');
  const now = Date.now();
  hub.accept('777', 'm1', [{ id: 's1', role: 'main' } as Fact], now);
  await say('/stop');
  assert.equal(store.get('777'), null);
  assert.deepEqual(hub.view('777', now).agents, []);
});

test('messages outside private chats are ignored', async t => {
  const { store, calls, say } = setup(t);
  await say('/start', 5, { id: -100123, type: 'group' });
  assert.equal(store.get('5'), null);
  assert.equal(calls.length, 0);
});

test('a closed or full relay answers politely and registers nobody', async t => {
  for (const [verdict, phrase] of [['closed', /закрытый/], ['full', /мест пока нет/]] as const) {
    const { store, say, lastMessage } = setup(t, { admit: () => verdict });
    await say('/start');
    assert.equal(store.get('777'), null);
    assert.match(lastMessage().text, phrase);
  }
});

test('anything that is not a command gets the list of commands', async t => {
  const { say, lastMessage } = setup(t);
  await say('привет');
  assert.match(lastMessage().text, /\/code/);
  assert.match(lastMessage().text, /\/stop/);
});
