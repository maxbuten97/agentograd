/**
 * The programs of the project, started for a test: the local server, a relay in its --dev mode, a
 * collector. Each runs in a home directory of its own, so that even a faulty one could not touch
 * the settings of whoever runs the tests, and nothing leaves this computer.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT } from './modules.ts';
import type { CollectorReport } from '../types/wire.ts';
import type { StreamState } from '../types/stream.ts';

/** A resident of a relay in its --dev mode: what their page signs in with, and the code of their collector. */
type Resident = {signIn: string, code: string};
/** A message the bot of `botRelay` has sent, as the Telegram of the kit prints it. */
type Sent = {chat: number|string, text: string, id: number, markup: {inline_keyboard: Array<Array<{text: string, callback_data: string}>>}|null};

const SETTINGS_NAME = '.agentograd.json';
/** The settings of whoever runs the tests: never to be touched. */
const REAL_SETTINGS = path.join(os.homedir(), SETTINGS_NAME);
/** What a started program ends with when it finds itself looking at those settings: its home could not be redirected. */
const NOT_REDIRECTED = 3;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A port nobody listens on now. */
function freePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      // (a server that listens on a port of the network has an address of that kind: not a name of a pipe, not nothing)
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** What of the environment of this process says where a program keeps its things: taken out, and pointed elsewhere. */
const REDIRECTED = /^(USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|CLAUDE_CONFIG_DIR|CLAUDE_PID|CLAUDE_CODE_ENTRYPOINT|AGENTOGRAD_PROJECTS_DIR|AGENTOGRAD_LETTERS_DIR|AGENTOGRAD_WINDOW_HOURS|AGENTOGRAD_DATA_DIR|PORT|HOST|PUBLIC_URL|TELEGRAM_BOT_TOKEN|NODE_TEST_CONTEXT)$/i;

/**
 * The environment of this process, with the home directory and the Claude folders pointed at `home`.
 * @param more what else the program is to find in its environment (a name with nothing said for it is not there at all)
 */
function environment(home: string, more: Record<string, string|undefined> = {}) {
  const own = { USERPROFILE: home, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), ...more };
  // On Windows a name is one in either case, and this process may have been handed it in another
  // case than ours (a shell of another kind writes PROGRAMFILES where Windows writes ProgramFiles).
  // Both would be passed on, and which of the two the program gets is not ours to choose: so what
  // is replaced is taken out by its name in any case.
  const replaced = new Set(Object.keys(own).map(name => name.toUpperCase()));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REDIRECTED.test(name) && !replaced.has(name.toUpperCase())));
  return { ...env, ...own };
}

/**
 * Starts a program of the project and collects what it prints.
 * @param args what `node` is started with
 * @param env its environment (see `environment`)
 */
function start(args: string[], env: NodeJS.ProcessEnv): {child: import('node:child_process').ChildProcess, printed: () => string, saw: (pattern: RegExp, ms?: number) => Promise<RegExpExecArray|null>, end: () => Promise<number|null>} {
  const child = spawn(process.execPath, args, { env, cwd: ROOT, windowsHide: true });
  let text = '';
  /** what it ended with, once it has (null: it was ended by a signal) */
  let code: number|null|undefined;
  child.stdout.on('data', (chunk: Buffer) => { text += chunk; });
  child.stderr.on('data', (chunk: Buffer) => { text += chunk; });
  const closed = new Promise<number|null>(resolve => child.on('close', status => { code = status; resolve(status); }));
  return {
    child,
    printed: () => text,
    /** Waits until the program has printed something that matches; null when it ends or the time runs out first. */
    saw: async (pattern, ms = 15000) => {
      for (const until = Date.now() + ms; Date.now() < until;) {
        const match = pattern.exec(text);
        if (match) return match;
        if (code !== undefined) return null;
        await pause(25);
      }
      return null;
    },
    end: () => {
      child.kill();
      return closed;
    },
  };
}

const getJson = async (url: string, headers = {}) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, url);
  return response.json();
};

/**
 * Removes a folder of a test, with whatever it holds. A program that has only just ended keeps hold
 * of the folder it was started in for a moment longer, and Windows then refuses to remove it: so it
 * is tried again until the folder is let go (asking `fs.rmSync` to do the trying has not been enough).
 */
async function removeFolder(dir: string, ms = 15000) {
  for (const until = Date.now() + ms; ;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (Date.now() >= until) throw err;
      await pause(100);
    }
  }
}

/** Existence, modification time and size of a file: what must not change. */
function snapshot(file: string) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? { exists: true, mtimeMs: stat.mtimeMs, size: stat.size } : { exists: false };
}

/**
 * A relay in its --dev mode: no Telegram, loopback only, a data directory of its own. It knows two
 * test residents; each has a sign-in for the page and a code for a collector.
 * @param sandbox a folder of the test's own: the relay's home and data go there
 */
