// The relay and the computer it runs on (relay/local.ts): the key by which the program that sets the
// computer up speaks to the relay, the word a link to the bot carries, and the tying of the computer
// to whoever presses Start by that link.
//
// The last part runs a relay with its bot for real; Telegram is played by a function loaded into
// the relay (testkit/programs.ts), so nothing leaves this computer.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLocal, localAuthorization } from '../relay/local.ts';
import { pause, botRelay, removeFolder } from '../testkit/programs.ts';

const TOKEN = '4242:token-of-a-bot-of-the-tests';

describe('relay/local.ts: the key of this computer', () => {
  test('it is made of the token of the bot: the same for the same token, another for another, and not the token itself', () => {
    const key = localAuthorization(TOKEN);
    assert.match(key, /^Local [\w-]{43}$/);
    assert.equal(localAuthorization(TOKEN), key);
    assert.notEqual(localAuthorization(`${TOKEN}x`), key);
    assert.equal(key.includes('token-of-a-bot'), false);
  });

  test('a request is one of this computer\'s when it carries that key, whole and as it is', () => {
    const local = createLocal({ botToken: TOKEN });
    const key = localAuthorization(TOKEN);
    assert.equal(local.allows(key), true);
    for (const header of [undefined, null, '', 42, ['Local'], key.slice(0, -1), `${key}x`, key.toLowerCase(), key.replace('Local ', 'Bearer '), key.replace('Local ', 'local '), ` ${key}`, localAuthorization('1:another-token-of-a-bot'),
      // (as long as the key, in letters that take more room than it: not the key, and no fault either)
      `Local ${'я'.repeat(43)}`]) {
      assert.equal(local.allows(header), false, String(header));
    }
  });
});

describe('relay/local.ts: the word of the moment', () => {
  const from = (id: number, more = {}) => ({ id, is_bot: false, ...more });

  test('whoever sends it is the person of the computer: once; then the word is another, and the old one is a word like any other', () => {
    const local = createLocal({ botToken: TOKEN });
    const word = local.word;
    assert.match(word, /^[\w-]{24}$/, 'a word a link to a bot can carry');
    assert.equal(local.take(), null, 'nobody yet');

    for (const sent of ['', 'word', word.slice(0, -1), `${word}x`, word.toUpperCase(), undefined, null, 7, [word], 'я'.repeat(24)]) {
      assert.equal(local.claim(sent, from(1)), false, String(sent));
    }
    assert.equal(local.word, word, 'a wrong word spends nothing');
    assert.equal(local.take(), null);

    assert.equal(local.claim(word, from(5005, { first_name: 'Анна', username: 'anna_k' })), true);
    assert.notEqual(local.word, word);
    assert.match(local.word, /^[\w-]{24}$/);
    assert.equal(local.claim(word, from(6006)), false, 'the word was spent');
    assert.deepEqual(local.take(), { id: '5005', name: 'Анна', username: 'anna_k' });
    assert.equal(local.take(), null, 'handed over once');
  });

  test('two relays, even of one bot, have each a word of their own', () => {
    assert.notEqual(createLocal({ botToken: TOKEN }).word, createLocal({ botToken: TOKEN }).word);
  });

  test('the last to send the word of the moment is the person: an earlier one who was not taken yet is not', () => {
    const local = createLocal({ botToken: TOKEN });
    assert.equal(local.claim(local.word, from(1, { first_name: 'Первый' })), true);
    assert.equal(local.claim(local.word, from(2, { first_name: 'Второй' })), true);
    assert.deepEqual(local.take(), { id: '2', name: 'Второй', username: null });
  });

  test('what Telegram says of a person is kept as a short text, or not at all', () => {
    const named = (more: { first_name?: unknown; username?: unknown }) => {
      const local = createLocal({ botToken: TOKEN });
      local.claim(local.word, from(9, more));
      return local.take();
    };
    assert.deepEqual(named({}), { id: '9', name: null, username: null });
    assert.deepEqual(named({ first_name: '  Анна  ', username: ' anna_k ' }), { id: '9', name: 'Анна', username: 'anna_k' });
    assert.deepEqual(named({ first_name: '   ', username: '' }), { id: '9', name: null, username: null });
    assert.deepEqual(named({ first_name: { toString: () => 'x' }, username: 42 }), { id: '9', name: null, username: null });
    const long = named({ first_name: 'я'.repeat(500), username: 'u'.repeat(500) })!;
    assert.deepEqual([long.name!.length, long.username!.length], [64, 64]);
  });
});

