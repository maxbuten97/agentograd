// What a relay does with a personal code once its person has replaced it (/newcode), or has removed
// themself (/stop) and come back: a code that was made void is never theirs again. End to end: a real
// relay with its bot, Telegram played by a function; and a relay in its --dev mode, started twice
// over one data directory.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { writeSignIn } from '../relay/telegramAuth.ts';
import { ROOT, botRelay, environment, freePort, pause, removeFolder, start } from '../testkit/programs.ts';

/** The command that connects a computer, as the bot words it: the person's code is in it. */
const COMMAND = /--code ([\w.-]+)<\/pre>/;

/**
 * A collector reports with a code.
 * @param base where the relay listens
 * @returns what the relay answers: 200 when the code is somebody's, 401 when it is nobody's
 */
async function report(base: string, code: string): Promise<number> {
  await pause(200); // (a relay takes reports no faster than a few a second from one person)
  const response = await fetch(`${base}/api/collector/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
    body: JSON.stringify({ machine: 'pc-1', sentAt: Date.now(), agents: [], day: null }),
    signal: AbortSignal.timeout(5000),
  });
  await response.arrayBuffer();
  return response.status;
}

/** What the relay answers each of these codes, in their order. */
async function reports(base: string, codes: string[]): Promise<number[]> {
  const answers: number[] = [];
  for (const code of codes) answers.push(await report(base, code));
  return answers;
}

/**
 * A person's page asks for their code (POST /api/tg/code), as the Mini App does when it opens.
 * @param signIn who asks, as Telegram signs it
 * @param body `rotate`: the code is to be replaced
 * @returns the code the page is told
 */
async function codeOfPage(base: string, signIn: string, body: {rotate?: boolean} = {}): Promise<string> {
  const response = await fetch(`${base}/api/tg/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `tma ${signIn}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200);
  const { code } = await response.json() as { code?: unknown };
  if (typeof code !== 'string') assert.fail('the page was told no code');
  return code;
}

describe('a personal code that was made void: its person replaces it, or removes themself and comes back', () => {
  let sandbox: string;
  let relay: Awaited<ReturnType<typeof botRelay>>;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-codes-'));
    relay = await botRelay(sandbox);
  });

  after(async () => {
    if (relay) await relay.end();
    await removeFolder(sandbox);
  });

  /** What the bot has said to a person so far, in order. */
  function saidTo(id: number): string[] {
    const sent: {chat: string|number, text: string}[] = relay.sent();
    return sent.filter(message => String(message.chat) === String(id)).map(message => message.text);
  }

  /**
   * A person writes to the bot, and waits for its answer.
   * @param pattern what the answer holds
   * @returns what of the bot's next message to them matched
   */
  async function answered(id: number, text: string, pattern: RegExp): Promise<RegExpExecArray> {
    const heard = saidTo(id).length;
    relay.write(text, { id });
    for (const until = Date.now() + 15000; Date.now() < until;) {
      for (const said of saidTo(id).slice(heard)) {
        const found = pattern.exec(said);
        if (found) return found;
      }
      await pause(50);
    }
    return assert.fail(`the bot did not answer "${text}" of ${id}:\n${relay.printed()}`);
  }

  /** A person asks the bot for what it answers with the command that connects a computer. @returns the code in that command */
  const codeBy = async (id: number, command: '/start'|'/code'|'/newcode'): Promise<string> => (await answered(id, command, COMMAND))[1];

  /** A person tells the bot to forget them. */
  const stop = (id: number) => answered(id, '/stop', /данные и код удалены/);

  /** The sign-in of a person's page, as Telegram signs it. */
  const signInOf = (id: number) => writeSignIn({ id, first_name: 'Кит' }, relay.token, Math.floor(Date.now() / 1000));

  test('a code that was replaced, then /stop and /start: the replaced code is not taken again', async () => {
    const id = 5101;
    const first = await codeBy(id, '/start');
    assert.equal(await report(relay.base, first), 200, 'the code the bot handed out is taken');

    const second = await codeBy(id, '/newcode');
    assert.deepEqual(await reports(relay.base, [first, second]), [401, 200], 'replaced: the first is void, the second is the one that counts');

    await stop(id);
    assert.deepEqual(await reports(relay.base, [first, second]), [401, 401], 'removed: no code is theirs');

    const third = await codeBy(id, '/start');
    assert.deepEqual(await reports(relay.base, [first, second, third]), [401, 401, 200], 'back: the codes of the earlier stay are void, the new one counts');
    assert.equal(new Set([first, second, third]).size, 3, 'and it is a code they have not had');
  });

  test('/stop and /start with no replacement between: the code of the earlier stay is not taken again', async () => {
    const id = 5102;
    const first = await codeBy(id, '/start');
    assert.equal(await report(relay.base, first), 200);

    await stop(id);
    assert.equal(await report(relay.base, first), 401);

    const second = await codeBy(id, '/start');
    assert.deepEqual(await reports(relay.base, [first, second]), [401, 200]);
    assert.notEqual(second, first);
  });

  test('whatever brings the person back — a word to the bot that is no /start, or their page — leaves the earlier code void', async () => {
    // (anybody who writes to the bot is registered: a collector that still runs with the earlier code is not let in by that)
    const writer = 5103;
    const first = await codeBy(writer, '/start');
    await stop(writer);
    await answered(writer, '/help', /\/status/);
    assert.equal(await report(relay.base, first), 401, 'a word to the bot does not bring the code back');
    const second = await codeBy(writer, '/code');
    assert.deepEqual(await reports(relay.base, [first, second]), [401, 200]);

    // (and so is whoever opens their page)
    const reader = 5104;
    const earlier = await codeBy(reader, '/start');
    assert.equal(await codeOfPage(relay.base, signInOf(reader)), earlier, 'the page names the code the bot named');
    await stop(reader);
    const later = await codeOfPage(relay.base, signInOf(reader));
    assert.deepEqual(await reports(relay.base, [earlier, later]), [401, 200], 'the page brought them back, with another code');
  });

  test('codes replaced before and after a /stop, by the bot and by the page: every one differs, and only the last is taken', async () => {
    const id = 5105;
    const codes = [await codeBy(id, '/start'), await codeBy(id, '/newcode'), await codeOfPage(relay.base, signInOf(id), { rotate: true })];
    assert.deepEqual(await reports(relay.base, codes), [401, 401, 200], 'the page replaces a code as the bot does');

    await stop(id);
    codes.push(await codeBy(id, '/start'), await codeOfPage(relay.base, signInOf(id), { rotate: true }), await codeBy(id, '/newcode'));
    assert.deepEqual(await reports(relay.base, codes), [401, 401, 401, 401, 401, 200]);
    assert.equal(new Set(codes).size, codes.length);
  });
});

describe('a relay in --dev mode, started again over the data it kept', () => {
  let sandbox: string;
  const running: {end: () => Promise<number|null>}[] = [];

  before(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-codes-dev-'));
  });

  after(async () => {
    for (const relay of running) await relay.end();
    await removeFolder(sandbox);
  });

  /**
   * A relay in its --dev mode over a data directory of the test's choosing (the kit gives every relay
   * a directory of its own): where it listens, and what it printed for its test resident 1001.
   */
  async function devRelayOver(dataDir: string) {
    const port = await freePort();
    const relay = start([path.join(ROOT, 'relay.ts'), '--dev'], environment(sandbox, { PORT: String(port), AGENTOGRAD_DATA_DIR: dataDir, TZ: 'UTC' }));
    running.push(relay);
    const printed = await relay.saw(/житель 1001: \S+#tgWebAppData=([^&\s]+)[^\n]*\n[^\n]*--code (\S+)/);
    if (!printed) assert.fail(`the relay did not start:\n${relay.printed()}`);
    return { ...relay, base: `http://127.0.0.1:${port}`, signIn: decodeURIComponent(printed[1]), code: printed[2] };
  }

  /** Waits until the relay has written down that a resident's code is of this generation (it does so a moment after a change). */
  async function written(dataDir: string, id: string, generation: number) {
    const file = path.join(dataDir, 'users.json');
    for (const until = Date.now() + 15000; Date.now() < until;) {
      if (fs.existsSync(file)) {
        const users: Record<string, {generation?: unknown}> = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (users[id] && users[id].generation === generation) return;
      }
      await pause(50);
    }
    assert.fail(`the relay did not write down generation ${generation} of ${id}`);
  }

  test('the command it prints for a test resident carries the code it takes: at first, and after the resident has replaced their code', async () => {
    const dataDir = path.join(sandbox, 'relay-data');
    const first = await devRelayOver(dataDir);
    assert.equal(await report(first.base, first.code), 200, 'the code of the printed command is taken');

    const replaced = await codeOfPage(first.base, first.signIn, { rotate: true });
    assert.deepEqual(await reports(first.base, [first.code, replaced]), [401, 200]);
    // (a relay of a test is ended without a word: what it is to keep has to be on the disk by then;
    // the generation is the third part of a code — relay/codes.ts)
    await written(dataDir, '1001', Number(replaced.split('.')[2]));
    await first.end();

    const second = await devRelayOver(dataDir);
    assert.deepEqual(await reports(second.base, [first.code, second.code]), [401, 200], 'the code of the command printed now is the one that is taken');
    assert.equal(second.code, replaced, 'it is the code the resident was given when they replaced the first');
  });
});