async function devRelay(sandbox: string) {
  const port = await freePort();
  const relay = start([path.join(ROOT, 'relay.ts'), '--dev'], environment(sandbox, { PORT: String(port), AGENTOGRAD_DATA_DIR: path.join(sandbox, `relay-data-${port}`), TZ: 'UTC' }));
  // in --dev mode the relay prints a forged sign-in and a collector's code for two test residents
  const second = await relay.saw(/житель 1002: \S+#tgWebAppData=([^&\s]+)[^\n]*\n[^\n]*--code (\S+)/);
  if (!second) {
    await relay.end();
    assert.fail(`the relay did not start:\n${relay.printed()}`);
  }
  const first = /житель 1001: \S+#tgWebAppData=([^&\s]+)[^\n]*\n[^\n]*--code (\S+)/.exec(relay.printed())!;
  const [anna, boris] = [first, second].map(([, signIn, code]): Resident => ({ signIn: decodeURIComponent(signIn), code }));
  const base = `http://127.0.0.1:${port}`;
  return {
    ...relay,
    base,
    anna,
    boris,
    /** A report of a resident's collector: `body` is what it says besides who and when. */
    async push(who: Resident, body: Partial<CollectorReport>) {
      await pause(200); // (a relay takes reports no faster than a few a second from one person)
      const response = await fetch(`${base}/api/collector/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${who.code}` },
        body: JSON.stringify({ machine: 'pc-1', sentAt: Date.now(), agents: [], day: null, ...body }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
    },
    /** What the resident's page is told when it opens: the first state of its stream. */
    async view(who: Resident): Promise<StreamState> {
      const response = await fetch(`${base}/api/tg/events`, { headers: { authorization: `tma ${who.signIn}` }, signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      let text = '';
      while (!/event: state\ndata: .*\n\n/s.test(text)) text += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      return JSON.parse(/event: state\ndata: (.*)\n\n/s.exec(text)![1]);
    },
  };
}

/** The Telegram user the bot of `botRelay` talks to. */
const PERSON_ID = 4242;

/**
 * A relay with its bot, and Telegram played by a function that is loaded into the relay before it
 * starts: the bot's requests are answered there (nothing is asked from anybody else), and every
 * message the bot sends is printed for the test to read. One person has pressed Start, so the bot
 * may write to them, and has been told the command that connects their computer.
 * Whatever else a test has somebody write to the bot (`write`), or press under one of its messages
 * (`press`), reaches it as Telegram would bring it.
 * @param sandbox a folder of the test's own: the relay's home and data go there
 * @param more `data`: the folder of data of a relay that ran before (its `data`): this one is that
 *        relay started anew, and knows the people that one knew
 */
async function botRelay(sandbox: string, { data: kept = null }: {data?: string|null} = {}) {
  const port = await freePort();
  const data = kept || path.join(sandbox, `relay-data-${port}`);
  const stage = path.join(sandbox, `telegram-${port}.js`);
  /** what the test has people write to the bot, or press: a line each, { from, text, replyTo } or { from, press } */
  const mailbox = path.join(sandbox, `telegram-${port}.mailbox`);
  /** while this file is there, Telegram cannot be reached for sending: every message the bot sends ends as a failed request */
  const outage = path.join(sandbox, `telegram-${port}.outage`);
  /** while this file is there, Telegram takes its time over every message that holds the words in it: see hold() below */
  const held = path.join(sandbox, `telegram-${port}.held`);
  const token = `${PERSON_ID}:token-of-the-test-kit`;
  fs.writeFileSync(stage, `
    const fs = require('fs');
    let greeted = false;
    let read = 0;
    let updateId = 1;
    let messageId = 100;
    /** Whether a message is one Telegram takes its time over now (see hold() of the kit). */
    const isHeld = text => {
      try {
        const words = fs.readFileSync(${JSON.stringify(held)}, 'utf8');
        return words !== '' && String(text).includes(words);
      } catch (err) {
        return false; // (nothing is held)
      }
    };
    globalThis.fetch = async (url, options = {}) => {
      const address = new URL(String(url));
      if (address.hostname !== 'api.telegram.org') throw new Error('the relay asked ' + address.hostname + ' for something');
      const method = address.pathname.split('/').pop();
      const params = options.body ? JSON.parse(options.body) : {};
      const answer = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
      if (method === 'getMe') return answer({ id: 1, is_bot: true, username: 'kit_bot' });
      if (method === 'sendMessage') {
        // (a break of the connection, as fetch tells of one: see outage() below)
        if (fs.existsSync(${JSON.stringify(outage)})) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
        // (a message Telegram takes its time over: it is said that it waits, once, and sent when it is let go)
        if (isHeld(params.text)) {
          console.log('TELEGRAM-HOLDS a message');
          while (isHeld(params.text)) await new Promise(resolve => setTimeout(resolve, 25));
        }
        // (every message has a number of its own, as in Telegram: an answer to a message names it by that)
        const id = ++messageId;
        console.log('TELEGRAM ' + JSON.stringify({ chat: params.chat_id, text: params.text, id, markup: params.reply_markup || null }));
        return answer({ message_id: id });
      }
      if (method !== 'getUpdates') return answer(true);
      // the person presses Start once; after that the bot is written what the test has people write
      if (!greeted) {
        greeted = true;
        return answer([{ update_id: updateId++, message: { message_id: 1, from: { id: ${PERSON_ID} }, chat: { id: ${PERSON_ID}, type: 'private' }, text: '/start' } }]);
      }
      const lines = fs.existsSync(${JSON.stringify(mailbox)}) ? fs.readFileSync(${JSON.stringify(mailbox)}, 'utf8').split('\\n').filter(Boolean) : [];
      if (lines.length > read) {
        const written = lines.slice(read).map(line => JSON.parse(line));
        read = lines.length;
        return answer(written.map(({ from, text, replyTo, press }) => {
          const chat = { id: from.id, type: 'private' };
          if (press !== undefined) return { update_id: updateId++, callback_query: { id: 'query-' + updateId, from, data: press, message: { message_id: 1, chat } } };
          return { update_id: updateId++, message: { message_id: 9000 + updateId, from, chat, text, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } };
        }));
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      return answer([]);
    };
  `);
  const relay = start(['--require', stage, path.join(ROOT, 'relay.ts')], environment(sandbox, {
    PORT: String(port), AGENTOGRAD_DATA_DIR: data, TELEGRAM_BOT_TOKEN: token, TZ: 'UTC',
  }));
  // the bot answers Start with the command that connects a computer: the person's code is in it
  const paired = await relay.saw(/TELEGRAM [^\n]*--code ([\w.-]+)<\/pre>/);
  if (!paired) {
    await relay.end();
    assert.fail(`the relay did not start, or its bot did not answer:\n${relay.printed()}`);
  }
  const person = { id: PERSON_ID, code: paired[1] };
  const base = `http://127.0.0.1:${port}`;
  /** Every message the bot has sent so far, in order: to whom (the chat), its text, its number, and the buttons under it. */
  const sent = () => relay.printed().split('\n').filter(line => line.startsWith('TELEGRAM ')).map((line): Sent => JSON.parse(line.slice(9)));
  /** The texts of the messages the bot has sent to the person so far, its answer to Start left out. */
  const messages = () => sent().filter(message => String(message.chat) === String(PERSON_ID)).map(message => message.text).slice(1);
  return {
    ...relay,
    base,
    token,
    person,
    /** where this relay keeps what it remembers between its starts */
    data,
    messages,
    sent,
    /**
     * Somebody writes to the bot.
     * @param from who, as Telegram names them
     * @param more `replyTo`: the number of the message of the bot this one answers
     */
    write(text: string, from: object = { id: PERSON_ID }, { replyTo }: {replyTo?: number} = {}) {
      fs.appendFileSync(mailbox, `${JSON.stringify({ from, text, replyTo })}\n`);
    },
    /** Somebody presses a button under a message of the bot. @param data what the button carries */
    press(data: string, from = { id: PERSON_ID }) {
      fs.appendFileSync(mailbox, `${JSON.stringify({ from, press: data })}\n`);
    },
    /** The connection to Telegram breaks for whatever the bot sends (it still receives), or comes back. */
    outage(on: boolean) {
      if (on) fs.writeFileSync(outage, '');
      else fs.rmSync(outage, { force: true });
    },
    /**
     * Telegram takes its time over every message the bot sends that holds these words (the relay prints
     * "TELEGRAM-HOLDS" when one begins to wait); null: no longer, and what waited is sent.
     */
    hold(words: string|null) {
      if (words) fs.writeFileSync(held, words);
      else fs.rmSync(held, { force: true });
    },
    /** A report of the person's collector: `body` is what it says besides who and when. */
    async push(body: Partial<CollectorReport>) {
      await pause(200); // (a relay takes reports no faster than a few a second from one person)
      const response = await fetch(`${base}/api/collector/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${person.code}` },
        body: JSON.stringify({ machine: 'pc-1', sentAt: Date.now(), agents: [], day: null, ...body }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
    },
    /** Waits until the bot has sent a message that matches; null when the time runs out first. */
    async told(pattern: RegExp, ms = 15000) {
      for (const until = Date.now() + ms; Date.now() < until;) {
        const found = messages().find(text => pattern.test(text));
        if (found) return found;
        await pause(50);
      }
      return null;
    },
  };
}

export { ROOT, SETTINGS_NAME, REAL_SETTINGS, NOT_REDIRECTED, pause, freePort, environment, start, getJson, snapshot, removeFolder, devRelay, botRelay };