describe('a relay on the computer of its person (end to end; Telegram is played by a function)', () => {
  let sandbox: string;
  let relay: Awaited<ReturnType<typeof botRelay>>;
  let key: string;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-local-'));
    relay = await botRelay(sandbox);
    key = localAuthorization(relay.token);
  });

  after(async () => {
    if (relay) await relay.end();
    await removeFolder(sandbox);
  });

  const asked = async (pathname: string, method: string, authorization: string | undefined) => {
    const response = await fetch(`${relay.base}${pathname}`, { method, headers: authorization ? { authorization } : {}, signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  };
  const link = async () => (await asked('/api/local/link', 'GET', key)).body;
  const take = async () => (await asked('/api/local/link/take', 'POST', key)).body;
  /** Waits until the bot has sent somebody a message that matches. */
  async function told(chat: number, pattern: RegExp, ms = 10000) {
    for (const deadline = Date.now() + ms; ;) {
      const found = relay.sent().filter(message => String(message.chat) === String(chat)).find(message => pattern.test(message.text));
      if (found) return found.text;
      assert.ok(Date.now() < deadline, `the bot has not told ${chat} anything like ${pattern} in ${ms} ms`);
      await pause(50);
    }
  }
  const report = (code: string) => fetch(`${relay.base}/api/collector/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
    body: JSON.stringify({ machine: 'pc-of-the-test', sentAt: Date.now(), agents: [], day: null }),
    signal: AbortSignal.timeout(5000),
  });

  test('to whoever has no key there is nothing there; with the key: how the bot stands, and a link to it', async () => {
    for (const authorization of [undefined, 'Local wrong', `Bearer ${relay.person.code}`, localAuthorization('1:another-token-of-a-bot'), key.slice(6)]) {
      for (const [pathname, method] of [['/api/local/link', 'GET'], ['/api/local/link/take', 'POST'], ['/api/local/anything', 'GET']]) {
        assert.deepEqual(await asked(pathname, method, authorization), { status: 404, body: { error: 'not found' } }, `${method} ${pathname} with ${authorization}`);
      }
    }
    // (with the key, what is not there is not there either; and each is asked the way it is asked)
    for (const [pathname, method] of [['/api/local/anything', 'GET'], ['/api/local/link', 'POST'], ['/api/local/link/take', 'GET'], ['/api/local/link/', 'GET']]) {
      assert.equal((await asked(pathname, method, key)).status, 404, `${method} ${pathname}`);
    }

    const state = await link();
    assert.deepEqual(Object.keys(state).sort(), ['address', 'bot', 'link', 'online', 'viewers']);
    assert.deepEqual(state.bot, { state: 'polling', username: 'kit_bot' });
    assert.equal(state.address, null, 'this relay has no address Telegram could open');
    assert.match(state.link, /^https:\/\/t\.me\/kit_bot\?start=[\w-]{24}$/);
    assert.deepEqual([state.online, state.viewers], [0, 0]);
    assert.deepEqual(await link(), state, 'asking changes nothing');
  });

  test('whoever presses Start by the link is the person of the computer: their code is handed over once, and a collector reports by it', async () => {
    assert.deepEqual(await take(), { linked: null }, 'nobody has pressed it yet');
    const first = await link();
    const word = new URL(first.link).searchParams.get('start');

    // somebody presses Start with another word: greeted as anybody is, and tied to nothing
    relay.write('/start some-other-word', { id: 6006, first_name: 'Чужой' });
    assert.match(await told(6006, /Как подключить компьютер/), /Windows \(PowerShell\)/);
    assert.equal(relay.sent().some(message => String(message.chat) === '6006' && /Этот компьютер теперь ваш/.test(message.text)), false);
    assert.deepEqual(await take(), { linked: null });
    assert.equal((await link()).link, first.link, 'the word is still the word');

    // the person presses Start by the link
    relay.write(`/start ${word}`, { id: 5005, first_name: '  Анна  ', username: 'anna_k' });
    const greeting = await told(5005, /Этот компьютер теперь ваш/);
    assert.doesNotMatch(greeting, /--code|irm /, 'no command to run: the computer is tied by the program that set it up');
    const next = await link();
    assert.notEqual(next.link, first.link, 'the word is spent: the link carries another');

    const { linked } = await take();
    assert.deepEqual([linked.name, linked.username], ['Анна', 'anna_k']);
    assert.match(linked.code, /^ag1\./);
    assert.notEqual(linked.code, relay.person.code, 'the code of that person, and of nobody else');
    assert.deepEqual(await take(), { linked: null }, 'handed over once');

    // the code is that person's: a collector that reports by it is their computer
    assert.equal((await report(linked.code)).status, 200);
    assert.equal((await link()).online, 1);
    assert.equal((await report(`${linked.code}x`)).status, 401);

    // the spent word ties nobody any more
    relay.write(`/start ${word}`, { id: 7007 });
    await told(7007, /Как подключить компьютер/);
    assert.deepEqual(await take(), { linked: null });
  });

  test('a person who left before the code was taken has none to take', async () => {
    const word = new URL((await link()).link).searchParams.get('start');
    relay.write(`/start ${word}`, { id: 8008, first_name: 'Ушёл' });
    await told(8008, /Этот компьютер теперь ваш/);
    relay.write('/stop', { id: 8008 });
    await told(8008, /ваши данные и код удалены/);
    assert.deepEqual(await take(), { linked: null });
  });
});
